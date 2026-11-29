#!/usr/bin/env node
// A stand-in for the herdr CLI, for trying the bridge and the bar app without real agents:
//
//   HERDR_BAR_HERDR=bridge/tests/fake-herdr.mjs node bridge/bin/herdr-bar-bridge.mjs serve
//
// It answers `agent list`, `workspace list`, `machine list --json`, `agent read`, `agent focus` and `--version`
// from the fixtures. Statuses cycle every 20 seconds, so the bar shows agents finishing and getting blocked.
// FAKE_HERDR_STATIC=1 keeps the fixtures as they are.

import { readFileSync } from "node:fs";

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
let args = process.argv.slice(2);
let machine = null;
if (args[0] === "--machine") {
  machine = args[1];
  args = args.slice(2);
}
const cmd = args.slice(0, 2).join(" ");

const CYCLE = ["working", "working", "blocked", "done", "idle"];
function cycled(list) {
  if (process.env.FAKE_HERDR_STATIC) return list;
  const step = Math.floor(Date.now() / 20000);
  // As in herdr: a status change moves state_change_seq; revision follows the pane's title and metadata only.
  list.result.agents.forEach((a, i) => {
    a.agent_status = CYCLE[(step + i * 2) % CYCLE.length];
    a.state_change_seq = (a.state_change_seq ?? 0) + step;
  });
  return list;
}

if (args[0] === "--version") {
  console.log("herdr 0.9.5 (fake)");
} else if (cmd === "agent list") {
  const list = JSON.parse(fixture(machine ? "agent-list.remote.json" : "agent-list.local.json"));
  console.log(JSON.stringify(cycled(list)));
} else if (cmd === "workspace list") {
  console.log(machine ? '{"id":"x","result":{"type":"workspace_list","workspaces":[]}}' : fixture("workspace-list.local.json").trim());
} else if (cmd === "machine list") {
  console.log(fixture("machine-list.json").trim());
} else if (cmd === "agent read") {
  process.stdout.write(fixture("agent-read.codex-blocked.txt"));
} else if (cmd === "agent focus") {
  console.log('{"id":"cli:agent:focus","result":{"type":"ok"}}');
} else {
  console.error(JSON.stringify({ id: "fake", error: { code: "unsupported", message: `fake herdr does not know: ${args.join(" ")}` } }));
  process.exit(1);
}
