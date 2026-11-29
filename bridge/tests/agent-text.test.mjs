// Screens built from real agent layouts (herdr 0.9.5's detection manifests and captured panes), with made-up text.
// Each one is a case where an earlier version lost the agent's own words or showed its frame.

import assert from "node:assert/strict";
import { test } from "node:test";
import { screenLines } from "../src/normalize.mjs";

const RULE = "─".repeat(40);
const claudeBox = ["", RULE, "❯ ", RULE, "  ? for shortcuts"];
const codexBox = ["", "› Ask Codex to do anything", "", "  gpt-5.5 xhigh · ~/dev/api · 64% context left", "  ? for shortcuts"];
const read = (rows, agent, status = "done", max = 6) => screenLines(rows.join("\n"), max, { agent, status });

test("output shaped like a status line is kept", () => {
  assert.deepEqual(read(["● Ran the suite.", "", "  Tests: 48 passed · 0 failed · 2 skipped", ...claudeBox], "claude"), ["Ran the suite.", "Tests: 48 passed 0 failed 2 skipped"]);
  assert.deepEqual(read(["● Sizes:", "  main.js      142 kB    gzip 41 kB", ...claudeBox], "claude").at(-1), "main.js 142 kB gzip 41 kB");
  assert.deepEqual(read(["● Done:", "  | a.ts | 120 |", "  | b.ts | 80  |", ...claudeBox], "claude").at(-1), "| b.ts | 80 |");
  assert.deepEqual(read(["• Bumped to 1.2.0.", "  └ npm test · 48 passed · 0 failed", ...codexBox], "codex").at(-1), "npm test 48 passed 0 failed");
});

test("Claude's and Codex's status rows go", () => {
  assert.deepEqual(read(["• Updated the parser. All 48 tests pass.", "", "  Worked for 2m 10s • 09:41", ...codexBox], "codex"), ["Updated the parser. All 48 tests pass."]);
  assert.deepEqual(read(["● Done. The report is in docs/migration.md.", "", "✻ Crunched for 2m 14s", ...claudeBox], "claude"), ["Done. The report is in docs/migration.md."]);
  assert.deepEqual(read(["● Started the reviews.", "✻ Waiting for 2 background agents to finish", ...claudeBox], "claude", "working"), ["Started the reviews."]);
  assert.deepEqual(read(["● Running the test suite now.", "", "✻ Baking… (esc to interrupt)", "  ⎿  Tip: Use /memory to manage memory", ...claudeBox], "claude", "working"), ["Running the test suite now."]);
  assert.deepEqual(read(["• Ran npm test", "  └ 48 passed", "", "• Working (12s)", "", "• Queued follow-up inputs", "  ↳ also update the docs", ...codexBox], "codex", "working"), ["Ran npm test", "48 passed"]);
  assert.deepEqual(read(["● Committed as 1b9ed05.", "", "● How is Claude doing this session? (optional)", "  1: Bad    2: Fine   3: Good   0: Dismiss", ...claudeBox], "claude"), ["Committed as 1b9ed05."]);
});

test("an earlier turn's status row never hides the newer text", () => {
  assert.deepEqual(read(["✻ Crunched for 1m 8s", "", "❯ and the docs?", "", "● Docs updated too.", ...claudeBox], "claude"), ["and the docs?", "Docs updated too."]);
});

test("a long typed prompt under a tall statusline still finds the input line", () => {
  const status = ["  ⚠ some-mod: effort auto", "  Model: Opus 5.5 | Context: [████░░░░] 51%", "  Weekly: 59.0% | Reset: 4hr 34m", "  Thinking: xhigh | ⎇ main", "  ⏵⏵ bypass permissions on (shift+tab to cycle)"];
  const rows = ["  earlier line", "● Done. The report is in docs/migration.md.", "", RULE, "❯ add the index,", "  step 2", "  step 3", "  step 4", "  step 5", "  step 6", RULE, ...status];
  assert.deepEqual(read(rows, "claude").at(-1), "Done. The report is in docs/migration.md.");
});

