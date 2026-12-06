// The bridge's view of the herd: polls herdr for Local and every enabled saved machine, keeps the normalised
// state, and bumps a version number whenever anything the bar would show changes.
//
// Polling beats `events.subscribe` here: herdr's event history is not durable, and a slow subscriber is sent
// `events_lost` and disconnected. A poll of `agent list` is cheap and always complete.

import { randomInt } from "node:crypto";
import {
  countStatuses,
  machineAgents,
  publicAgent,
  savedMachines,
  sortAgents,
  stampSince,
  workspaceLabels,
} from "./normalize.mjs";

export const API = 1;
export const LOCAL = "local";

const DEFAULTS = {
  localEveryMs: 1500,
  remoteEveryMs: 5000,
  machinesEveryMs: 30000,
  labelsEveryMs: 10000,
  localTimeoutMs: 4000,
  remoteTimeoutMs: 8000,
  /** Failed polls in a row before a machine is shown as unreachable and its agents are dropped. */
  localFailuresToDrop: 3,
  remoteFailuresToDrop: 2,
};

export class Feed {
  /**
   * @param {object} opts
   * @param {object} opts.client - herdr client (see herdr.mjs cliClient)
   * @param {() => number} [opts.clock] - unix seconds
   * @param {(msg: string) => void} [opts.log]
   */
  constructor({ client, clock = () => Math.floor(Date.now() / 1000), log = () => {}, ...timing }) {
    this.client = client;
    this.clock = clock;
    this.log = log;
    this.timing = { ...DEFAULTS, ...timing };
    // A bar may still have the last bridge's version when the new bridge starts.
    this.v = randomInt(1, 2 ** 48);
    this.machines = new Map([[LOCAL, newMachine(LOCAL, "Local")]]);
    this.lastLocalOk = Date.now();
    this.waiters = new Set();
    this.timers = new Set();
    this.stopped = false;
    this.fingerprint = "";
    this.publish();
  }

  // -- polling -----------------------------------------------------------------------------------------------

  start() {
    this.loop(() => this.pollMachine(LOCAL), this.timing.localEveryMs);
    this.loop(() => this.refreshMachines(), this.timing.machinesEveryMs);
  }

  stop() {
    this.stopped = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    for (const w of this.waiters) w();
    this.waiters.clear();
  }

  /** Runs `task` now and then again `everyMs` after each run finishes, so a slow call never overlaps itself. */
  loop(task, everyMs, shouldContinue = () => true) {
    const run = async () => {
      if (this.stopped || !shouldContinue()) return;
      try {
        await task();
      } catch (err) {
        this.log(String(err?.message ?? err));
      }
      if (this.stopped || !shouldContinue()) return;
      const t = setTimeout(() => {
        this.timers.delete(t);
        run();
      }, everyMs);
      this.timers.add(t);
    };
    run();
  }

  /** Picks up machines added, enabled, renamed, disabled or removed in herdr; each new one gets its own loop. */
  async refreshMachines() {
    let saved;
    try {
      saved = savedMachines(await this.client.machineList());
    } catch (err) {
      this.log(`machine list: ${err.message}`);
      return;
    }
    const wanted = new Map(saved.map((m) => [m.id, m]));
    for (const id of [...this.machines.keys()]) {
      if (id !== LOCAL && !wanted.has(id)) this.machines.delete(id);
    }
    for (const m of saved) {
      const existing = this.machines.get(m.id);
      if (existing) {
        existing.label = m.label;
        continue;
      }
      this.machines.set(m.id, newMachine(m.id, m.label));
      this.loop(() => this.pollMachine(m.id), this.timing.remoteEveryMs, () => this.machines.has(m.id));
    }
    this.publish();
  }

  async pollMachine(id) {
    const m = this.machines.get(id);
    if (!m) return;
    const local = id === LOCAL;
    const machineArg = local ? null : id;
    const timeoutMs = local ? this.timing.localTimeoutMs : this.timing.remoteTimeoutMs;
    try {
      const response = await this.client.agentList(machineArg, timeoutMs);
      // Labels are refreshed on a slower clock, or at once when an agent sits in a workspace not seen before.
      const unknownWorkspace = (response?.result?.agents ?? []).some((a) => a && !m.labels.has(a.workspace_id));
      if (unknownWorkspace || Date.now() - m.labelsAt > this.timing.labelsEveryMs) {
        try {
          m.labels = workspaceLabels(await this.client.workspaceList(machineArg, timeoutMs));
          m.labelsAt = Date.now();
        } catch (err) {
          this.log(`${m.label}: workspace list: ${err.message}`);
          m.labelsAt = Date.now();
        }
      }
      const fresh = machineAgents(response, id, m.labels);
      if (!this.machines.has(id)) return; // removed while the call ran
      m.agents = stampSince(fresh, m.agents, this.clock());
      if (!m.reachable || m.error) this.log(`${m.label}: reachable`);
      m.reachable = true;
      m.error = null;
      m.failures = 0;
      if (local) this.lastLocalOk = Date.now();
    } catch (err) {
      m.failures += 1;
      const message = String(err?.message ?? err);
      if (m.error !== message) this.log(`${m.label}: ${message}`);
      m.error = message;
      const limit = local ? this.timing.localFailuresToDrop : this.timing.remoteFailuresToDrop;
      if (m.failures >= limit) {
        // Stale agents must not keep a blocked alert on the bar.
        m.reachable = false;
        m.agents = [];
      }
    }
    this.publish();
  }

  // -- state -------------------------------------------------------------------------------------------------

  agents() {
    return sortAgents([...this.machines.values()].flatMap((m) => m.agents));
  }

  find(machine, pane) {
    return this.machines.get(machine)?.agents.find((a) => a.pane === pane) ?? null;
  }

  machineList() {
    return [...this.machines.values()].map((m) => ({ id: m.id, label: m.label, reachable: m.reachable }));
  }

  /** Recomputes what the bar would see; a difference bumps `v` and wakes long polls. */
  publish() {
    const view = { machines: this.machineList(), agents: this.agents().map(publicAgent) };
    const fingerprint = JSON.stringify(view);
    if (fingerprint === this.fingerprint) return;
    this.fingerprint = fingerprint;
    this.view = view;
    this.v += 1;
    for (const w of this.waiters) w();
    this.waiters.clear();
  }

  snapshot() {
    const { machines, agents } = this.view;
    return { api: API, v: this.v, now: this.clock(), counts: countStatuses(agents), machines, agents };
  }

  /** Resolves when `v` moves past `since`, or after `ms`. */
  waitForChange(since, ms) {
    if (this.v !== since || ms <= 0 || this.stopped) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(t);
        this.waiters.delete(done);
        resolve();
      };
      const t = setTimeout(done, ms);
      this.waiters.add(done);
    });
  }
}

function newMachine(id, label) {
  return { id, label, reachable: false, error: null, failures: 0, agents: [], labels: new Map(), labelsAt: 0 };
}
