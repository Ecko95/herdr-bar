// Turns herdr's API answers into the bridge's feed. Pure functions only, so every rule here is unit-tested
// against saved herdr output.

/** The feed's statuses, in the order the bar sorts them: what needs you first. */
export const STATUS_ORDER = ["blocked", "done", "working", "idle"];

/**
 * herdr reports `idle`, `working`, `blocked`, `done` and `unknown`. `unknown` means an agent is there but herdr
 * cannot classify its screen: it needs nothing from you, so the feed counts it as idle.
 */
export function feedStatus(agentStatus) {
  if (agentStatus === "blocked" || agentStatus === "working" || agentStatus === "done") return agentStatus;
  return "idle";
}

/**
 * Unwraps a herdr CLI answer: `{"id":…,"result":{"type":…,…}}` on success, `{"id":…,"error":{"code","message"}}`
 * on failure. Throws a HerdrError for the failure, so callers only handle the result.
 */
export class HerdrError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.code = code;
  }
}

export function unwrap(response, expectedType) {
  if (response === null || typeof response !== "object") throw new HerdrError("bad_response", "not a JSON object");
  if (response.error) throw new HerdrError(String(response.error.code ?? "error"), String(response.error.message ?? ""));
  const result = response.result;
  if (!result || typeof result !== "object") throw new HerdrError("bad_response", "no result");
  if (expectedType && result.type !== expectedType) throw new HerdrError("bad_response", `expected ${expectedType}, got ${result.type}`);
  return result;
}

/** Workspace id → label, from `herdr workspace list`. */
export function workspaceLabels(response) {
  const labels = new Map();
  for (const ws of unwrap(response, "workspace_list").workspaces ?? []) {
    if (ws && typeof ws.workspace_id === "string") labels.set(ws.workspace_id, String(ws.label ?? ws.workspace_id));
  }
  return labels;
}

/** Status words some agents put in their title (Codex, Grok): they would turn the name into the status. */
const TITLE_STATUS = /\[\s*!\s*\]|\b(?:action required|needs? (?:input|approval|attention)|waiting for (?:input|approval))\b[\s:|-]*/gi;

/**
 * A terminal title fit to name an agent, or "". It goes out for every agent on every poll, so it is cleaned and
 * masked like screen lines. A shell's own title (`user@host: ~/dir`, the path) says nothing the folder doesn't.
 */
export function titleName(title, kind) {
  const plain = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const clean = maskSecrets(asciiLine(String(title ?? "").replace(TITLE_STATUS, " "))).replace(/^[\s|:-]+|[\s|:-]+$/g, "");
  if (plain(clean) === "" || plain(clean) === plain(kind) || plain(clean) === `${plain(kind)}code`) return "";
  if (/^[\w.-]+@[\w.-]+:/.test(clean) || /^(~|\/|[A-Za-z]:\\)/.test(clean)) return "";
  return clean;
}

/**
 * The name the bar shows for an agent: the name it was started with, else what an integration reported, else its
 * terminal title (Claude Code sets it to the task), else the folder it runs in, else the agent kind herdr detected.
 * A title that only repeats the kind ("Claude Code") is skipped, so two panes of one kind stay apart.
 */
export function agentName(info) {
  const kind = String(info.agent || "agent");
  const folder = String(info.foreground_cwd || info.cwd || "").split(/[\\/]/).filter(Boolean).pop() ?? "";
  return String(info.name || info.display_agent || titleName(info.terminal_title_stripped, kind) || folder || kind);
}

/**
 * One machine's agents, from `herdr agent list`. `machine` is the feed's machine id ("local" or a saved profile
 * id); `labels` maps workspace ids to their labels when known.
 */
export function machineAgents(response, machine, labels = new Map()) {
  const agents = [];
  for (const info of unwrap(response, "agent_list").agents ?? []) {
    if (!info || typeof info.pane_id !== "string") continue;
    agents.push({
      key: `${machine}/${info.pane_id}`,
      machine,
      pane: info.pane_id,
      agent: String(info.agent || "unknown"),
      name: agentName(info),
      workspace: labels.get(info.workspace_id) ?? String(info.workspace_id ?? ""),
      status: feedStatus(info.agent_status),
      herdr_status: String(info.agent_status ?? "unknown"),
      revision: Number(info.revision ?? 0),
      state_seq: Number(info.state_change_seq ?? 0),
    });
  }
  return agents;
}

/**
 * Keeps `since` (unix seconds, the bridge's clock) per agent: when it entered its current status. herdr gives
 * no timestamps, so the bridge notes the moment it first sees each status. An agent that is new to the bridge
 * starts at `now`.
 */
