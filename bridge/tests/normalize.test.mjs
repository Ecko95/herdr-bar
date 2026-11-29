import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  HerdrError,
  asciiLine,
  countStatuses,
  feedStatus,
  machineAgents,
  maskSecrets,
  publicAgent,
  savedMachines,
  screenLines,
  sortAgents,
  stampSince,
  unwrap,
  workspaceLabels,
} from "../src/normalize.mjs";

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const json = (name) => JSON.parse(fixture(name));

test("herdr statuses map onto the feed's four", () => {
  assert.equal(feedStatus("blocked"), "blocked");
  assert.equal(feedStatus("working"), "working");
  assert.equal(feedStatus("done"), "done");
  assert.equal(feedStatus("idle"), "idle");
  assert.equal(feedStatus("unknown"), "idle");
  assert.equal(feedStatus(undefined), "idle");
});

test("unwrap returns the result and throws herdr's error code", () => {
  assert.equal(unwrap(json("agent-list.local.json"), "agent_list").type, "agent_list");
  assert.throws(() => unwrap(json("error.server-not-running.json"), "agent_list"), (err) => err instanceof HerdrError && err.code === "server_not_running");
  assert.throws(() => unwrap(json("workspace-list.local.json"), "agent_list"), /expected agent_list/);
  assert.throws(() => unwrap(null), /not a JSON object/);
});

test("agents are normalised with names, workspaces and keys", () => {
  const labels = workspaceLabels(json("workspace-list.local.json"));
  const agents = machineAgents(json("agent-list.local.json"), "local", labels);
  assert.equal(agents.length, 5);
  const [claude, reviewer, pi, gemini, opencode] = agents;
  assert.deepEqual(
    { key: claude.key, agent: claude.agent, name: claude.name, workspace: claude.workspace, status: claude.status, revision: claude.revision },
    { key: "local/w1:p1", agent: "claude", name: "claude", workspace: "api", status: "working", revision: 481 },
  );
  assert.equal(reviewer.name, "reviewer", "a started agent's name wins");
  assert.equal(reviewer.status, "blocked");
  assert.equal(pi.name, "pi (docs)", "display_agent comes next");
  assert.equal(gemini.status, "idle");
  assert.equal(gemini.herdr_status, "unknown");
  assert.equal(opencode.workspace, "w3", "an unknown workspace falls back to its id");
});

test("since is kept while the status holds and reset when it changes", () => {
  const first = stampSince(machineAgents(json("agent-list.local.json"), "local"), [], 1000);
  assert.ok(first.every((a) => a.since === 1000));
  const changed = json("agent-list.local.json");
  changed.result.agents[0].agent_status = "done";
  const second = stampSince(machineAgents(changed, "local"), first, 1060);
  assert.equal(second.find((a) => a.key === "local/w1:p1").since, 1060);
  assert.equal(second.find((a) => a.key === "local/w1:p2").since, 1000);
});

test("agents sort blocked, done, working, idle, then oldest first", () => {
  const agents = [
    { key: "a", status: "idle", since: 1 },
    { key: "b", status: "working", since: 5 },
    { key: "c", status: "blocked", since: 9 },
    { key: "d", status: "working", since: 2 },
    { key: "e", status: "done", since: 3 },
  ];
  assert.deepEqual(sortAgents(agents).map((a) => a.key), ["c", "e", "d", "b", "a"]);
  assert.deepEqual(countStatuses(agents), { blocked: 1, working: 2, done: 1, idle: 1 });
});

test("the public agent leaves bookkeeping out", () => {
  const [a] = stampSince(machineAgents(json("agent-list.local.json"), "local"), [], 1);
  assert.deepEqual(Object.keys(publicAgent(a)).sort(), ["agent", "key", "machine", "name", "pane", "revision", "since", "status", "workspace"]);
});

test("only enabled saved machines are polled", () => {
  assert.deepEqual(savedMachines(json("machine-list.json")), [{ id: "m_7f3a", label: "build-box" }]);
  assert.deepEqual(savedMachines({ not: "a list" }), []);
});

test("screen lines are ASCII, masked and non-empty", () => {
  const lines = screenLines(fixture("agent-read.codex-blocked.txt"), 6);
  assert.ok(lines.length <= 6);
  for (const l of lines) assert.match(l, /^[\x20-\x7e]+$/);
  assert.ok(lines.includes("> 1. Yes, run it") || lines.some((l) => l.includes("1. Yes, run it")));
  const all = lines.join("\n");
  assert.doesNotMatch(all, /npm_abcdefghijklmnop/);
  assert.doesNotMatch(all, /sk-proj-abcdefghijklmnop/);
  assert.match(all, /--token=\*\*\*\*/);
});

test("maskSecrets catches common token shapes", () => {
  assert.equal(maskSecrets("key ghp_abcdefghijklmnopqrstuvwxyz0123"), "key ****");
  assert.equal(maskSecrets("Authorization: Bearer abc.def.ghi"), "Authorization: Bearer ****");
  assert.equal(maskSecrets("password = 'hunter22'"), "password = ****");
  assert.equal(maskSecrets("AKIAABCDEFGHIJKLMNOP"), "****");
  assert.equal(maskSecrets("ordinary words stay"), "ordinary words stay");
});

test("asciiLine drops box drawing and keeps punctuation readable", () => {
  assert.equal(asciiLine("│ › 1. Yes — run it… │"), "1. Yes - run it...");
  assert.equal(asciiLine("“quoted” ‘single’"), "\"quoted\" 'single'");
});
