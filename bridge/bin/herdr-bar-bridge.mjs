#!/usr/bin/env node
// herdr-bar-bridge: serves herdr's agent state to a BUSY Bar on your network.
//
//   herdr-bar-bridge serve            run in the foreground (Ctrl+C stops it)
//   herdr-bar-bridge start            run in the background, once; the herdr plugin's startup hook calls this
//   herdr-bar-bridge stop             stop the background bridge
//   herdr-bar-bridge restart          stop, then start again
//   herdr-bar-bridge status           is it running, and on which port
//   herdr-bar-bridge pair             what to paste into the bar's settings; starts the bridge if it is not running
//   herdr-bar-bridge pair --rotate    make a new token (the old one stops working)

import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { platform } from "node:os";
import { json } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { Feed } from "../src/feed.mjs";
import { cliClient, herdrBin } from "../src/herdr.mjs";
import { createBridgeServer } from "../src/server.mjs";
import { emulatorCli, ensureDir, lanAddresses, loadToken, paths, settings, wslNeedsForwarding, wslInfo } from "../src/config.mjs";

const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
/** With --exit-with-herdr, the bridge leaves once Local herdr has been unreachable this long. */
const HERDR_GONE_MS = 60_000;

const [command = "help", ...rest] = process.argv.slice(2);
const flags = new Set(rest);

const log = (msg) => console.log(`${new Date().toISOString()} ${msg}`);

function readPid() {
  try {
    const info = JSON.parse(readFileSync(paths().pid, "utf8"));
    return typeof info.pid === "number" ? info : null;
  } catch {
    return null;
  }
}

/** A process we may signal. One we may not (EPERM) belongs to another user, so it is never our bridge. */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The token file as it is; unlike loadToken, never makes one. */
function savedToken() {
  try {
    return readFileSync(paths().token, "utf8").trim();
  } catch {
    return "";
  }
}

/**
 * Asks the bridge on the pidfile's port for its PID. A pidfile can outlive its bridge (a crash, a reboot,
 * `wsl --shutdown`) and its PID can be reused, so only a matching PID makes it ours. The bridge sends its PID on
 * refusals too, so this works with an allow-list or a token file that changed; `tokenOk` says which.
 */
async function probe(info) {
  const host = info.bind && info.bind !== "0.0.0.0" && info.bind !== "::" ? info.bind : "127.0.0.1";
  try {
    // Pass the bind address directly because a URL cannot contain an IPv6 scope ID.
    return await new Promise((resolve, reject) => {
      get({
        host,
        port: info.port,
        path: "/v1/health",
        headers: { Authorization: `Bearer ${savedToken()}` },
        signal: AbortSignal.timeout(2000),
      }, async (res) => {
        const body = await json(res).catch(() => null);
        resolve({ ours: body?.pid === info.pid, tokenOk: res.statusCode === 200 });
      }).on("error", reject);
    });
  } catch {
    return { ours: false, tokenOk: false };
  }
}

/** The pidfile's bridge, with `tokenOk`, if that process really is the bridge; else null. */
async function running() {
  const info = readPid();
  if (!info || !alive(info.pid)) return null;
  const { ours, tokenOk } = await probe(info);
  return ours ? { ...info, tokenOk } : null;
}

