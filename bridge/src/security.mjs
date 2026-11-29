// The bridge can read agent screens and, with actions on, focus agents in herdr, so it ships locked down:
// a random token per install, LAN clients only, read-only unless switched on.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { BlockList, isIP } from "node:net";

/** 32 random bytes, as 64 hex characters: the bar's settings field takes up to 64. */
export function newToken() {
  return randomBytes(32).toString("hex");
}

/** Constant-time comparison; both sides are hashed first so their lengths never leak through timing. */
export function tokenMatches(expected, presented) {
  if (typeof expected !== "string" || expected === "" || typeof presented !== "string") return false;
  const a = createHash("sha256").update(expected).digest();
  const b = createHash("sha256").update(presented).digest();
  return timingSafeEqual(a, b);
}

/** `Authorization: Bearer <token>` → the token, or null. */
export function bearer(header) {
  if (typeof header !== "string") return null;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header);
  return m ? m[1] : null;
}

/** Loopback, private and link-local ranges: the only places a BUSY Bar on your desk or your USB cable can be. */
const LAN = new BlockList();
LAN.addSubnet("127.0.0.0", 8, "ipv4");
LAN.addSubnet("10.0.0.0", 8, "ipv4");
LAN.addSubnet("172.16.0.0", 12, "ipv4");
LAN.addSubnet("192.168.0.0", 16, "ipv4");
LAN.addSubnet("169.254.0.0", 16, "ipv4");
LAN.addAddress("::1", "ipv6");
LAN.addSubnet("fc00::", 7, "ipv6");
LAN.addSubnet("fe80::", 10, "ipv6");

/** Strips the IPv4-mapped prefix a dual-stack socket reports (`::ffff:192.168.1.5`). */
export function plainAddress(address) {
  if (typeof address !== "string") return "";
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  const bare = mapped ? mapped[1] : address;
  return bare.replace(/%.*$/, ""); // zone id of a link-local address
}

export function isLanAddress(address) {
  const ip = plainAddress(address);
  const family = isIP(ip);
  if (family === 4) return LAN.check(ip, "ipv4");
  if (family === 6) return LAN.check(ip, "ipv6");
  return false;
}

/**
 * Whether a client may talk to the bridge: always a LAN address, and on the allow-list when one is set
 * (`HERDR_BAR_ALLOW=192.168.1.40,10.0.4.20`).
 */
export function clientAllowed(address, allowList = []) {
  if (!isLanAddress(address)) return false;
  if (allowList.length === 0) return true;
  return allowList.includes(plainAddress(address));
}
