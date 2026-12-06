// Where the bridge keeps its token, pidfile and log, and how it is configured.
//
// The state directory is the bridge's own, not herdr's per-plugin one, so the plugin, the npx fallback and a
// `pair` run from any terminal all find the same token.

import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, networkInterfaces, platform } from "node:os";
import { join } from "node:path";
import { isLanAddress, newToken } from "./security.mjs";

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
  const exists = existsSync(p.token);
  if (!rotate && exists) {
    const token = readFileSync(p.token, "utf8").trim();
    if (/^[0-9a-f]{64}$/.test(token)) return token;
  }
  const token = newToken();
  try {
    // A first token is created exclusively: of two runs at once (the startup hook and a pair), one makes it and the
    // other reads it back, so both hand out the same token.
    writeFileSync(p.token, `${token}\n`, { mode: 0o600, flag: exists || rotate ? "w" : "wx" });
  } catch (err) {
    if (err.code === "EEXIST") return loadToken(env);
    throw err;
  }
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
 * Whether the bridge runs inside WSL, and in which networking mode. In WSL's default NAT mode the bridge's own
 * addresses are internal to the WSL VM: Windows reaches it through localhost forwarding (127.0.0.1), but a BUSY Bar
 * on the network cannot reach it at all. Mirrored mode shares Windows' addresses.
 *
 * Pure apart from its defaults, so tests pass `osrelease` and `mode`.
 */
export function wslInfo({ env = process.env, osrelease = readOsRelease(), mode = readWslMode } = {}) {
  const release = osrelease.trim();
  const wsl = Boolean(env.WSL_DISTRO_NAME) || /microsoft/i.test(release);
  if (!wsl) return { wsl: false, mode: null };
  // WSL 1 reports a Windows build with a Microsoft suffix, without the WSL 2 kernel's suffix.
  if (/^\d+\.\d+\.\d+-\d+-Microsoft$/.test(release)) return { wsl: true, mode: "wsl1" };
  const networkMode = String((typeof mode === "function" ? mode() : mode) ?? "").trim().toLowerCase();
  return { wsl: true, mode: ["nat", "mirrored", "bridged"].includes(networkMode) ? networkMode : null };
}

export function wslNeedsForwarding({ wsl, mode }) {
  return wsl && (mode === "nat" || mode === null);
}

function readOsRelease() {
  try {
    return readFileSync("/proc/sys/kernel/osrelease", "utf8");
  } catch {
    return "";
  }
}

/** `wslinfo --networking-mode` (WSL 2.0+) prints `nat`, `mirrored`, …; older WSL has no wslinfo and that is fine. */
function readWslMode() {
  const r = spawnSync("wslinfo", ["--networking-mode"], { encoding: "utf8", timeout: 2000 });
  return r.status === 0 ? r.stdout : null;
}

/**
 * Adapters a bar on your desk cannot reach: Docker and container bridges, VirtualBox and VMware host-only networks,
 * Hyper-V's `vEthernet (WSL)` on Windows, and VPN tunnels. Their private addresses look like a LAN, but are not.
 */
export function isVirtualInterface(name) {
  return /^(docker|br-|veth|virbr|vboxnet|vmnet|lxcbr|lxdbr|cni|flannel|podman|utun|bridge\d|wg|tun|tap|zt|nordlynx)|vEthernet|VirtualBox|VMware|Hyper-V|WSL|Tailscale|WireGuard|OpenVPN|NordVPN|ProtonVPN|ZeroTier/i.test(
    name,
  );
}

/**
 * This computer's addresses the bar can reach: private IPv4 only, Wi-Fi or Ethernet first, the USB link
 * (10.0.4.x, the bar's own USB network) last.
 */
export function lanAddresses(interfaces = networkInterfaces()) {
  const out = [];
  for (const [name, list] of Object.entries(interfaces)) {
    if (isVirtualInterface(name)) continue;
    for (const a of list ?? []) {
      if (a.family !== "IPv4" && a.family !== 4) continue;
      if (a.internal || !isLanAddress(a.address)) continue;
      out.push({ name, address: a.address, usb: a.address.startsWith("10.0.4.") });
    }
  }
  return out.sort((a, b) => Number(a.usb) - Number(b.usb));
}

/**
 * Where the BUSY Bar Emulator puts its command line, written as a user pastes it. The emulator runs on macOS and
 * Windows only; under WSL it runs on the Windows side, so `forWindows` picks the Windows path.
 */
export function emulatorCli(os = platform(), { forWindows = false } = {}) {
  if (forWindows || os === "win32") return '& "$env:LOCALAPPDATA\\busy-emulator\\bin\\busy-emulator.exe"';
  if (os === "darwin") return "~/.busy-emulator/bin/busy-emulator";
  return null;
}
