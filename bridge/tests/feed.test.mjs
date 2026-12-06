import assert from "node:assert/strict";
import { test } from "node:test";
import { Feed } from "../src/feed.mjs";
import { fakeClient, json } from "./helpers.mjs";

const quiet = () => {};

test("a local poll fills the feed, sorted and counted", async () => {
  const client = fakeClient({ machines: { local: json("agent-list.local.json") } });
  const feed = new Feed({ client, clock: () => 1000, log: quiet });
  await feed.pollMachine("local");
  const s = feed.snapshot();
  assert.equal(s.api, 1);
  assert.deepEqual(s.counts, { blocked: 1, working: 1, done: 1, idle: 2 });
  assert.equal(s.agents[0].key, "local/w1:p2", "blocked comes first");
  assert.equal(s.agents[0].workspace, "api");
  assert.deepEqual(s.machines, [{ id: "local", label: "Local", reachable: true }]);
});

test("v moves only when something the bar shows changes", async () => {
  const client = fakeClient({ machines: { local: json("agent-list.local.json") } });
  const feed = new Feed({ client, clock: () => 1000, log: quiet });
  await feed.pollMachine("local");
  const v = feed.v;
  await feed.pollMachine("local");
  assert.equal(feed.v, v, "same answer, same version");
  const next = json("agent-list.local.json");
  next.result.agents[1].agent_status = "working";
  client.machines.local = next;
  await feed.pollMachine("local");
  assert.equal(feed.v, v + 1);
});

test("a failing machine is dropped after its failure limit, then comes back", async () => {
  const client = fakeClient({ machines: { local: json("agent-list.local.json") } });
  const feed = new Feed({ client, clock: () => 1000, log: quiet });
  await feed.pollMachine("local");
  client.machines.local = new Error("herdr agent list: no server");
  await feed.pollMachine("local");
  await feed.pollMachine("local");
  assert.equal(feed.snapshot().agents.length, 5, "two hiccups keep the last picture");
  await feed.pollMachine("local");
  assert.equal(feed.snapshot().agents.length, 0, "stale agents must not keep an alert up");
  assert.equal(feed.snapshot().machines[0].reachable, false);
  client.machines.local = json("agent-list.local.json");
  await feed.pollMachine("local");
  assert.equal(feed.snapshot().agents.length, 5);
});

test("saved machines are added, polled with --machine, and removed", async () => {
  const client = fakeClient({
    machines: { local: json("agent-list.local.json"), m_7f3a: json("agent-list.remote.json") },
    machineList: json("machine-list.json"),
  });
  const feed = new Feed({ client, clock: () => 1000, log: quiet, remoteEveryMs: 60_000 });
  await feed.refreshMachines();
  await new Promise((r) => setImmediate(r));
  await feed.pollMachine("m_7f3a");
  const s = feed.snapshot();
  assert.deepEqual(s.machines.map((m) => m.label), ["Local", "build-box"]);
  assert.ok(s.agents.some((a) => a.key === "m_7f3a/w1:p1" && a.status === "blocked"));
  assert.ok(client.calls.some(([name, machine]) => name === "agentList" && machine === "m_7f3a"));
  assert.ok(!client.calls.some(([, machine]) => machine === "m_disabled"), "disabled machines are not polled");

  client.machineList = async () => [];
  await feed.refreshMachines();
  assert.deepEqual(feed.snapshot().machines.map((m) => m.id), ["local"]);
  feed.stop();
});

test("waitForChange resolves on a change or after the wait", async () => {
  const client = fakeClient({ machines: { local: json("agent-list.local.json") } });
  const feed = new Feed({ client, clock: () => 1000, log: quiet });
  const v = feed.v;
  const t0 = performance.now();
  await feed.waitForChange(v, 50);
  assert.ok(performance.now() - t0 >= 40, "nothing changed: waited");
  const waiting = feed.waitForChange(v, 5000);
  await feed.pollMachine("local");
  await waiting;
  assert.ok(performance.now() - t0 < 2000, "woken by the change");
  await feed.waitForChange(v - 1, 5000); // already past: returns at once
});

test("the local herdr's last good answer is tracked for --exit-with-herdr", async () => {
  const client = fakeClient({ machines: { local: new Error("down") } });
  const feed = new Feed({ client, log: quiet });
  feed.lastLocalOk = 0;
  await feed.pollMachine("local");
  assert.equal(feed.lastLocalOk, 0);
  client.machines.local = json("agent-list.local.json");
  await feed.pollMachine("local");
  assert.ok(feed.lastLocalOk > 0);
});
