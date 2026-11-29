// Where the bridge keeps its token, pidfile and log, and how it is configured.
//
// The state directory is the bridge's own, not herdr's per-plugin one, so the plugin, the npx fallback and a
// `pair` run from any terminal all find the same token.

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, networkInterfaces, platform } from "node:os";
import { join } from "node:path";
import { isLanAddress } from "./security.mjs";
import { newToken } from "./security.mjs";

export const DEFAULT_PORT = 8791;

export function stateDir(env = process.env) {
  if (env.HERDR_BAR_STATE_DIR) return env.HERDR_BAR_STATE_DIR;
  if (platform() === "win32") return join(env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "herdr-bar");
  return join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "herdr-bar");
}

export function paths(env = process.env) {
  const dir = stateDir(env);
  return { dir, token: join(dir, "token"), pid: join(dir, "bridge.pid"), log: join(dir, "bridge.log") };
}

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
}

/** The install's token: made on first run, kept in the state dir with owner-only permissions. */
export function loadToken(env = process.env, { rotate = false } = {}) {
  const p = paths(env);
  ensureDir(p.dir);
  if (!rotate && existsSync(p.token)) {
    const token = readFileSync(p.token, "utf8").trim();
    if (/^[0-9a-f]{64}$/.test(token)) return token;
  }
  const token = newToken();
  writeFileSync(p.token, `${token}\n`, { mode: 0o600 });
  try {
    chmodSync(p.token, 0o600);
  } catch {
    // Windows: the file lives in the user's own profile.
  }
  return token;
}

const truthy = (v) => /^(1|true|yes|on)$/i.test(String(v ?? "").trim());

export function settings(env = process.env) {
  const port = Number.parseInt(env.HERDR_BAR_PORT ?? "", 10);
  return {
    port: Number.isInteger(port) && port > 0 && port < 65536 ? port : DEFAULT_PORT,
    bind: env.HERDR_BAR_BIND || "0.0.0.0",
    actions: truthy(env.HERDR_BAR_ACTIONS),
    allow: String(env.HERDR_BAR_ALLOW ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  };
}

/**
 * This computer's addresses the bar can reach: private IPv4 only, Wi-Fi or Ethernet first, the USB link
 * (10.0.4.x, the bar's own USB network) last.
 */
export function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family !== "IPv4" && a.family !== 4) continue;
      if (a.internal || !isLanAddress(a.address)) continue;
      out.push({ name, address: a.address, usb: a.address.startsWith("10.0.4.") });
    }
  }
  return out.sort((a, b) => Number(a.usb) - Number(b.usb));
}
