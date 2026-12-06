import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  HerdrError,
  agentName,
  titleName,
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
    { key: "local/w1:p1", agent: "claude", name: "api", workspace: "api", status: "working", revision: 481 },
  );
  assert.equal(reviewer.name, "reviewer", "a started agent's name wins");
  assert.equal(reviewer.status, "blocked");
  assert.equal(pi.name, "pi (docs)", "display_agent comes next");
  assert.equal(gemini.status, "idle");
  assert.equal(gemini.herdr_status, "unknown");
  assert.equal(opencode.workspace, "w3", "an unknown workspace falls back to its id");
  assert.equal(claude.name, "api", "no name or title: the folder it runs in");
  assert.equal(opencode.name, "opencode", "nothing else known: the agent kind");
});

test("unnamed agents of one kind stay apart by their terminal title", () => {
  const base = { agent: "claude", cwd: "/home/dev/shop" };
  assert.equal(agentName({ ...base, terminal_title_stripped: "audio-rework" }), "audio-rework");
  assert.equal(agentName({ ...base, terminal_title_stripped: "Claude Code" }), "shop", "a title that only names the kind is skipped");
  assert.equal(agentName({ ...base, terminal_title_stripped: "claude" }), "shop");
  assert.equal(agentName({ ...base, foreground_cwd: "C:\\Users\\me\\api", terminal_title_stripped: "" }), "api", "Windows paths too");
  assert.equal(agentName({ ...base, name: "reviewer", terminal_title_stripped: "audio-rework" }), "reviewer");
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
  assert.deepEqual(Object.keys(publicAgent(a)).sort(), ["agent", "key", "machine", "name", "pane", "revision", "seq", "since", "status", "workspace"]);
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

test("screen lines are what the agent said, not its input box, status lines or hints", () => {
  const read = (name, kind) => screenLines(fixture(`agent-read.${name}.txt`), 6, kind);
  assert.deepEqual(read("claude-done", { status: "done", agent: "claude" }), [
    "The migration finished: 1,204 rows moved, 0 errors.",
    "Next I would add the index on events.created_at (2 lines",
    "in schema.sql) and rerun the slow query to compare.",
    "Done. The report is in docs/migration.md.",
  ]);
  assert.deepEqual(read("claude-working", { status: "working", agent: "claude" }), ["Running the test suite now."], "the spinner is frame too");
  assert.deepEqual(read("codex-done", { status: "done", agent: "codex" }), ["Updated the parser and added two tests. All 48 tests pass."]);
});

test("a blocked agent keeps its question and choices, without hints or the task list", () => {
  const claude = screenLines(fixture("agent-read.claude-blocked.txt"), 4, { status: "blocked", agent: "claude" });
  assert.deepEqual(claude, [
    "Do you want to proceed?",
    "1. Yes",
    "2. Yes, and don't ask again for npm publish commands in /home/dev/api",
    "3. No, and tell Claude what to do differently (esc)",
  ]);
  const codex = screenLines(fixture("agent-read.codex-approval.txt"), 4, { status: "blocked", agent: "codex" });
  assert.deepEqual(codex, ["$ npm publish --access public", "1. Yes, proceed (y)", "2. Yes, and don't ask again for this command (a)", "3. No, and tell Codex what to do differently (esc)"]);
});

test("bands over Claude's input box are dropped: mods, gauges, the spinner", () => {
  const rule = "─".repeat(50);
  const screen = [
    "● The fix is in src/app.ts; all tests pass.",
    "✢ Kneading… (4m 20s · ↓ 22.4k tokens · thought for 11s)",
    "● full  $59.01  last $19.50  27m 1s  0% reuse",
    "Jev observe no API key: set the plugin option",
    "◷ cache 59:46 left  ·  ctx 424k/1M 42% ▰▰▰▰▱▱▱▱",
    "",
    rule,
    "❯ ",
    rule,
    "  Model: Opus 5.5 | Context: 46%",
  ].join("\n");
  assert.deepEqual(screenLines(screen, 4, { status: "working", agent: "claude" }), ["The fix is in src/app.ts; all tests pass."]);
  const idle = screen.replace(/✢[^\n]*\n/, "");
  assert.deepEqual(screenLines(idle, 4, { status: "done", agent: "claude" }), ["The fix is in src/app.ts; all tests pass."], "no spinner: bands go by shape");
});

test("maskSecrets catches common token shapes", () => {
  assert.equal(maskSecrets("key ghp_abcdefghijklmnopqrstuvwxyz0123"), "key ****");
  assert.equal(maskSecrets("Authorization: Bearer abc.def.ghi"), "Authorization: Bearer ****");
  assert.equal(maskSecrets("password = 'hunter22'"), "password = ****");
  assert.equal(maskSecrets("AKIAABCDEFGHIJKLMNOP"), "****");
  assert.equal(maskSecrets("ordinary words stay"), "ordinary words stay");
});

test("maskSecrets catches env-style names, more provider prefixes and URL passwords", () => {
  // Built from parts, so no secret-shaped literal sits in the repo.
  const v = "Q7x" + "9".repeat(21);
  assert.equal(maskSecrets(`DATABASE_PASSWORD=${v}`), "DATABASE_PASSWORD=****");
  assert.equal(maskSecrets(`JWT_SECRET: ${v}`), "JWT_SECRET: ****");
  assert.equal(maskSecrets(`STRIPE_SECRET_KEY=${v}`), "STRIPE_SECRET_KEY=****");
  assert.equal(maskSecrets(`export MY_SERVICE_TOKEN="${v}"`), "export MY_SERVICE_TOKEN=****");
  for (const prefix of ["sk_live_", "rk_test_", "glpat-", "npm_", "hf_"]) {
    assert.equal(maskSecrets(`key is ${prefix}${"a1".repeat(18)}`), "key is ****", prefix);
  }
  assert.equal(maskSecrets(`postgres://admin:${v}@db:5432/app`), "postgres://admin:****@db:5432/app");
  assert.equal(maskSecrets("see https://example.com/docs and src/app/main.ts:12"), "see https://example.com/docs and src/app/main.ts:12");
});

test("maskSecrets: quoted keys, CLI flags, PGPASSWORD, URL passwords with @, and ordinary text left alone", () => {
  const v = "Q7x" + "9".repeat(21);
  assert.equal(maskSecrets(`"password": "${v}"`), '"password": ****');
  assert.equal(maskSecrets(`PGPASSWORD=${v} psql`), "PGPASSWORD=**** psql");
  assert.equal(maskSecrets(`DB_PASS=${v}`), "DB_PASS=****");
  assert.equal(maskSecrets(`run --password ${v} --api-key=${v}`), "run --password **** --api-key=****");
  const url = maskSecrets(`postgres://u:p@ss${v}@db/app`);
  assert.ok(!url.includes(v) && url.endsWith("@db/app"), "a password holding @ is masked to the last @");
  const awsLike = "wJalr" + "XUtnFEMI/K7MDENG/bPxRfiCY" + "EXAMPLEKEY";
  assert.equal(maskSecrets(`secret is ${awsLike}`), "secret is ****", "base64 with slashes is not a path");
  for (const plain of ["Tokens: 12k", "key: value", "passed: 12 tests", "mkdir -p src/app", "--token-limit 5", "Read(src/components/dashboard/widgets/charts/LineChart.tsx)"]) {
    assert.equal(maskSecrets(plain), plain);
  }
});

test("terminal titles are cleaned before they name an agent", () => {
  assert.equal(titleName("joshua@desk: ~/dev/shop", "maki"), "", "a shell's title says nothing");
  assert.equal(titleName("~/dev/shop", "maki"), "");
  assert.equal(titleName("Action Required | fix login", "codex"), "fix login", "status words come out");
  assert.equal(titleName("[ ! ] Action Required", "grok"), "");
  assert.equal(titleName("deploy │ api", "claude"), "deploy api", "ASCII only, like screen lines");
  assert.equal(titleName(`DB_PASSWORD=${"Q7x" + "9".repeat(21)}`, "claude"), "DB_PASSWORD=****", "masked like screen lines");
});

test("asciiLine drops box drawing and keeps punctuation readable", () => {
  assert.equal(asciiLine("│ › 1. Yes — run it… │"), "1. Yes - run it...");
  assert.equal(asciiLine("“quoted” ‘single’"), "\"quoted\" 'single'");
});