export function stampSince(agents, previous, now) {
  const before = new Map(previous.map((a) => [a.key, a]));
  return agents.map((a) => {
    const old = before.get(a.key);
    const same = old && old.status === a.status && old.agent === a.agent;
    return { ...a, since: same ? old.since : now };
  });
}

export function sortAgents(agents) {
  const rank = (s) => {
    const i = STATUS_ORDER.indexOf(s);
    return i < 0 ? STATUS_ORDER.length : i;
  };
  return [...agents].sort((a, b) => rank(a.status) - rank(b.status) || a.since - b.since || a.key.localeCompare(b.key));
}

export function countStatuses(agents) {
  const counts = { blocked: 0, working: 0, done: 0, idle: 0 };
  for (const a of agents) counts[a.status] += 1;
  return counts;
}

/** The public shape of one agent in `/v1/state`; internal bookkeeping fields stay in the bridge. */
export function publicAgent(a) {
  return {
    key: a.key,
    machine: a.machine,
    pane: a.pane,
    agent: a.agent,
    name: a.name,
    workspace: a.workspace,
    status: a.status,
    since: a.since,
    revision: a.revision,
    seq: a.state_seq,
  };
}

/** Saved machines from `herdr machine list --json`: a bare array of profiles. Only enabled ones are polled. */
export function savedMachines(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((m) => m && typeof m.id === "string" && m.enabled !== false)
    .map((m) => ({ id: m.id, label: String(m.label || m.id) }));
}

// ---------------------------------------------------------------------------------------------------------------
// Screen text for the detail view.

/** `user:password@` in a URL keeps the user and loses the password, up to the last `@` (a password may hold one). */
const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]*:)[^\s/]+@/gi;

/**
 * `password=…`, `DATABASE_PASSWORD=…`, `"api_key": "…"`, `JWT_SECRET: …`, `Authorization: Bearer …` and the like keep
 * the key and lose the value. The keyword may end a longer name (`STRIPE_SECRET_KEY`, `DB_PASS`), so it is matched
 * after any non-letter, not only at a word boundary; `password` anywhere (`PGPASSWORD`).
 */
