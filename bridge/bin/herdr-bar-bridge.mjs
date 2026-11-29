#!/usr/bin/env node
// herdr-bar-bridge: serves herdr's agent state to a BUSY Bar on your network.
//
//   herdr-bar-bridge serve            run in the foreground (Ctrl+C stops it)
//   herdr-bar-bridge start            run in the background, once; the herdr plugin's startup hook calls this
//   herdr-bar-bridge stop             stop the background bridge
//   herdr-bar-bridge restart          stop, then start again
//   herdr-bar-bridge status           is it running, and on which port
//   herdr-bar-bridge pair             what to paste into the bar's settings
//   herdr-bar-bridge pair --rotate    make a new token (the old one stops working)

import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Feed } from "../src/feed.mjs";
import { cliClient, herdrBin } from "../src/herdr.mjs";
import { createBridgeServer } from "../src/server.mjs";
import { ensureDir, lanAddresses, loadToken, paths, settings, wslInfo } from "../src/config.mjs";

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

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

function running() {
  const info = readPid();
  return info && alive(info.pid) ? info : null;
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
    writeFileSync(paths().pid, JSON.stringify({ pid: process.pid, port: cfg.port, version: VERSION, started: Date.now() }));
    log(`herdr-bar bridge ${VERSION} on ${cfg.bind}:${cfg.port}, herdr ${herdrVersion ?? "not answering yet"}, actions ${cfg.actions ? "on" : "off"}`);
  });
}

async function start() {
  const current = running();
  if (current && current.version === VERSION) {
    console.log(`herdr-bar bridge already running (pid ${current.pid}, port ${current.port})`);
    return;
  }
  if (current) {
    console.log(`replacing bridge ${current.version} (pid ${current.pid}) with ${VERSION}`);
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
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "serve", "--exit-with-herdr"], {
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
      console.log(`herdr-bar bridge started (pid ${info.pid}, port ${info.port}); log: ${p.log}`);
      return;
    }
    if (child.exitCode !== null) break;
  }
  console.error(`herdr-bar bridge did not come up; see ${p.log}`);
  process.exitCode = 1;
}

async function stop({ quiet = false } = {}) {
  const info = running();
  if (!info) {
    rmSync(paths().pid, { force: true });
    if (!quiet) console.log("herdr-bar bridge is not running");
    return;
  }
  process.kill(info.pid, "SIGTERM");
  for (let i = 0; i < 30 && alive(info.pid); i++) await new Promise((r) => setTimeout(r, 100));
  rmSync(paths().pid, { force: true });
  if (!quiet) console.log(`herdr-bar bridge stopped (pid ${info.pid})`);
}

function status() {
  const info = running();
  if (!info) {
    console.log("herdr-bar bridge: not running");
    process.exitCode = 3;
    return;
  }
  console.log(`herdr-bar bridge ${info.version}: running, pid ${info.pid}, port ${info.port}, since ${new Date(info.started).toLocaleString()}`);
}

async function pair() {
  const token = loadToken(process.env, { rotate: flags.has("--rotate") });
  const port = running()?.port ?? settings().port;
  const hosts = lanAddresses().map((a) => `${a.address}:${port}`);
  const wsl = wslInfo();
  console.log("Herdr Bar pairing\n");
  console.log("On the bar's web page, open Apps > Herdr Bar and paste:\n");
  if (wsl.wsl && wsl.mode !== "mirrored") {
    // NAT (WSL's default): the addresses above are inside the WSL VM. Windows reaches them on its loopback.
    console.log(`  Computer  127.0.0.1:${port}        (BUSY Bar Emulator on this Windows PC)`);
    console.log(`  Token     ${token}\n`);
    console.log(`The bridge runs in WSL${wsl.mode ? ` (${wsl.mode} networking)` : ""}. The emulator reaches it after:`);
    console.log(`  busy-emulator allow-local ${port}\n`);
    console.log("A real BUSY Bar cannot reach WSL's NAT network. Switch WSL to mirrored networking, or forward the");
    console.log("port from Windows; see \"Herdr in WSL\" in github.com/ecko95/herdr-bar.\n");
  } else {
    console.log(`  Computer  ${hosts.length > 0 ? hosts.join(",") : `<this computer's LAN address>:${port}`}`);
    console.log(`  Token     ${token}\n`);
    if (wsl.wsl) console.log(`The bridge runs in WSL with mirrored networking. For the emulator on this PC, use 127.0.0.1:${port} after: busy-emulator allow-local ${port}\n`);
  }
  if (flags.has("--rotate")) console.log("A new token was made. Restart the bridge so it takes effect: herdr-bar-bridge stop && herdr-bar-bridge start\n");
  if (!running()) console.log("The bridge is not running yet: herdr-bar-bridge start\n");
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
