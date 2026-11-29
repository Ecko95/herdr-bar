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

/**
 * The name the bar shows for an agent: the name it was started with, else what an integration reported, else
 * the agent kind herdr detected.
 */
export function agentName(info) {
  return String(info.name || info.display_agent || info.agent || "agent");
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

const SECRET_PATTERNS = [
  // Provider keys and tokens with well-known prefixes.
  /\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  // `password=…`, `token: …`, `Authorization: Bearer …` and the like keep the key and lose the value.
  /\b((?:api[_-]?key|secret|token|passw(?:or)?d|authorization|bearer)\s*[:=]\s*(?:bearer\s+)?)("[^"]*"|'[^']*'|\S+)/gi,
  // Long opaque runs: hex or base64 of 32+ characters.
  /\b[A-Fa-f0-9]{32,}\b/g,
  /\b[A-Za-z0-9+/]{40,}={0,2}/g,
];

export function maskSecrets(line) {
  let out = line;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (match, key) => (typeof key === "string" && key !== match && /[:=]/.test(key) ? `${key}****` : "****"));
  }
  return out;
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

/** The last `max` lines of an agent's screen that carry text, cleaned and masked for the bar. */
export function screenLines(text, max) {
  const lines = String(text)
    .split(/\r?\n/)
    .map((l) => maskSecrets(asciiLine(l)))
    .filter((l) => l !== "");
  return lines.slice(-max);
}
