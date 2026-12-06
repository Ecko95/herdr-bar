# TODO

## Status (2026-11-29)

v1 bridge and bar app are built on `claude/beautiful-ride-lbnmx8`. A multi-agent review found 10 important issues to
fix now (all fixed, then re-reviewed: 9 more found and fixed). Detail and back screen now show what the agent wrote,
not its frame (input box, status lines, hints, Claude Code mod bands).
Install now covers herdr on macOS, Linux, Windows and WSL. Contest PR freeze: Mon Dec 7,
23:59 UTC. Planned PR date: Thu Dec 3.

## Done

- Bridge v1: `/v1/state`, `/v1/agent/…/screen`, `/v1/agent/…/action` (focus, no opt-in needed), `/v1/health`; token, LAN-only.
- Bar app v1: Herd, List, Detail, Alert (LED + chime), Setup, Offline; back screen; settings.
- WSL detection in `pair`.
- Review fixes: `pair` starts the bridge; alert sound + setting; greyscale-safe back icons; distinct agent names;
  npx fallback; `HERDR_BAR_HERDR` override order; pidfile ownership check; actions pinned on `revision` + `seq`;
  pairing popup size; wider secret masking.
- Install docs and `pair` output for macOS, Linux, native Windows and WSL.
- Back-screen questions follow the visible alert or the newest blocked agent, including while another agent is open in Detail.
- Smaller review fixes: fresh feed versions on restart, LAN pairing in WSL 1 and bridged WSL 2, PID verification for
  scoped IPv6 binds, herd summary and back naming the same agent, Detail text kept through an alert, one screen read
  at a time, and a flaky slow-screen test that could hang the bridge suite.

## Pending: before the PR

- [ ] Test end to end in the BUSY Bar Emulator (Windows, bridge in WSL) and on a real bar if one can be borrowed.
- [ ] Confirm the alert chime plays (`shared/calendar_event_starts.snd`, taken from the firmware source, not heard).
- [ ] Capture screenshots into `app/screenshots/` (front-1..4, back-1).
- [ ] Merge to `main` (the install commands fetch the default branch), then set `commit_sha` in `catalog/manifest.yml`.
- [ ] Fill the catalog PR template, including its AI-usage section (these commits are AI-written).
- [ ] Replace the test fixtures with scrubbed real captures (`bridge/tests/fixtures/README.md`).

## Pending: smaller review findings

- Bridge settings (`HERDR_BAR_ALLOW`, `PORT`, `ACTIONS`) cannot reach the plugin-started bridge.
- A second herdr session's agents never appear.
- The detached daemon goes against herdr's plugin docs ("plugins must stop detached background processes").
- A dismissed alert fires (and chimes) again after the bridge restarts or a machine reconnects (`since` is re-stamped).
- Actions are pinned against the bridge's latest poll, not herdr's live state: v2 approve/deny must check `herdr agent get` first.
- Two `start`s can still race for the port; the loser now reports success when the winner is up.
- Bridges older than this branch (no `pid` in health answers) are not recognised by `stop`.

## Notes for future sessions

- Plan doc: https://claude.ai/artifact/35ht6YgSfcYz3JBw3kbiBp
- herdr sets `HERDR_BIN_PATH` in every pane: use `HERDR_BAR_HERDR` to point the bridge at the fake herdr.
- herdr's `revision` does not move on status changes; `state_change_seq` does.
- The back display is greyscale; the firmware plays stock sounds from `apps_assets/shared/sounds/`.
- Frame stripping (`agentText` in `bridge/src/normalize.mjs`) is per-layout heuristics; `bridge/tests/agent-text.test.mjs`
  holds a screen for each case. A new agent layout that leaks frame gets a screen there first.