const KEY_VALUE =
  /((?:(?<![A-Za-z0-9])(?:api[_-]?key|key|secret|token|pwd|pass(?![a-z])|credentials?|authorization|bearer)|passw(?:or)?d)[A-Za-z0-9_-]*["']?\s*(?:=>|[:=])\s*(?:bearer\s+)?)("[^"]*"|'[^']*'|\S+)/gi;
/** A bare `key:` or `token:` is often ordinary text (`key: value`, `Tokens: 12k`); its value is masked only when it looks opaque. */
const STRONG_KEY = /passw|pass(?![a-z])|secret|credential|authorization|bearer|api[_-]?key|pwd/i;
/** `--password x`, `--api-key=x` on a command line. */
const FLAG_VALUE = /(--(?:passw(?:or)?d|pass|token|api[_-]?key|secret|auth(?:-token)?)(?:=|\s+))("[^"]*"|'[^']*'|\S+)/gi;

const SECRET_PATTERNS = [
  // Provider keys and tokens with well-known prefixes.
  /\b(?:sk|rk)[-_][A-Za-z0-9_-]{16,}/g,
  /\bpk[-_](?:live|test)[-_][A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g,
  /\bnpm_[A-Za-z0-9]{30,}/g,
  /\bhf_[A-Za-z0-9]{30,}/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  // Long opaque runs: hex or base64 of 32+ characters.
  /\b[A-Fa-f0-9]{32,}\b/g,
];
const BASE64_RUN = /\b[A-Za-z0-9+/]{40,}={0,2}/g;
/**
 * A run of word-like path segments (`src/components/dashboard/charts/LineChart`, `Users/me/Projects/app`) is a file
 * path, not base64. Random base64 (an AWS secret key) has capitals inside its segments, so it still gets masked.
 */
const PATH_RUN = /^(?:[A-Za-z][a-z0-9]*\/){2,}[A-Za-z][A-Za-z0-9]*$/;

export function maskSecrets(line) {
  let out = line
    .replace(URL_CREDENTIALS, "$1****@")
    .replace(FLAG_VALUE, "$1****")
    .replace(KEY_VALUE, (match, key, value) => (STRONG_KEY.test(key) || value.replace(/^["']|["']$/g, "").length >= 16 ? `${key}****` : match));
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, "****");
  return out.replace(BASE64_RUN, (run) => (PATH_RUN.test(run) ? run : "****"));
}

/**
 * The bar's fonts are printable ASCII only. Box drawing and other symbols become spaces, then runs of spaces
 * collapse, so a TUI frame does not eat the line.
 */
export function asciiLine(line) {
  return line
    .replace(/[─-╿▀-▟■-◿⠀-⣿]/g, " ")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/…/g, "...")
    .replace(/[^\x20-\x7e]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** How far up from the bottom a question, the pi-style editor or Claude's task list can reach. */
const FRAME_LINES = 14;
/**
 * The input line an agent waits at, at column 0: Claude's `❯`, Codex's `›` or `»` (a spinner may stand in for the
 * space after it); or the left edge of an input box: `│ >` (old Claude, Gemini), `│ →` (Cursor), `┃` (opencode).
 */
const INPUT_LINE = /^(?:[❯›»>](?:[\s⠀-⣿]|$)|\s*│\s*(?:[❯>]|→)(?:\s|$)|\s*┃)/;
/** More rows of the same input box. */
const BOX_ROW = /^\s*[│┃]/;
/** The selected choice of a question: `❯ 1. Yes`, `› 2. No`, `● 1. Allow once`, `❯ Accept`. */
const MARKED_CHOICE = /^\s*(?:│\s*)?[❯›»>●]\s*(?:\d+[.)]|(?:yes|no|accept|decline|allow|deny)\b)/i;
/** Any choice row, marked or not: `  2. Yes, and don't ask again`. */
const CHOICE = /^\s*(?:│\s*)?(?:[❯›»>●]\s*)?(?:\d+[.)]\s|(?:yes|no|accept|decline|allow|deny)\b)/i;
/** The footer of a question; below an input line, it means the input line was a past prompt. */
const CONFIRM_HINT = /esc to cancel|enter to (?:confirm|select|submit)|press enter to (?:confirm|continue)/i;
/** Key hints, footers and overlays: frame, not what the agent said. */
const HINT =
  /esc to (?:cancel|interrupt|close|skip)|enter to (?:confirm|select|submit|continue)|enter continue|esc skip|to navigate|shift\+tab to cycle|\? for shortcuts|ctrl\+o to (?:toggle|expand)|q to quit/i;
/** Claude's feedback survey over its input box; its header carries a `●` like real text. */
const SURVEY = /how is claude doing this session\?|^\s*1: bad\b.*0: dismiss/i;
/** What an agent writes starts with a marker (Claude `●`, Codex `•`, tool results `⎿`); a hint never does. */
const TEXT_MARKER = /^\s*[●⏺•⎿└]/;
/** The "Jump to bottom" pill Claude lays over a text row, wherever in the row it lands. */
const JUMP_PILL = /\s*Jump to bottom \(ctrl\+End\)\s*↓?\s*/g;
/** Claude's status glyphs at column 0 (spinner, "Crunched for 2m", "Waiting for 2 agents to finish"). */
const CLAUDE_STATUS = /^[*·✢✳✶✻✽]\s+\S/;
/** Claude indents all it says under a marker; a column-0 line without one is a band (a mod) or a banner. */
const CLAUDE_TEXT = /^(?:[●⏺❯>⎿│╭╰]|\s)/;
/** A band drawn like a status line: a gauge, or columns (two gaps of 2+ spaces). */
const BAND_SHAPE = /[▰▱]|\S {2,}\S.* {2,}\S/;
/** Codex's status rows over its composer: "Worked for 2m 10s • 09:41", "Working (12s)", queued inputs, terminals. */
const CODEX_STATUS = /^\s*(?:•\s*)?(?:Worked for\b|Working \(\d|Queued follow-up inputs)|\d+ background terminals? running/i;
/** Bands over the input box take at most this many rows. */
const BAND_LINES = 4;

/** A horizontal rule: mostly `─`. Claude draws one above and below its input box, and may label the top one. */
export function isRule(line) {
  const box = (line.match(/[─━═]/g) ?? []).length;
  return box >= 10 && box >= 0.5 * line.replace(/\s/g, "").length;
}

function isHint(line) {
  return HINT.test(line) && !CHOICE.test(line) && !TEXT_MARKER.test(line);
}

const lastIndex = (lines, from, test) => {
  for (let i = lines.length - 1; i >= from; i--) if (test(lines[i])) return i;
  return -1;
};

/**
 * Drops what sits between an agent's text and its input box: status rows and everything under them, then up to
 * BAND_LINES bands. For Claude a band starts at column 0 (its own text is indented under a marker); Codex's status
 * rows are known by their words. Other agents' bands are left alone rather than guessed at.
 */
function dropBands(lines, agent) {
  const from = Math.max(0, lines.length - 2 * BAND_LINES);
  const status = agent === "claude" ? CLAUDE_STATUS : agent === "codex" ? CODEX_STATUS : null;
  const message = agent === "claude" ? /^[●⏺❯]/ : /^\s*•/;
  const at = status ? lastIndex(lines, from, (l) => status.test(l)) : -1;
  // A status row with a message under it closed an earlier turn: only the row itself goes, not the newer text.
  const live = at >= 0 && !lines.slice(at + 1).some((l) => message.test(l));
  let out = (live ? lines.slice(0, at) : lines).filter((l) => !(status && status.test(l)));
  if (agent !== "claude") return out;
  let kept = out.length;
  for (let i = out.length - 1, seen = 0; i >= 0 && seen < BAND_LINES; i--) {
    const line = out[i];
    if (line.trim() === "") continue;
    seen++;
    const columnZero = !/^\s/.test(line);
    if (columnZero && (!CLAUDE_TEXT.test(line) || (/^[●⏺]/.test(line) && BAND_SHAPE.test(line)))) kept = i;
    else break;
  }
  return out.slice(0, kept);
}

/** A box closed right above the input box (Claude's welcome banner, Codex's session header) is frame. */
function dropTrailingBox(lines) {
  let end = lines.length - 1;
  while (end >= 0 && lines[end].trim() === "") end--;
  if (end < 0 || !/^\s*╰/.test(lines[end])) return lines;
  const top = lastIndex(lines.slice(0, end), Math.max(0, end - 20), (l) => /^\s*╭/.test(l));
  return top >= 0 ? lines.slice(0, top) : lines;
}

/**
 * What the agent said, without its frame. A question (the agent is blocked, or a choice is on screen while the feed
 * still says otherwise) ends at its last choice: the footer, loaders and task lists under it go. Otherwise the agent
 * waits at an input line near the bottom: the text above it (and above the rule on top of it), less the status rows,
 * bands and banners right over it, is what it said. `agent` is the kind herdr detected (`claude`, `codex`, …).
 */
export function agentText(text, { status = "", agent = "" } = {}) {
  let lines = String(text).split(/\r?\n/);
  const from = Math.max(0, lines.length - FRAME_LINES);
  const lastChoice = lastIndex(lines, from, (l) => CHOICE.test(l));
  const question = lastChoice >= 0 && (status === "blocked" || lines.slice(from).some((l) => MARKED_CHOICE.test(l) || CONFIRM_HINT.test(l)));
  if (question) {
    lines = lines.slice(0, lastChoice + 1);
  } else {
    // Bottom-up, the first input line with no question under it; a past prompt higher up never qualifies.
    let input = -1;
    for (let i = lines.length - 1; i >= 0 && input < 0; i--) {
      if (!INPUT_LINE.test(lines[i]) || MARKED_CHOICE.test(lines[i])) continue;
      if (lines.slice(i + 1).some((l) => MARKED_CHOICE.test(l) || CONFIRM_HINT.test(l))) continue;
      input = i;
    }
    if (input >= 0) {
      while (input > 0 && BOX_ROW.test(lines[input]) && BOX_ROW.test(lines[input - 1])) input--;
    } else {
      // No input line: an editor between two rules near the bottom (pi) starts at the upper one.
      const lower = lastIndex(lines, from, isRule);
      const upper = lower > 0 ? lastIndex(lines.slice(0, lower), Math.max(from, lower - 7), isRule) : -1;
      if (upper >= 0) input = upper + 1;
    }
    if (input >= 0) {
      let above = input - 1;
      while (above >= 0 && lines[above].trim() === "") above--;
      lines = dropTrailingBox(dropBands(lines.slice(0, above >= 0 && isRule(lines[above]) ? above : input), agent));
    }
  }
  return lines.map((l) => l.replace(JUMP_PILL, " ")).filter((l) => !isRule(l) && !isHint(l) && !SURVEY.test(l));
}

/**
 * The last `max` lines of what an agent said that carry text, cleaned and masked for the bar. `status` is the feed's
 * status, so a blocked agent keeps its question; `agent` its kind.
 */
export function screenLines(text, max, { status = "", agent = "" } = {}) {
  const lines = agentText(text, { status, agent })
    .map((l) => maskSecrets(asciiLine(l)))
    .filter((l) => l !== "");
  return lines.slice(-max);
}
