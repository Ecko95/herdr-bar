// The bridge's HTTP API, feed contract v1. Small, versioned and documented in the README, so other displays
// (a phone widget, a Stream Deck key, a status light) can use it too.

import { createServer } from "node:http";
import { API } from "./feed.mjs";
import { screenLines } from "./normalize.mjs";
import { bearer, clientAllowed, tokenMatches } from "./security.mjs";

/**
 * A long poll waits at most this long. The BUSY Bar asks with `wait=3`: its firmware ends any request that has had
 * no data for 5 s. Other clients may wait longer.
 */
const MAX_WAIT_S = 25;
/** Screen reads answer within this, so they too finish inside the bar's 5 s. A slow SSH machine gets a 504. */
const SCREEN_TIMEOUT_MS = 4000;
export const MAX_SCREEN_LINES = 6;
/** One agent's screen is read from herdr at most this often, however many clients ask. */
const SCREEN_CACHE_MS = 1000;
const MAX_BODY = 1024;
export const ACTIONS = ["approve", "deny", "focus"];

export function createBridgeServer({ feed, client, token, allowList = [], actionsEnabled = false, herdrVersion = () => null, version = "0", log = () => {} }) {
  const screens = new Map(); // key → { at, promise }

  /**
   * The agent's last MAX_SCREEN_LINES lines of what it said. Its frame (input box, status lines, hints: up to about
   * 10 rows) and empty rows are dropped, so four times as many rows are read.
   */
  async function readScreen(agent) {
    const cached = screens.get(agent.key);
    // A read still running is shared, however old; a finished one is reused for SCREEN_CACHE_MS. A new status reads
    // again: the frame is cut differently for a question.
    if (cached && cached.status === agent.status && (!cached.done || Date.now() - cached.at < SCREEN_CACHE_MS)) return cached.promise;
    const machine = agent.machine === "local" ? null : agent.machine;
    const entry = { at: Date.now(), status: agent.status, done: false, promise: null };
    const kind = { status: agent.status, agent: agent.agent };
    entry.promise = client.agentRead(machine, agent.pane, MAX_SCREEN_LINES * 4).then((text) => screenLines(text, MAX_SCREEN_LINES, kind));
    entry.promise.then(
      () => Object.assign(entry, { done: true, at: Date.now() }),
      () => screens.delete(agent.key),
    );
    screens.set(agent.key, entry);
    const promise = entry.promise;
    // Forget agents that left, so the cache stays small.
    if (screens.size > 64) for (const k of screens.keys()) if (!feed.agents().some((a) => a.key === k)) screens.delete(k);
    return promise;
  }

  async function handle(req, res) {
    const url = new URL(req.url ?? "/", "http://bridge");
    const path = url.pathname.replace(/\/+$/, "") || "/";

    // `pid` on every answer, refusals included: `herdr-bar-bridge stop` checks it before it signals a process.
    if (!clientAllowed(req.socket.remoteAddress, allowList)) return send(res, 403, { error: "not_lan", message: "the bridge only answers clients on your local network", pid: process.pid });
    if (!tokenMatches(token, bearer(req.headers.authorization))) return send(res, 401, { error: "unauthorized", message: "missing or wrong token", pid: process.pid });

    if (req.method === "GET" && path === "/v1/health") {
      return send(res, 200, { api: API, bridge: version, pid: process.pid, herdr: herdrVersion(), actions: actionsEnabled, machines: feed.machineList() });
    }

    if (req.method === "GET" && path === "/v1/state") {
      const seen = Number.parseInt(url.searchParams.get("v") ?? "", 10);
      const wait = Math.min(MAX_WAIT_S, Math.max(0, Number.parseInt(url.searchParams.get("wait") ?? "0", 10) || 0));
      if (Number.isFinite(seen) && seen === feed.v && wait > 0) {
        let gone = false;
        req.on("close", () => (gone = true));
        await feed.waitForChange(seen, wait * 1000);
        if (gone) return;
      }
      if (Number.isFinite(seen) && seen === feed.v) return send(res, 200, { api: API, v: feed.v, now: feed.clock(), unchanged: true });
      return send(res, 200, feed.snapshot());
    }

    const agentRoute = /^\/v1\/agent\/([^/]+)\/([^/]+)\/(screen|action)$/.exec(path);
    if (agentRoute) {
      let machine, pane;
      try {
        machine = decodeURIComponent(agentRoute[1]);
        pane = decodeURIComponent(agentRoute[2]);
      } catch {
        return send(res, 400, { error: "bad_path" });
      }
      const agent = feed.find(machine, pane);
      if (!agent) return send(res, 404, { error: "no_agent", message: `no agent ${machine}/${pane}` });

      if (agentRoute[3] === "screen" && req.method === "GET") {
        const lines = Math.min(MAX_SCREEN_LINES, Math.max(1, Number.parseInt(url.searchParams.get("lines") ?? "", 10) || MAX_SCREEN_LINES));
        try {
          let timer;
          const timeout = new Promise((resolve) => (timer = setTimeout(() => resolve(null), SCREEN_TIMEOUT_MS)));
          const all = await Promise.race([readScreen(agent), timeout]);
          clearTimeout(timer);
          // The read goes on in the background and lands in the cache for the next ask.
          if (all === null) return send(res, 504, { error: "herdr_slow", message: "herdr is still reading the agent; ask again" });
          return send(res, 200, { key: agent.key, status: agent.status, lines: all.slice(-lines), now: feed.clock() });
        } catch (err) {
          log(`screen ${agent.key}: ${err.message}`);
          return send(res, 502, { error: "herdr_failed", message: "herdr could not read the agent" });
        }
      }

      if (agentRoute[3] === "action" && req.method === "POST") {
        let body;
        try {
          body = JSON.parse(await readBody(req));
        } catch {
          return send(res, 400, { error: "bad_body", message: 'expected {"action":"approve"|"deny"|"focus","revision":<n>,"seq":<n>}' });
        }
        const action = body?.action;
        if (!ACTIONS.includes(action)) return send(res, 400, { error: "bad_action", message: `action must be one of ${ACTIONS.join(", ")}` });
        // Focus only changes which pane herdr shows and answers nothing, so it needs neither the opt-in nor a pin.
        if (action === "focus") {
          try {
            await client.agentFocus(agent.machine === "local" ? null : agent.machine, agent.pane);
            return send(res, 200, { ok: true });
          } catch (err) {
            log(`focus ${agent.key}: ${err.message}`);
            return send(res, 502, { error: "herdr_failed", message: "herdr could not focus the agent" });
          }
        }
        if (!actionsEnabled) return send(res, 403, { error: "actions_disabled", message: "start the bridge with HERDR_BAR_ACTIONS=1 to allow approve and deny" });
        // Pin the agent: a press made for one screen must never land on another prompt. herdr's `revision` follows
        // the pane's title and metadata but not its status; `seq` (state_change_seq) moves on every status change.
        if (body.revision !== agent.revision || body.seq !== agent.state_seq) {
          return send(res, 409, { error: "stale", message: "the agent changed since the bar looked", revision: agent.revision, seq: agent.state_seq, status: agent.status });
        }
        if (agent.status !== "blocked") return send(res, 409, { error: "not_blocked", message: "the agent is not waiting for an answer", status: agent.status });
        return send(res, 501, { error: "not_implemented", message: "approve and deny need per-agent key maps, coming in a later version; use focus" });
      }
    }

    return send(res, 404, { error: "not_found" });
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      log(`request ${req.method} ${req.url}: ${err?.stack ?? err}`);
      if (!res.headersSent) send(res, 500, { error: "internal" });
    });
  });
  // The bar keeps one connection for its long poll; idle sockets are not kept forever.
  server.keepAliveTimeout = (MAX_WAIT_S + 5) * 1000;
  server.headersTimeout = (MAX_WAIT_S + 10) * 1000;
  server.requestTimeout = (MAX_WAIT_S + 10) * 1000;
  return server;
}

function send(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store",
  });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
