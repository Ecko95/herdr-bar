import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { networkInterfaces, platform, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const CLI = fileURLToPath(new URL("../bin/herdr-bar-bridge.mjs", import.meta.url));

test("status recognises a bridge on a scoped IPv6 address", async (t) => {
  const interfaces = Object.entries(networkInterfaces());
  const link = interfaces.find(([, addresses]) => addresses.some(({ address }) => address.startsWith("fe80:")));
  const loopback = interfaces.find(([, addresses]) => addresses.some(({ address }) => address === "::1"));
  const address = link?.[1].find(({ address }) => address.startsWith("fe80:"));
  const bind = address
    ? `${address.address}%${platform() === "win32" ? address.scopeid : link[0]}`
    : loopback && `::1%${platform() === "win32" ? 0 : loopback[0]}`;
  if (!bind) return t.skip("no IPv6 interface");

  const dir = mkdtempSync(join(tmpdir(), "herdr-bar-ipv6-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const server = createServer((req, res) => {
    assert.equal(req.url, "/v1/health");
    res.writeHead(401);
    res.end(JSON.stringify({ pid: process.pid }));
  });
  t.after(() => server.close());
  // Some runners list a link-local address that cannot be bound; that says nothing about the CLI.
  const bound = await new Promise((resolve) => server.once("error", () => resolve(false)).listen(0, bind, () => resolve(true)));
  if (!bound) return t.skip(`cannot bind ${bind}`);
  const { port } = server.address();
  writeFileSync(join(dir, "bridge.pid"), JSON.stringify({ pid: process.pid, port, bind, version: "1.0.0", started: 0 }));
  const { stdout } = await promisify(execFile)(process.execPath, [CLI, "status"], {
    env: { ...process.env, HERDR_BAR_STATE_DIR: dir, HERDR_BAR_PORT: String(port) },
  });
  assert.match(stdout, new RegExp(`running, pid ${process.pid}, port ${port}`));
});