async function serve() {
  const cfg = settings();
  const token = loadToken();
  const client = cliClient();
  const feed = new Feed({ client, log });
  let herdrVersion = null;
  const refreshVersion = () =>
    client
      .version()
      .then((v) => (herdrVersion = v))
      .catch(() => {});
  await refreshVersion();
  const versionTimer = setInterval(refreshVersion, 5 * 60_000);

  const server = createBridgeServer({ feed, client, token, allowList: cfg.allow, actionsEnabled: cfg.actions, herdrVersion: () => herdrVersion, version: VERSION, log });
  feed.start();

  let gone = null;
  const shutdown = (why) => {
    log(`stopping: ${why}`);
    clearInterval(versionTimer);
    if (gone) clearInterval(gone);
    feed.stop();
    server.close();
    const info = readPid();
    if (info?.pid === process.pid) rmSync(paths().pid, { force: true });
    setTimeout(() => process.exit(0), 200).unref();
  };
  process.on("SIGINT", () => shutdown("interrupted"));
  process.on("SIGTERM", () => shutdown("terminated"));

  // Started by herdr's startup hook: herdr does not supervise it, so it leaves with herdr on its own.
  if (flags.has("--exit-with-herdr")) {
    gone = setInterval(() => {
      if (Date.now() - feed.lastLocalOk > HERDR_GONE_MS) shutdown("herdr server is gone");
    }, 5000);
  }

  server.on("error", (err) => {
    log(`cannot listen on ${cfg.bind}:${cfg.port}: ${err.message}`);
    process.exit(1);
  });
  server.listen(cfg.port, cfg.bind, () => {
    ensureDir(paths().dir);
    writeFileSync(paths().pid, JSON.stringify({ pid: process.pid, port: cfg.port, bind: cfg.bind, version: VERSION, started: Date.now() }));
    log(`herdr-bar bridge ${VERSION} on ${cfg.bind}:${cfg.port}, herdr ${herdrVersion ?? "not answering yet"}, actions ${cfg.actions ? "on" : "off"}`);
  });
}

/** Starts the background bridge unless one of this version runs; true once it is up. */
async function start({ quiet = false } = {}) {
  const say = quiet ? () => {} : (msg) => console.log(msg);
  const current = await running();
  if (current && current.version === VERSION) {
    say(`herdr-bar bridge already running (pid ${current.pid}, port ${current.port})`);
    return true;
  }
  if (current) {
    say(`replacing bridge ${current.version} (pid ${current.pid}) with ${VERSION}`);
    await stop({ quiet: true });
  }
  const p = paths();
  ensureDir(p.dir);
  // Keep one old log around; a fresh one per start.
  try {
    if (existsSync(p.log) && statSync(p.log).size > 1_000_000) renameSync(p.log, `${p.log}.1`);
  } catch {
    // Not worth failing a start over.
  }
  const out = openSync(p.log, "a");
  // Started by the plugin (herdr sets HERDR_PLUGIN_ID), the bridge leaves with herdr and the startup hook brings it
  // back. Started from npx, nothing would bring it back, so it stays until stopped.
  const serveArgs = process.env.HERDR_PLUGIN_ID ? ["serve", "--exit-with-herdr"] : ["serve"];
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...serveArgs], {
    detached: true,
    stdio: ["ignore", out, out],
    windowsHide: true,
    env: process.env,
  });
  child.unref();
  closeSync(out);
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 100));
    const info = readPid();
    if (info?.pid === child.pid) {
      say(`herdr-bar bridge started (pid ${info.pid}, port ${info.port}); log: ${p.log}`);
      return true;
    }
    if (child.exitCode !== null) break;
  }
  // Another start (the startup hook, a second pair) may have won the port in the meantime.
  if (await running()) return true;
  if (!quiet) console.error(`herdr-bar bridge did not come up; see ${p.log}`);
  process.exitCode = 1;
  return false;
}

async function stop({ quiet = false } = {}) {
  const info = await running();
  if (!info) {
    rmSync(paths().pid, { force: true });
    if (!quiet) console.log("herdr-bar bridge is not running");
    return;
  }
  try {
    process.kill(info.pid, "SIGTERM");
  } catch (err) {
    if (err.code !== "ESRCH") throw err; // gone already
  }
  for (let i = 0; i < 30 && alive(info.pid); i++) await new Promise((r) => setTimeout(r, 100));
  rmSync(paths().pid, { force: true });
  if (!quiet) console.log(`herdr-bar bridge stopped (pid ${info.pid})`);
}

async function status() {
  const info = await running();
  if (!info) {
    console.log("herdr-bar bridge: not running");
    process.exitCode = 3;
    return;
  }
  console.log(`herdr-bar bridge ${info.version}: running, pid ${info.pid}, port ${info.port}, since ${new Date(info.started).toLocaleString()}`);
}

const README = "github.com/ecko95/herdr-bar";

