import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Feed } from "../src/feed.mjs";
import { createBridgeServer } from "../src/server.mjs";
import { fakeClient, fixture, json } from "./helpers.mjs";

const TOKEN = "a".repeat(64);
let feed, client, server, base, actionsServer, actionsBase;

async function listen(s) {
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${s.address().port}`;
}

before(async () => {
  client = fakeClient({ machines: { local: json("agent-list.local.json") }, screen: fixture("agent-read.codex-blocked.txt") });
  feed = new Feed({ client, clock: () => 2000, log: () => {} });
  await feed.pollMachine("local");
  server = createBridgeServer({ feed, client, token: TOKEN, herdrVersion: () => "0.9.5", version: "1.0.0" });
  base = await listen(server);
  actionsServer = createBridgeServer({ feed, client, token: TOKEN, actionsEnabled: true });
  actionsBase = await listen(actionsServer);
});

after(() => {
  feed.stop();
  server.close();
  actionsServer.close();
});

const auth = { Authorization: `Bearer ${TOKEN}` };
const get = (path, headers = auth, at = base) => fetch(at + path, { headers });
const post = (path, body, at = actionsBase) => fetch(at + path, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("every request needs the token", async () => {
  for (const path of ["/v1/health", "/v1/state", "/v1/agent/local/w1:p2/screen"]) {
    const res = await get(path, {});
    assert.equal(res.status, 401, path);
    assert.equal((await res.json()).error, "unauthorized");
  }
  const refused = await get("/v1/state", { Authorization: "Bearer nope" });
  assert.equal(refused.status, 401);
  assert.equal((await refused.json()).pid, process.pid, "refusals name the bridge's pid, so stop can check it");
});

test("health names the api, herdr and machines", async () => {
  const body = await (await get("/v1/health")).json();
  assert.deepEqual(body, { api: 1, bridge: "1.0.0", pid: process.pid, herdr: "0.9.5", actions: false, machines: [{ id: "local", label: "Local", reachable: true }] });
});

test("state: full first, then a tiny unchanged answer", async () => {
  const full = await (await get("/v1/state")).json();
  assert.equal(full.agents.length, 5);
  assert.equal(full.now, 2000);
  assert.deepEqual(full.counts, { blocked: 1, working: 1, done: 1, idle: 2 });
  const same = await (await get(`/v1/state?v=${full.v}`)).json();
  assert.deepEqual(same, { api: 1, v: full.v, now: 2000, unchanged: true });
  const stale = await (await get(`/v1/state?v=${full.v - 1}`)).json();
  assert.equal(stale.agents.length, 5);
});

test("a fresh bridge sends full state to a client holding the previous bridge's version", async (t) => {
  const previous = await (await get("/v1/state")).json();
  const restarted = new Feed({ client, clock: () => 2000 });
  await restarted.pollMachine("local");
  const replacement = createBridgeServer({ feed: restarted, client, token: TOKEN });
  t.after(() => replacement.close());
  const at = await listen(replacement);
  const current = await (await get(`/v1/state?v=${previous.v}`, auth, at)).json();
  assert.notEqual(current.v, previous.v);
  assert.deepEqual(current.agents, previous.agents);
});

test("a long poll returns as soon as the state changes", async () => {
  const { v } = await (await get("/v1/state")).json();
  const started = performance.now();
  const pending = get(`/v1/state?v=${v}&wait=10`).then((r) => r.json());
  setTimeout(() => {
    const next = json("agent-list.local.json");
    next.result.agents[1].agent_status = "working";
    client.machines.local = next;
    feed.pollMachine("local");
  }, 100);
  const body = await pending;
  assert.ok(performance.now() - started < 5000);
  assert.equal(body.v, v + 1);
  assert.equal(body.counts.blocked, 0);
  client.machines.local = json("agent-list.local.json");
  await feed.pollMachine("local");
});

test("screen lines for one agent, capped and masked", async () => {
  const body = await (await get("/v1/agent/local/w1%3Ap2/screen?lines=4")).json();
  assert.equal(body.key, "local/w1:p2");
  assert.equal(body.lines.length, 4);
  assert.doesNotMatch(body.lines.join(" "), /sk-proj-abc/);
  const capped = await (await get("/v1/agent/local/w1:p2/screen?lines=50")).json();
  assert.ok(capped.lines.length <= 6);
  assert.equal((await get("/v1/agent/local/w9:p9/screen")).status, 404);
});

test("a slow screen read answers 504 inside the bar's 5 s, then serves the finished read", { timeout: 15000 }, async () => {
  const slow = fakeClient({ machines: { local: json("agent-list.local.json") }, screen: "late line\n" });
  let reads = 0;
  let finish;
  slow.agentRead = () => {
    reads += 1;
    // Ends when the test says so, not on a timer: on a busy machine a timer let the second ask arrive first.
    return new Promise((r) => (finish = () => r("late line\n")));
  };
  const slowFeed = new Feed({ client: slow, log: () => {} });
  await slowFeed.pollMachine("local");
  const s = createBridgeServer({ feed: slowFeed, client: slow, token: TOKEN });
  const at = await listen(s);
  try {
    const t0 = performance.now();
    const first = await get("/v1/agent/local/w1:p1/screen", auth, at);
    assert.equal(first.status, 504);
    assert.ok(performance.now() - t0 < 5000);
    finish();
    const second = await get("/v1/agent/local/w1:p1/screen", auth, at);
    assert.equal(second.status, 200);
    assert.deepEqual((await second.json()).lines, ["late line"]);
    assert.equal(reads, 1, "the slow read was shared, not started again");
  } finally {
    // A failed assertion must not leave the server open: that held the whole test file until the runner gave up.
    s.closeAllConnections();
    s.close();
    slowFeed.stop();
  }
});

test("approve and deny are off by default; focus is not", async () => {
  const res = await post("/v1/agent/local/w1:p2/action", { action: "approve", revision: 96, seq: 7 }, base);
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, "actions_disabled");
  const focus = await post("/v1/agent/local/w1:p2/action", { action: "focus" }, base);
  assert.equal(focus.status, 200);
  assert.ok(client.calls.some(([name, m, pane]) => name === "agentFocus" && m === "local" && pane === "w1:p2"));
});

test("approve and deny are pinned to the revision and status change the bar saw", async () => {
  assert.equal((await post("/v1/agent/local/w1:p2/action", { action: "approve", revision: 95, seq: 7 })).status, 409);
  // herdr keeps `revision` through a status change; only `seq` shows that the prompt is a different one.
  const stale = await post("/v1/agent/local/w1:p2/action", { action: "deny", revision: 96, seq: 6 });
  assert.equal(stale.status, 409);
  assert.deepEqual(await stale.json(), { error: "stale", message: "the agent changed since the bar looked", revision: 96, seq: 7, status: "blocked" });
  assert.equal((await post("/v1/agent/local/w1:p2/action", { action: "approve", revision: 96 })).status, 409, "seq is required");
  assert.equal((await post("/v1/agent/local/w1:p2/action", { action: "approve" })).status, 409);
  assert.equal((await post("/v1/agent/local/w1:p2/action", { action: "type", revision: 96, seq: 7, text: "rm -rf /" })).status, 400, "no free text, ever");
});

test("approve and deny only for a blocked agent, and not yet implemented", async () => {
  assert.equal((await post("/v1/agent/local/w1:p1/action", { action: "approve", revision: 481, seq: 12 })).status, 409, "working, not blocked");
  assert.equal((await post("/v1/agent/local/w1:p2/action", { action: "approve", revision: 96, seq: 7 })).status, 501);
});

test("the allow-list refuses other LAN clients", async () => {
  const narrow = createBridgeServer({ feed, client, token: TOKEN, allowList: ["10.0.4.20"] });
  const at = await listen(narrow);
  const res = await get("/v1/state", auth, at);
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, "not_lan");
  narrow.close();
});

test("unknown routes are 404", async () => {
  assert.equal((await get("/v1/nope")).status, 404);
  assert.equal((await get("/")).status, 404);
});
