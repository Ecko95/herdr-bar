# Herdr Bar

Your whole herd at a glance. Every agent, every machine, one bar.

Herdr Bar puts every coding agent in your [herdr](https://herdr.dev/) session on a [BUSY Bar](https://busy.app):
Claude Code, Codex, pi and any other agent herdr detects, on your computer and on every machine herdr reaches over
SSH. The moment one is blocked on a question, the bar turns amber, blinks its light and tells you who needs you.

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

You need herdr 0.9.1 or newer and Node.js 20 or newer on the computer that runs herdr.

1. Install the plugin. Its startup hook starts the bridge whenever the herdr server starts:

   ```bash
   herdr plugin install ecko95/herdr-bar/bridge
   ```

   The bridge starts with the next herdr server start. To start it now, without restarting herdr:

   ```bash
   herdr plugin action invoke ecko95.herdr-bar.restart
   ```

2. Show the pairing details: the computer's address and the bridge's token.

   ```bash
   herdr plugin action invoke ecko95.herdr-bar.pair
   ```

3. Install **Herdr Bar** on the bar from the Apps catalog. On the bar's web page, open **Apps → Herdr Bar** and
   paste **Computer** and **Token**.

Without the plugin, run the bridge yourself and keep the terminal open:

```bash
npx -y github:ecko95/herdr-bar herdr-bar-bridge serve
```

```bash
npx -y github:ecko95/herdr-bar herdr-bar-bridge pair
```

## On the bar

| Screen | Front (72×16) | When |
| --- | --- | --- |
| Herd | Four counters (blocked, working, done, idle) and the agent that matters most. Blocked pulses amber | Default |
| List | Two agents per page: icon, name, machine or workspace, time in state | Turn the wheel |
| Detail | Name and machine, and the agent's last screen line scrolling | Start on a row |
| Alert | "reviewer needs you" with the machine, amber light blinking | An agent becomes blocked |
| Setup | "Needs setup", with the steps on the back | No computer or token set |
| Offline | "No bridge" and the address | Three failed polls |

The back screen (160×80) shows every agent as a coloured dot, grouped by machine. While an agent is blocked, it
also shows that agent's last 4 screen lines, so you can read the question from your chair.

**Controls:** the wheel scrolls; Start or a wheel press opens; Back goes up a level, and closes the app from Herd.
On an alert, Start opens the agent and any other key dismisses it.

**Settings:** Computer (one or more `address:port`, comma-separated, the first that answers wins), Token, and Show
idle agents.

The bar runs one app at a time, so alerts arrive only while Herdr Bar is open.

## Herdr in WSL

Install Node.js and the plugin inside WSL, next to herdr. `pair` notices WSL and prints the address to use.

**The BUSY Bar Emulator on the same Windows PC** works with WSL's default NAT networking: Windows forwards its
loopback to WSL. In a Windows terminal, allow the bridge's port:

```bash
busy-emulator allow-local 8791
```

Then set **Computer** to `127.0.0.1:8791`. Don't use WSL's own `172.x` address: it changes every time WSL restarts.

**A real BUSY Bar** cannot reach WSL's NAT network, so the bridge has to be reachable on your LAN. Mirrored
networking (Windows 11 22H2 or newer) is the simpler way. In `%UserProfile%\.wslconfig`:

```ini
[wsl2]
networkingMode=mirrored
```

Restart WSL, then let the bar in through the Hyper-V firewall, in PowerShell as administrator:

```bash
wsl --shutdown
```

```powershell
New-NetFirewallHyperVRule -Name herdr-bar -DisplayName "Herdr Bar bridge" -Direction Inbound -VMCreatorId '{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}' -Protocol TCP -LocalPorts 8791
```

`pair` then lists Windows' own network address for the bar, and `127.0.0.1:8791` still works for the emulator.

Without mirrored networking, forward the port from Windows, in PowerShell as administrator:

```powershell
$wslIp = (wsl hostname -I).Trim().Split()[0]
netsh interface portproxy add v4tov4 listenaddress=0.0.0.0 listenport=8791 connectaddress=$wslIp connectport=8791
New-NetFirewallRule -DisplayName "Herdr Bar bridge" -Direction Inbound -Protocol TCP -LocalPort 8791 -Action Allow
```

Put Windows' LAN address in **Computer**. WSL's address changes when it restarts, so you have to redo the forward each
time. Also, the bridge then sees every client as coming from Windows, so `HERDR_BAR_ALLOW` cannot tell the bar
from other devices.

## Bridge

```
herdr-bar-bridge serve            run in the foreground (Ctrl+C stops it)
herdr-bar-bridge start            run in the background, once; the plugin's startup hook calls this
herdr-bar-bridge stop             stop the background bridge
herdr-bar-bridge restart          stop, then start again
herdr-bar-bridge status           is it running, and on which port
herdr-bar-bridge pair             what to paste into the bar's settings
herdr-bar-bridge pair --rotate    make a new token (the old one stops working)
```

Started by the plugin, the bridge exits on its own once the herdr server has been unreachable for 60 seconds:
herdr's startup hooks run once and do not supervise daemons. A new herdr version or a live handoff runs the hook
again, which replaces a bridge of another version.

| Variable | Default | Meaning |
| --- | --- | --- |
| `HERDR_BAR_PORT` | `8791` | Port to listen on |
| `HERDR_BAR_BIND` | `0.0.0.0` | Address to listen on |
| `HERDR_BAR_ALLOW` | (none) | Comma-separated client IPs; when set, only these may connect |
| `HERDR_BAR_ACTIONS` | off | `1` turns on `POST …/action` |
| `HERDR_BAR_STATE_DIR` | `~/.local/state/herdr-bar`, `%LOCALAPPDATA%\herdr-bar` | Token, pidfile and log |
| `HERDR_BAR_HERDR` | `HERDR_BIN_PATH`, else `herdr` | The herdr binary |

## Feed contract v1

The feed is small, versioned and stable, so other displays can use it too: a phone widget, a Stream Deck key, a
status light. Every request needs `Authorization: Bearer <token>`. Without it the bridge answers `401`, and a
client outside your local network gets `403`.

| Endpoint | Answer |
| --- | --- |
| `GET /v1/state?v=<n>&wait=<s>` | The whole state. With `v` equal to the current version, `{"api":1,"v":n,"now":…,"unchanged":true}`. With `wait` (up to 25 s), holds the answer until something changes |
| `GET /v1/agent/<machine>/<pane>/screen?lines=<1-6>` | The agent's last lines of text, ASCII-only, secrets masked. `504` when herdr takes longer than 4 s; ask again |
| `POST /v1/agent/<machine>/<pane>/action` | Body `{"action":"focus"\|"approve"\|"deny","revision":<n>}`. Off unless `HERDR_BAR_ACTIONS=1`. `409` when the agent changed since `revision`. `approve`/`deny` answer `501` until per-agent key maps ship |
| `GET /v1/health` | `{"api":1,"bridge":"1.0.0","herdr":"0.9.5","actions":false,"machines":[…]}` |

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
      "workspace": "api", "status": "blocked", "since": 1764421150, "revision": 96 }
  ]
}
```

- `status` is `blocked`, `done`, `working` or `idle`; herdr's `unknown` counts as `idle`.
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
- **Read-only by default.** Actions are off until `HERDR_BAR_ACTIONS=1`. Only `focus`, `approve` and `deny` exist;
  the bar can never send free text or arbitrary keys.
- **Pinned actions.** An action names the pane and the `revision` it saw; the bridge refuses it if the agent changed
  since, so a stale press never lands on a different prompt.
- **Minimal payload.** Screen lines go out only for the agent the bar asks about, at most 6, with token-shaped
  strings (API keys, `password=…`, bearer tokens, long hex or base64) masked.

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
emulator blocks your computer's own addresses unless you do.

```bash
busy-emulator allow-local 8791
```

The bridge's test fixtures follow herdr 0.9.5's API schema; see
[`bridge/tests/fixtures/README.md`](bridge/tests/fixtures/README.md) to replace them with real captures.

## Credits

The firmware workarounds in `app/src/device.ts` (plain `fetch`, no `headers: undefined`, always read the body)
follow [mrlunev/busybar-claude-code](https://github.com/mrlunev/busybar-claude-code) (MIT).

herdr is a project of its authors. Claude and Claude Code are trademarks of Anthropic, PBC; Codex is a trademark of
OpenAI; pi is a project of its authors. Herdr Bar is not affiliated with any of them, or with BUSY.

## License

[MIT](LICENSE)