/** One line on what may stand between a real bar and the bridge, for each kind of computer. */
function firewallHint(os, wsl) {
  if (wsl.wsl && wsl.mode !== "wsl1") return `Check the Hyper-V firewall for real bars: ${README}#herdr-in-wsl`;
  if (os === "win32" || wsl.mode === "wsl1") return "If the bar cannot connect, check Windows Firewall: see Windows in the README.";
  if (os === "darwin") return "If macOS asks whether node may accept incoming connections, choose Allow.";
  return "If a firewall runs (ufw, firewalld), let your LAN reach this TCP port.";
}

/**
 * What to paste into the bar's settings. Pairing is the one step everyone runs, so it also starts the bridge: the
 * plugin's startup hook only runs when the herdr server starts, not when the plugin is installed. Lines stay under
 * 87 characters, the width of the plugin's pairing popup.
 */
async function pair() {
  const rotate = flags.has("--rotate");
  // A running bridge keeps the token it read at start, so it is stopped before a new token is made, then started again.
  if (rotate) await stop({ quiet: true });
  const token = loadToken(process.env, { rotate });
  let current = await running();
  // A bridge that rejects the saved token (the file changed after it started) would never let the bar in.
  if (current && !current.tokenOk) {
    await stop({ quiet: true });
    current = null;
  }
  const up = current !== null || (await start({ quiet: true }));
  current = await running();
  const port = current?.port ?? settings().port;
  const bind = current?.bind ?? settings().bind;
  const os = platform();
  const wsl = wslInfo();
  // NAT (WSL's default): the bridge's addresses are inside the WSL VM. Windows reaches it on its loopback.
  const nat = wslNeedsForwarding(wsl);
  const hosts = bind !== "0.0.0.0" && bind !== "::" ? [`${bind}:${port}`] : lanAddresses().map((a) => `${a.address}:${port}`);
  const cli = emulatorCli(os, { forWindows: wsl.wsl });

  console.log("Herdr Bar pairing\n");
  console.log("On the bar's web page, open Apps > Herdr Bar and paste:\n");
  console.log(`  Computer  ${nat ? `127.0.0.1:${port}` : hosts.length > 0 ? hosts.join(",") : `<this computer's LAN address>:${port}`}`);
  console.log(`  Token     ${token}\n`);
  if (nat) {
    console.log(`That address is for the BUSY Bar Emulator on this PC: herdr runs in WSL${wsl.mode ? ` (${wsl.mode})` : ""}.`);
    console.log(`A real BUSY Bar needs more setup under WSL: ${README}#herdr-in-wsl\n`);
  } else {
    if (cli && wsl.mode !== "bridged") console.log(`For the BUSY Bar Emulator on this computer, use 127.0.0.1:${port} instead.`);
    console.log(`${firewallHint(os, wsl)}\n`);
  }
  if (cli) {
    console.log(`The emulator lets the bar app reach this computer after this${wsl.wsl || os === "win32" ? ", in PowerShell" : ""}:`);
    console.log(`  ${cli} allow-local ${port}`);
    console.log("Run it again each time the emulator starts.\n");
  }
  if (rotate) console.log("A new token was made; the old one no longer works.\n");
  if (!up) console.log(`The bridge did not start. Its log:\n  ${paths().log}\n`);
  if (flags.has("--wait")) {
    console.log("Press Enter to close.");
    process.stdin.resume();
    await new Promise((resolve) => process.stdin.once("data", resolve));
    process.exit(0);
  }
}

/** The plugin's "show pairing details" action: opens the pairing popup inside herdr. */
function openPair() {
  const result = spawnSync(herdrBin(), ["plugin", "pane", "open", "--plugin", process.env.HERDR_PLUGIN_ID || "ecko95.herdr-bar", "--entrypoint", "pair"], {
    stdio: "inherit",
    windowsHide: true,
  });
  process.exitCode = result.status ?? 1;
}

async function restart() {
  await stop({ quiet: true });
  await start();
}

function help() {
  const lines = readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1);
  const header = lines.slice(0, lines.findIndex((l) => !l.startsWith("//")));
  console.log(header.map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
}

const commands = { serve, start, stop: () => stop(), restart, status, pair, "open-pair": openPair, help, "--help": help, "-h": help, "--version": () => console.log(VERSION) };
const run = commands[command];
if (!run) {
  console.error(`unknown command: ${command}\n`);
  help();
  process.exit(2);
}
await run();