test("questions keep every choice and the command, and lose what is under them", () => {
  const edit = [RULE, " Edit file src/app.ts", " Do you want to make this edit to app.ts?", " ❯ 1. Yes", "   2. Yes, allow all edits during this session (shift+tab)", "   3. No, and tell Claude what to do differently (esc)", "", " Esc to cancel"];
  assert.deepEqual(read(edit, "claude", "blocked"), ["Edit file src/app.ts", "Do you want to make this edit to app.ts?", "1. Yes", "2. Yes, allow all edits during this session (shift+tab)", "3. No, and tell Claude what to do differently (esc)"]);
  const bash = [RULE, " Bash command", "", "   rm -rf build && npm run migrate", "   Rebuild and migrate", "", " Do you want to proceed?", " ❯ 1. Yes", "   2. Yes, and don't ask again", "   3. No, and tell Claude what to do differently (esc)", "", " Esc to cancel · Tab to amend"];
  assert.ok(read(bash, "claude", "blocked").includes("rm -rf build && npm run migrate"), "6 lines reach the command");
  const gemini = ["╭──────────────────────────────╮", "│ Allow execution of: 'npm'?  │", "│ ● 1. Yes, allow once        │", "│   2. Yes, allow always ...  │", "│   3. No, suggest changes (esc)│", "╰──────────────────────────────╯", "", "⠏ Waiting for user confirmation...", "", "~/dev/api (main*)   no sandbox (see /docs)   gemini-2.5-pro"];
  assert.equal(read(gemini, "gemini", "blocked").at(-1), "3. No, suggest changes (esc)");
  const trust = ["> You are in /home/dev/api", "", "  Do you trust the contents of this directory?", "", "› 1. Yes, continue", "  2. No, quit", "", "  Press enter to continue"];
  assert.deepEqual(read(trust, "codex", "blocked").slice(-3), ["Do you trust the contents of this directory?", "1. Yes, continue", "2. No, quit"]);
  const mcp = [RULE, ' MCP server "notes" requests your input', " Title: ____", " ❯ Accept    Decline", "", " Enter to confirm · Esc to cancel"];
  assert.equal(read(mcp, "claude", "blocked").at(-1), "Accept Decline");
});

test("a question on screen while the feed still says working is not cut away", () => {
  const rows = ["❯ publish the package", "● I'll publish it to npm now.", "", RULE, " Bash command", "   npm publish --access public", "", " Do you want to proceed?", " ❯ 1. Yes", "   2. No, and tell Claude what to do differently (esc)", "", " Esc to cancel · Tab to amend"];
  assert.equal(read(rows, "claude", "working").at(-1), "2. No, and tell Claude what to do differently (esc)");
});

test("a blocked Codex without choices keeps its words and loses the composer", () => {
  const rows = ["• Bumped to 1.2.0; all 48 tests pass.", "  Do you want to publish it too? Answer yes or no.", ...codexBox];
  assert.deepEqual(read(rows, "codex", "blocked"), ["Bumped to 1.2.0; all 48 tests pass.", "Do you want to publish it too? Answer yes or no."]);
});

test("prose that mentions a key, a checklist, a typed '>' and the welcome banner", () => {
  assert.deepEqual(read(["● Fixed. In the dialog, press Enter to confirm the change.", ...claudeBox], "claude"), ["Fixed. In the dialog, press Enter to confirm the change."]);
  assert.deepEqual(read(["● Release checks:", "  ────────────────────────────────", "  ✔ lint", "  ✔ tests", ...claudeBox], "claude"), ["Release checks:", "lint", "tests"]);
  assert.deepEqual(read(["● Here is the draft.", "", RULE, "❯ rewrite this:", "  > the old intro paragraph", RULE, "  ? for shortcuts"], "claude"), ["Here is the draft."]);
  const banner = ["╭─── Claude Code v2.1.228 ─────────────╮", "│    Welcome back Sam!   │ Tips        │", "│   ~/dev/projects/api   │             │", "╰──────────────────────────────────────╯", ...claudeBox];
  assert.deepEqual(read(banner, "claude", "idle"), []);
  assert.equal(read(["● The total is 9,000.  Jump to bottom (ctrl+End) ↓", ...claudeBox], "claude").at(-1), "The total is 9,000.");
  assert.equal(read(["● Planning the next  Jump to bottom (ctrl+End) ↓ -future work", ...claudeBox], "claude").at(-1), "Planning the next -future work", "laid over the middle of a row");
});

test("pi, opencode and cursor editors are frame", () => {
  const pi = [" The parser now handles CRLF; 48 tests pass.", "", RULE, "", RULE, "~/dev/api (main)", "↑1.2k ↓3.4k $0.042 12.3%/200k (auto)          claude-sonnet-4-5"];
  assert.deepEqual(read(pi, "pi"), ["The parser now handles CRLF; 48 tests pass."]);
  const opencode = [" Added the endpoint and a test.", "", "  ┃  Ask anything...", "  ┃  Build  Claude Sonnet 4.5 Anthropic", "  ╹▀▀▀▀▀▀▀▀▀▀", "  ~/dev/api:main          tab switch agent  ctrl+p commands"];
  assert.deepEqual(read(opencode, "opencode"), ["Added the endpoint and a test."]);
  const cursor = [" Renamed the helper in 3 files.", "", " ┌──────────────────────────────┐", " │ → Add a follow-up            │", " └──────────────────────────────┘", "  Claude 4.5 Sonnet · 12.3%", "  / commands · @ files · ! shell"];
  assert.deepEqual(read(cursor, "cursor"), ["Renamed the helper in 3 files."]);
});
