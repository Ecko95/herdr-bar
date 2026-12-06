// The feed the bridge serves (contract v1) and the pure rules the app applies to it. No device calls here, so
// everything in this file is unit-tested with Node.

export type Status = "blocked" | "working" | "done" | "idle";
export const STATUSES: readonly Status[] = ["blocked", "working", "done", "idle"];

export type Agent = {
  /** `<machine>/<pane>`, stable while the agent lives in that pane. */
  key: string;
  machine: string;
  pane: string;
  /** Agent kind as herdr detects it: claude, codex, pi, … */
  agent: string;
  name: string;
  workspace: string;
  status: Status;
  /** Unix seconds on the bridge's clock: since when the agent is in this status. */
  since: number;
  revision: number;
};

export type Machine = { id: string; label: string; reachable: boolean };

export type State = {
  api: number;
  v: number;
  now: number;
  counts: Record<Status, number>;
  machines: Machine[];
  agents: Agent[];
};

/** `/v1/state?v=<n>` when nothing changed. */
export type Unchanged = { api: number; v: number; now: number; unchanged: true };

/** The newest bridge protocol this app understands. */
export const API = 1;
export const DEFAULT_PORT = "8791";

/** "192.168.1.20, 10.0.4.21:8791" → ["http://192.168.1.20:8791", "http://10.0.4.21:8791"]. */
export function parseHosts(host: string): string[] {
  return host
    .split(",")
    .map((h) => h.trim().replace(/\/+$/, ""))
    .filter((h) => h !== "")
    .map((h) => (h.includes("://") ? h : `http://${h}`))
    .map((h) => (/:\d+$/.test(h.replace(/^[a-z]+:\/\//, "")) ? h : `${h}:${DEFAULT_PORT}`));
}

/** The address as the screen shows it: no scheme, no default port. */
export function shortHost(base: string): string {
  return base.replace(/^[a-z]+:\/\//, "").replace(new RegExp(`:${DEFAULT_PORT}$`), "");
}

/** The bar's fonts are printable ASCII only; anything else becomes "?" and long text is cut. */
export function ascii(text: string, max = 64): string {
  let out = "";
  for (let i = 0; i < text.length && out.length < max; i++) {
    const c = text.charCodeAt(i);
    out += c >= 32 && c <= 126 ? text[i] : "?";
  }
  return out;
}

/** Validates a parsed `/v1/state` answer enough that the screens can trust it. */
export function isState(x: unknown): x is State {
  const s = x as State;
  return (
    !!s &&
    typeof s.v === "number" &&
    typeof s.now === "number" &&
    Array.isArray(s.agents) &&
    Array.isArray(s.machines) &&
    !!s.counts &&
    STATUSES.every((k) => typeof s.counts[k] === "number")
  );
}

export function isUnchanged(x: unknown): x is Unchanged {
  return !!x && (x as Unchanged).unchanged === true && typeof (x as Unchanged).v === "number";
}

/**
 * Where an agent is, in a few letters: its machine's label when it is on a saved machine, else its workspace.
 * Local agents read "codex needs you - api"; remote ones "codex needs you - build-box".
 */
export function place(agent: Agent, machines: readonly Machine[]): string {
  if (agent.machine !== "local") return machines.find((m) => m.id === agent.machine)?.label ?? agent.machine;
  return agent.workspace;
}

/** The agents the list and the back screen show; idle ones only when the setting asks for them. */
export function visibleAgents(state: State, showIdle: boolean): Agent[] {
  return showIdle ? state.agents : state.agents.filter((a) => a.status !== "idle");
}

/** An alert is for one blocked spell of one agent: the same agent blocked again later alerts again. */
export const alertId = (a: Agent) => `${a.key}@${a.since}`;

/**
 * Seconds an agent stays blocked before it takes over the screen and chimes: a question answered at the keyboard
 * right away never interrupts. The counters and the back screen show it at once.
 */
export const ALERT_GRACE_S = 20;

/**
 * The newest blocked agent, skipping acknowledgements when supplied. With `now` (the bridge's clock), only agents
 * blocked for at least `ALERT_GRACE_S` count.
 */
export function nextAlert(state: State, acknowledged?: ReadonlySet<string>, now?: number): Agent | null {
  let pick: Agent | null = null;
  for (const a of state.agents) {
    if (a.status !== "blocked" || acknowledged?.has(alertId(a))) continue;
    if (now !== undefined && now - a.since < ALERT_GRACE_S) continue;
    if (!pick || a.since > pick.since) pick = a;
  }
  return pick;
}

export function screenAgents(state: State, alert: Agent | null, openDetail: Agent | null) {
  const back = alert ?? nextAlert(state);
  const detail = !alert && openDetail?.key !== back?.key ? openDetail : null;
  return { back, detail };
}

/** Acknowledgements for spells that ended are forgotten, so the set does not grow forever. */
export function pruneAcknowledged(state: State, acknowledged: Set<string>): void {
  const live = new Set(state.agents.filter((a) => a.status === "blocked").map(alertId));
  for (const id of acknowledged) if (!live.has(id)) acknowledged.delete(id);
}

/** The one-line summary under the counters: what matters most right now. */
export function summary(state: State): { text: string; status: Status | null } {
  const blocked = nextAlert(state);
  if (blocked) {
    const more = state.counts.blocked > 1 ? ` +${state.counts.blocked - 1}` : "";
    return { text: `${blocked.name} needs you - ${place(blocked, state.machines)}${more}`, status: "blocked" };
  }
  const done = state.agents.find((a) => a.status === "done");
  if (done) return { text: `${done.name} done - ${place(done, state.machines)}`, status: "done" };
  if (state.counts.working > 0) return { text: `${state.counts.working} working`, status: "working" };
  if (state.agents.length > 0) return { text: "All quiet", status: null };
  const down = state.machines.filter((m) => !m.reachable).length;
  return { text: down > 0 ? `${down} machine${down > 1 ? "s" : ""} unreachable` : "No agents", status: null };
}
