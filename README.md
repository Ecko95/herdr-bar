# Herdr Bar

Your whole herd at a glance. Every agent, every machine, one bar.

Herdr Bar puts every coding agent in your [herdr](https://herdr.dev/) session on a [BUSY Bar](https://busy.app):
Claude Code, Codex, pi and any other agent herdr detects, on your computer and on every machine herdr reaches over
SSH. When one is blocked on a question, its counter turns amber; if it is still waiting 20 seconds later, the bar
blinks its light and tells you who needs you. Press Start and herdr brings that agent's pane to the front.

It works alongside herdr's phone app. The bar is the ambient view on your desk: it tells you *that* an agent needs
you. Your phone or laptop is where you answer it.

```
herdr (Local + saved SSH machines)  →  bridge (herdr plugin, your computer)  →  BUSY Bar app (your LAN)
          herdr CLI, every 1.5 s / 5 s             HTTP feed v1, token-protected
```

The bar cannot open herdr's Unix socket (a named pipe on Windows), so a small bridge reads herdr through its CLI
and serves a tiny HTTP feed the bar polls. herdr stays the single source of truth.

| Folder | What it is |
| --- | --- |
| [`bridge/`](bridge/) | The bridge: a herdr plugin and a zero-dependency Node.js server |
| [`app/`](app/) | The BUSY Bar app, built with `busy-cli` |
| [`catalog/`](catalog/) | Draft of the BUSY Apps Catalog entry |

## Install

Herdr Bar works wherever herdr runs: macOS, Linux and Windows, and herdr inside WSL on Windows. On the computer that
runs herdr you need:

- **herdr 0.9.1 or newer**, the terminal app ([install guide](https://herdr.dev/docs/install/)). On macOS, Linux
  and inside WSL: `curl -fsSL https://herdr.dev/install.sh | sh` (or `brew install herdr`). On Windows, in
  PowerShell: `powershell -ExecutionPolicy Bypass -c "irm https://herdr.dev/install.ps1 | iex"`.
- **Node.js 20 or newer** from [nodejs.org](https://nodejs.org/), on the `PATH` the herdr server sees. If you install
  it while herdr runs, the server does not see it yet: run `herdr server stop` (this closes herdr's panes), then
  start herdr again from a new terminal.
- **git**: `herdr plugin install` and the npx commands below fetch from GitHub with it. Git for Windows on Windows,
  the Xcode Command Line Tools on macOS (`xcode-select --install`), your package manager on Linux and in WSL.

Then:

1. Install the plugin:

   ```bash
   herdr plugin install ecko95/herdr-bar/bridge
   ```

2. Start the bridge and show the pairing details, the computer's address and the bridge's token. Run this in a
   herdr pane, or pick **Herdr Bar: show pairing details** from herdr's actions; the details open in a herdr popup:

   ```bash
   herdr plugin action invoke ecko95.herdr-bar.pair
   ```

   Pairing starts the bridge if it is not running. From then on the plugin's startup hook starts it with every herdr
   server start.

3. Install **Herdr Bar** on the bar from the Apps catalog. On the bar's web page, open **Apps → Herdr Bar** and
   paste **Computer** and **Token**.

Without the plugin, `pair` does the same from npx in any terminal: it starts the bridge in the background, where it
keeps running until you stop it or restart the computer, and prints the pairing details. Run `pair` again after a
restart. `serve` runs the bridge in the foreground instead, until you press Ctrl+C.

```bash
npx -y github:ecko95/herdr-bar pair
```

```bash
npx -y github:ecko95/herdr-bar serve
```

### On each kind of computer

`pair` prints the right address for the computer it runs on. A real BUSY Bar connects to that address over your
network. The [BUSY Bar Emulator](https://github.com/busy-app/busybar-emulator) runs on macOS and Windows; on the same
computer as the bridge it uses `127.0.0.1:8791`, and it lets an app reach this computer only after `allow-local`,
which lasts until the emulator quits.

**macOS.** The first time the bridge listens, macOS may ask whether `node` may accept incoming connections: choose
**Allow**. For the emulator on this Mac:

```bash
~/.busy-emulator/bin/busy-emulator allow-local 8791
```

**Linux.** If a firewall runs, let your network reach TCP port 8791. With ufw, put in your own network's range:

```bash
sudo ufw allow from 192.168.1.0/24 to any port 8791 proto tcp
```

With firewalld:

```bash
sudo firewall-cmd --add-port=8791/tcp --permanent && sudo firewall-cmd --reload
```

There is no emulator for Linux. Run it on a Mac or a Windows PC and paste this computer's network address from
`pair`; no `allow-local` is needed for another computer.

**Windows.** When Windows Firewall asks about Node.js, allow it on private networks. Or, in PowerShell as
administrator:

```powershell
New-NetFirewallRule -DisplayName "Herdr Bar bridge" -Direction Inbound -Protocol TCP -LocalPort 8791 -Profile Private -Action Allow
```

Both only apply on a network Windows calls **Private**, and Windows often files a home Wi-Fi as **Public**.
`Get-NetConnectionProfile` shows which. To change it: Settings → Network & internet → Wi-Fi (or Ethernet) → your
network → **Private network**.

For the emulator on this PC, in PowerShell:

```powershell
& "$env:LOCALAPPDATA\busy-emulator\bin\busy-emulator.exe" allow-local 8791
```

**Windows, with herdr in WSL.** See [Herdr in WSL](#herdr-in-wsl).

## On the bar

| Screen | Front (72×16) | When |
| --- | --- | --- |
| Herd | Four counters (blocked, working, done, idle) and the agent that matters most. Blocked pulses amber | Default |
| List | Two agents per page: icon, name, machine or workspace, time in state | Turn the wheel |
| Detail | Name and machine, and the agent's last line scrolling (a blocked agent's whole question) | Start on a row |
| Alert | "reviewer needs you" with the machine, amber light blinking, one chime | An agent has been blocked for 20 s |
| Setup | "Needs setup", with the steps on the back | No computer or token set |
| Offline | "No bridge" and the address | Three failed polls |

The back screen (160×80, greyscale) shows every agent as its status icon (bell, play, tick, ring), grouped by
machine, white when it needs you. While an agent is blocked, it also shows that agent's last 4 screen lines, so you
can read the question from your chair.

**Controls:** the wheel scrolls; Start or a wheel press opens; Back goes up a level, and closes the app from Herd.
On an alert, Start brings that agent's pane to the front in herdr on your computer and opens it here; any other
key dismisses it. In Detail, Start brings that agent up the same way. A question you answer within 20 s never
takes over the bar: the counters and the back screen show it at once, the alert and the chime wait.

**Settings:** Computer (one or more `address:port`, comma-separated, the first that answers wins), Token, Show idle
agents, and Alert sound.

The bar runs one app at a time, so alerts arrive only while Herdr Bar is open.

## Herdr in WSL

Install Node.js and the plugin inside WSL, next to herdr. `pair` notices WSL and prints the address to use.

For WSL 1, use the Windows LAN address shown by `pair` and check Windows Firewall if the bar cannot connect.
For WSL 2 already configured with bridged networking, use the distro's LAN address shown by `pair`.

**The BUSY Bar Emulator on the same Windows PC** works with WSL's default NAT networking: Windows forwards its
loopback to WSL. In PowerShell on Windows, allow the bridge's port, again each time the emulator starts:

```powershell
& "$env:LOCALAPPDATA\busy-emulator\bin\busy-emulator.exe" allow-local 8791
```

Then set **Computer** to `127.0.0.1:8791`. Don't use WSL's own address (often `172.x`; `hostname -I` in WSL shows
it): it changes every time WSL restarts.

**A real BUSY Bar** cannot reach WSL's NAT network, so the bridge has to be reachable on your LAN. Mirrored
networking (Windows 11 22H2 or newer) is the simpler way. In `%UserProfile%\.wslconfig`:

```ini
[wsl2]
networkingMode=mirrored
```

Restart WSL from PowerShell on Windows. This stops every WSL distro, herdr and all its agents included, so finish
or detach them first:

```powershell
wsl --shutdown
```

Then let the bar in through the Hyper-V firewall, in PowerShell as administrator:

```powershell
New-NetFirewallHyperVRule -Name herdr-bar -DisplayName "Herdr Bar bridge" -Direction Inbound -VMCreatorId '{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}' -Protocol TCP -LocalPorts 8791
```

`pair` then lists Windows' own network address for the bar, and `127.0.0.1:8791` still works for the emulator.

In WSL 2 NAT mode, you can forward the port from Windows, in PowerShell as administrator:

```powershell
$wslIp = (wsl hostname -I).Trim().Split()[0]
netsh interface portproxy add v4tov4 listenaddress=0.0.0.0 listenport=8791 connectaddress=$wslIp connectport=8791
New-NetFirewallRule -DisplayName "Herdr Bar bridge" -Direction Inbound -Protocol TCP -LocalPort 8791 -Profile Private -Action Allow
```

Put Windows' LAN address in **Computer**. WSL's address changes when it restarts, so you have to redo the forward each
time. Also, the bridge then sees every client as coming from Windows, so `HERDR_BAR_ALLOW` cannot tell the bar
from other devices.

## Bridge

From a terminal, run these as `npx -y github:ecko95/herdr-bar <command>`, for example
`npx -y github:ecko95/herdr-bar pair --rotate` to replace the token; it uses the same state directory as the plugin.
The plugin's actions cover pairing and restarting.

```
herdr-bar-bridge serve            run in the foreground (Ctrl+C stops it)
herdr-bar-bridge start            run in the background, once; the plugin's startup hook calls this
herdr-bar-bridge stop             stop the background bridge
herdr-bar-bridge restart          stop, then start again
herdr-bar-bridge status           is it running, and on which port
herdr-bar-bridge pair             what to paste into the bar's settings; starts the bridge if it is not running
herdr-bar-bridge pair --rotate    make a new token (the old one stops working)
```

`status`, `stop` and `start` ask the bridge on its port for its process id before they trust the pidfile, so a
pidfile left behind by a crash or a reboot never stops a start or points `stop` at another process.

Started by the plugin, the bridge exits on its own once the herdr server has been unreachable for 60 seconds:
herdr's startup hooks run once and do not supervise daemons. A new herdr version or a live handoff runs the hook
again, which replaces a bridge of another version.

| Variable | Default | Meaning |
| --- | --- | --- |
| `HERDR_BAR_PORT` | `8791` | Port to listen on |
| `HERDR_BAR_BIND` | `0.0.0.0` | Address to listen on |
| `HERDR_BAR_ALLOW` | (none) | Comma-separated client IPs; when set, only these may connect |
| `HERDR_BAR_ACTIONS` | off | `1` turns on `approve` and `deny` (`focus` is always on) |
| `HERDR_BAR_STATE_DIR` | `~/.local/state/herdr-bar`, `%LOCALAPPDATA%\herdr-bar` | Token, pidfile and log |
| `HERDR_BAR_HERDR` | `HERDR_BIN_PATH`, else `herdr` | The herdr binary |

## Feed contract v1

The feed is small, versioned and stable, so other displays can use it too: a phone widget, a Stream Deck key, a
status light. Every request needs `Authorization: Bearer <token>`. Without it the bridge answers `401`, and a
client outside your local network gets `403`.

| Endpoint | Answer |
| --- | --- |
| `GET /v1/state?v=<n>&wait=<s>` | The whole state. With `v` equal to the current version, `{"api":1,"v":n,"now":…,"unchanged":true}`. With `wait` (up to 25 s), holds the answer until something changes |
| `GET /v1/agent/<machine>/<pane>/screen?lines=<1-6>` | The last lines of what the agent wrote, without its input box, status lines, key hints or bands; for a question, the question and its choices. ASCII-only, secrets masked. `504` when herdr takes longer than 4 s; ask again |
| `POST /v1/agent/<machine>/<pane>/action` | Body `{"action":"focus"\|"approve"\|"deny","revision":<n>,"seq":<n>}`. `focus` always works and needs only `action`. `approve` and `deny` are off unless `HERDR_BAR_ACTIONS=1`, and answer `409` when the agent's `revision` or `seq` changed since. `approve`/`deny` answer `501` until per-agent key maps ship |
| `GET /v1/health` | `{"api":1,"bridge":"1.0.0","pid":4242,"herdr":"0.9.5","actions":false,"machines":[…]}` |

`/v1/state`:

```json
{
  "api": 1,
  "v": 42,
  "now": 1764421200,
  "counts": { "blocked": 1, "working": 3, "done": 2, "idle": 1 },
  "machines": [{ "id": "local", "label": "Local", "reachable": true }],
  "agents": [
    { "key": "local/w1:p2", "machine": "local", "pane": "w1:p2", "agent": "codex", "name": "reviewer",
      "workspace": "api", "status": "blocked", "since": 1764421150, "revision": 96, "seq": 7 }
  ]
}
```

- `v` starts at a new random value each bridge run and increases as the feed changes. Compare it for equality.
- `status` is `blocked`, `done`, `working` or `idle`; herdr's `unknown` counts as `idle`.
- `name` is the name the agent was started with, else its terminal title (Claude Code sets it to the task), else
  the folder it runs in, else the agent kind.
- `revision` is herdr's pane revision (title and metadata); `seq` is herdr's `state_change_seq`, which moves on every
  status change. `approve` and `deny` send both, and the bridge refuses them when either differs from its latest poll.
- Agents are sorted blocked → done → working → idle, then by `since` (oldest first).
- `since` is unix seconds on the bridge's clock: when the bridge first saw the agent in this status. Use `now` to
  convert it to your own clock.
- A machine that fails 2 polls in a row (Local: 3) is `reachable: false`, and its agents are dropped so no stale
  alert stays up.

A BUSY Bar ends any request that gets no data for 5 seconds, so the bar app polls with `wait=3`. Breaking changes
will go to `/v2`; `/v1` stays.

## Security

The bridge can read agent screens, so it ships locked down.

- **Random token per install.** 32 bytes, made on first run, stored owner-only in the state directory, compared in
  constant time. `pair --rotate` replaces it.
- **LAN only.** The bridge refuses any client outside loopback, private (10/8, 172.16/12, 192.168/16) and link-local
  ranges, and `HERDR_BAR_ALLOW` narrows that to your bar's address. Traffic is plain HTTP on your network: anyone
  on it who sees a request can read the token.
- **Read-only by default.** The one exception is `focus`, which only changes which pane herdr shows; `approve` and
  `deny` are off until `HERDR_BAR_ACTIONS=1`. Only these three exist; the bar can never send free text or arbitrary
  keys.
- **Pinned actions.** `approve` and `deny` name the pane and the `revision` and `seq` they saw; the bridge refuses
  them if either changed by its latest poll (every 1.5 s). When they ship, they will also check herdr itself right
  before they press anything.
- **Minimal payload.** Screen lines go out only for the agent the bar asks about, at most 6, with token-shaped
  strings masked: provider keys and tokens, `password=…` and names like `DATABASE_PASSWORD=`, `"api_key":`,
  `JWT_SECRET:` or `--password`, passwords in URLs, bearer tokens, long hex or base64. Every agent's name goes out
  on every poll; when it comes from a terminal title, it is cleaned and masked the same way.

## Development

```bash
cd bridge && npm test
```

```bash
cd app && npm ci && npm run typecheck && npm test && npm run build
```

`bridge/tests/fake-herdr.mjs` stands in for herdr, with agents that change state every 20 seconds:

```bash
HERDR_BAR_HERDR=bridge/tests/fake-herdr.mjs node bridge/bin/herdr-bar-bridge.mjs serve
```

In the [BUSY Bar Emulator](https://github.com/busy-app/busybar-emulator), allow the bridge's port first: the
emulator blocks your computer's own addresses unless you do. The command is
`~/.busy-emulator/bin/busy-emulator allow-local 8791` on macOS and
`& "$env:LOCALAPPDATA\busy-emulator\bin\busy-emulator.exe" allow-local 8791` in PowerShell on Windows.

The bridge's test fixtures follow herdr 0.9.5's API schema; see
[`bridge/tests/fixtures/README.md`](bridge/tests/fixtures/README.md) to replace them with real captures.

## Credits

The firmware workarounds in `app/src/device.ts` (plain `fetch`, no `headers: undefined`, always read the body)
follow [mrlunev/busybar-claude-code](https://github.com/mrlunev/busybar-claude-code) (MIT).

herdr is a project of its authors. Claude and Claude Code are trademarks of Anthropic, PBC; Codex is a trademark of
OpenAI; pi is a project of its authors. Herdr Bar is not affiliated with any of them, or with BUSY.

## License

[MIT](LICENSE)
