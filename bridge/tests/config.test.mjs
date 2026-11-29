import assert from "node:assert/strict";
import { test } from "node:test";
import { emulatorCli, isVirtualInterface, lanAddresses, wslInfo } from "../src/config.mjs";

test("WSL is detected from the distro variable or the kernel release", () => {
  assert.deepEqual(wslInfo({ env: { WSL_DISTRO_NAME: "Ubuntu" }, osrelease: "", mode: "nat\n" }), { wsl: true, mode: "nat" });
  assert.deepEqual(wslInfo({ env: {}, osrelease: "5.15.167.4-microsoft-standard-WSL2", mode: "mirrored" }), { wsl: true, mode: "mirrored" });
  assert.deepEqual(wslInfo({ env: {}, osrelease: "6.8.0-45-generic", mode: "nat" }), { wsl: false, mode: null });
});

test("an old WSL without wslinfo reports an unknown mode", () => {
  assert.deepEqual(wslInfo({ env: { WSL_DISTRO_NAME: "Ubuntu" }, osrelease: "", mode: null }), { wsl: true, mode: null });
  assert.deepEqual(wslInfo({ env: { WSL_DISTRO_NAME: "Ubuntu" }, osrelease: "", mode: () => "virtioproxy" }), { wsl: true, mode: null });
});

test("pair skips virtual adapters no bar can reach", () => {
  const v4 = (address) => [{ family: "IPv4", address, internal: false }];
  const found = lanAddresses({
    "Wi-Fi": v4("192.168.1.20"),
    "vEthernet (WSL (Hyper-V firewall))": v4("172.24.16.1"),
    docker0: v4("172.17.0.1"),
    usb0: v4("10.0.4.2"),
    eth0: v4("8.8.8.8"),
    lo: [{ family: "IPv4", address: "127.0.0.1", internal: true }],
  }).map((a) => a.address);
  assert.deepEqual(found, ["192.168.1.20", "10.0.4.2"], "LAN first, the bar's USB link last");
  assert.equal(isVirtualInterface("enp0s31f6"), false);
  assert.equal(isVirtualInterface("vEthernet (Default Switch)"), true);
});

test("the emulator's command line, per platform", () => {
  assert.equal(emulatorCli("darwin"), "~/.busy-emulator/bin/busy-emulator");
  assert.match(emulatorCli("win32"), /LOCALAPPDATA.*busy-emulator\.exe/);
  assert.match(emulatorCli("linux", { forWindows: true }), /busy-emulator\.exe/, "WSL: the emulator runs on Windows");
  assert.equal(emulatorCli("linux"), null, "no emulator for Linux");
});
