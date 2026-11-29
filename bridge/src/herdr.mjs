// Runs the herdr CLI. The bridge never opens herdr's socket itself: `HERDR_BIN_PATH` (set by herdr in its panes and
// plugin commands) or `herdr` on PATH handles Unix sockets, Windows named pipes and `--machine` forwarding over SSH.

import { execFile } from "node:child_process";

/** `HERDR_BAR_HERDR` wins: herdr sets `HERDR_BIN_PATH` in every pane, so the other order would ignore an override. */
export function herdrBin(env = process.env) {
  return env.HERDR_BAR_HERDR || env.HERDR_BIN_PATH || "herdr";
}

/**
 * Runs `herdr [--machine <id>] <args…>` and resolves with stdout. herdr prints API errors as JSON on stderr and
 * exits 1; those come back as `{ stdout, stderr, code }` in the rejection so callers can parse them.
 */
export function runHerdr(args, { machine = null, timeoutMs = 5000, bin = herdrBin() } = {}) {
  const argv = machine ? ["--machine", machine, ...args] : args;
  return new Promise((resolve, reject) => {
    execFile(bin, argv, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, windowsHide: true, encoding: "utf8" }, (err, stdout, stderr) => {
      if (err) {
        const failure = new Error(`herdr ${argv.join(" ")}: ${err.killed ? `timed out after ${timeoutMs} ms` : String(stderr || err.message).trim().slice(0, 300)}`);
        failure.stdout = stdout;
        failure.stderr = stderr;
        failure.code = err.code;
        failure.timedOut = Boolean(err.killed);
        reject(failure);
        return;
      }
      resolve(stdout);
    });
  });
}

/** herdr's answer as JSON. An error answer on stderr is returned as parsed JSON too, so `unwrap` reports its code. */
export async function herdrJson(args, options) {
  try {
    return JSON.parse(await runHerdr(args, options));
  } catch (err) {
    const stderr = typeof err.stderr === "string" ? err.stderr.trim() : "";
    if (stderr.startsWith("{")) {
      try {
        return JSON.parse(stderr);
      } catch {
        // Not JSON after all: report the original failure.
      }
    }
    throw err;
  }
}

/** A real herdr client, as the bridge uses it. Tests pass a fake with the same methods. */
export function cliClient(env = process.env) {
  const bin = herdrBin(env);
  return {
    agentList: (machine, timeoutMs) => herdrJson(["agent", "list"], { machine, timeoutMs, bin }),
    workspaceList: (machine, timeoutMs) => herdrJson(["workspace", "list"], { machine, timeoutMs, bin }),
    machineList: () => herdrJson(["machine", "list", "--json"], { bin, timeoutMs: 5000 }),
    agentRead: (machine, pane, lines) =>
      runHerdr(["agent", "read", pane, "--source", "recent", "--lines", String(lines)], { machine, bin, timeoutMs: 8000 }),
    agentFocus: (machine, pane) => herdrJson(["agent", "focus", pane], { machine, bin, timeoutMs: 8000 }),
    version: async () => (await runHerdr(["--version"], { bin, timeoutMs: 5000 })).trim().replace(/^herdr\s+/i, ""),
  };
}
