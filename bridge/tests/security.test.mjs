import assert from "node:assert/strict";
import { test } from "node:test";
import { bearer, clientAllowed, isLanAddress, newToken, plainAddress, tokenMatches } from "../src/security.mjs";

test("tokens are 64 hex characters and differ per call", () => {
  const a = newToken();
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.notEqual(a, newToken());
});

test("token comparison", () => {
  const t = newToken();
  assert.equal(tokenMatches(t, t), true);
  assert.equal(tokenMatches(t, `${t}x`), false);
  assert.equal(tokenMatches(t, ""), false);
  assert.equal(tokenMatches(t, null), false);
  assert.equal(tokenMatches("", ""), false, "an empty expected token never matches");
});

test("bearer header parsing", () => {
  assert.equal(bearer("Bearer abc"), "abc");
  assert.equal(bearer("bearer  abc "), "abc");
  assert.equal(bearer("Basic abc"), null);
  assert.equal(bearer(undefined), null);
});

test("LAN addresses", () => {
  for (const ok of ["127.0.0.1", "10.0.4.20", "172.16.3.4", "172.31.255.1", "192.168.1.40", "169.254.10.1", "::1", "fd12::1", "fe80::1%en0", "::ffff:192.168.1.5"]) {
    assert.equal(isLanAddress(ok), true, ok);
  }
  for (const bad of ["8.8.8.8", "172.32.0.1", "100.64.0.1", "2001:db8::1", "::ffff:8.8.8.8", "", undefined]) {
    assert.equal(isLanAddress(bad), false, String(bad));
  }
  assert.equal(plainAddress("::ffff:10.0.4.20"), "10.0.4.20");
});

test("allow-list narrows LAN clients", () => {
  assert.equal(clientAllowed("192.168.1.40"), true);
  assert.equal(clientAllowed("192.168.1.40", ["10.0.4.20"]), false);
  assert.equal(clientAllowed("::ffff:10.0.4.20", ["10.0.4.20"]), true);
  assert.equal(clientAllowed("8.8.8.8", ["8.8.8.8"]), false, "the allow-list cannot open the bridge to the internet");
});
