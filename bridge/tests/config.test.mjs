import assert from "node:assert/strict";
import { test } from "node:test";
import { wslInfo } from "../src/config.mjs";

test("WSL is detected from the distro variable or the kernel release", () => {
  assert.deepEqual(wslInfo({ env: { WSL_DISTRO_NAME: "Ubuntu" }, osrelease: "", mode: "nat\n" }), { wsl: true, mode: "nat" });
  assert.deepEqual(wslInfo({ env: {}, osrelease: "5.15.167.4-microsoft-standard-WSL2", mode: "mirrored" }), { wsl: true, mode: "mirrored" });
  assert.deepEqual(wslInfo({ env: {}, osrelease: "6.8.0-45-generic", mode: "nat" }), { wsl: false, mode: null });
});

test("an old WSL without wslinfo reports an unknown mode", () => {
  assert.deepEqual(wslInfo({ env: { WSL_DISTRO_NAME: "Ubuntu" }, osrelease: "", mode: null }), { wsl: true, mode: null });
  assert.deepEqual(wslInfo({ env: { WSL_DISTRO_NAME: "Ubuntu" }, osrelease: "", mode: () => "virtioproxy" }), { wsl: true, mode: null });
});
