import { device } from "./device.ts";
import { COLORS } from "./icons.ts";
import {
  API,
  type Agent,
  type State,
  alertId,
  isState,
  isUnchanged,
  nextAlert,
  parseHosts,
  pruneAcknowledged,
  screenAgents,
  shortHost,
  visibleAgents,
} from "./model.ts";
import {
  type Element,
  alertScreen,
  backScreen,
  detailScreen,
  herdScreen,
  listScreen,
  listTop,
  messageScreen,
  setupBack,
} from "./screens.ts";
import manifest from "./appmeta/manifest.json" with { type: "json" };

/** The name the app draws under; the device clears elements by it. */
const APP = manifest.id;

/**
 * Short long poll: the bridge holds `/v1/state` this long when nothing changes, and answers at once when something
 * does. It must stay under 5 s: the firmware ends a request that has had no data for 5 s ("Inactivity timeout").
 */
const WAIT_S = 3;
/** Waits after a round in which no address answered, so an unreachable computer is not hammered. */
const RETRY_MS = [1000, 2000, 5000];
const NEXT_HOST_MS = 200;
const TOO_NEW_RETRY_MS = 30000;
/** Failed polls in a row before the screen says the bridge is gone; shorter hiccups keep the last picture. */
const STALE_AFTER = 3;
const TICK_MS = 1000;
/** The firmware's LED blink lasts about 3 s; while an alert is on screen it is started again this often. */
const LED_REPEAT_MS = 5000;
/** How often the back and detail screen lines are read. */
const SCREEN_MS = 2000;
/** Six: a question with its command or header and its choices; the back screen shows the last four. */
const SCREEN_LINES = 6;
/** The bridge's clock comes in whole seconds; a smaller change of the offset is that rounding. */
const OFFSET_SLACK = 2;
/** The firmware's own reminder chime, played once per new alert; `shared/<file>` is the API's stock sound form. */
const ALERT_SOUND = "shared/calendar_event_starts.snd";

type Settings = { bases: string[]; token: string; showIdle: boolean; sound: boolean };
type Level = "herd" | "list" | "detail";

async function loadSettings(): Promise<Settings> {
  let host = "";
  let token = "";
  let showIdle = true;
  let sound = true;
  try {
    const values = await device.settings(APP);
    if (typeof values.host === "string") host = values.host.trim();
    if (typeof values.token === "string") token = values.token.trim();
    if (typeof values.show_idle === "boolean") showIdle = values.show_idle;
    if (typeof values.sound === "boolean") sound = values.sound;
  } catch (err) {
    console.error(`${APP}: settings unavailable: ${String(err)}`);
  }
  return { bases: parseHosts(host), token, showIdle, sound };
}

// -- drawing ------------------------------------------------------------------------------------------------------

/** What is on the screen now, by element id, so only changes are sent. */
const onScreen = new Map<string, string>();

async function send(elements: Element[], led: string | null): Promise<void> {
  await device.draw({ application_name: APP, priority: 50, elements, ...(led ? { led_notification_color: led } : {}) });
}

/**
 * Sends only what changed. The firmware refuses a whole delete when one id is already gone, so on any refusal
 * everything is cleared and drawn again.
 */
async function draw(elements: Element[], led: string | null): Promise<void> {
  const json = elements.map((e) => JSON.stringify(e));
  const changed = elements.filter((e, i) => onScreen.get(e.id) !== json[i]);
  const present = new Set(elements.map((e) => e.id));
  const removed = [...onScreen.keys()].filter((id) => !present.has(id));
  try {
    if (removed.length > 0) await device.clear({ application_name: APP, element_ids: removed });
    // A blink with nothing new to draw rides on the first element, sent again unchanged.
    if (led && changed.length === 0 && elements.length > 0) changed.push(elements[0]!);
    if (changed.length > 0) await send(changed, led);
  } catch (err) {
    console.error(`${APP}: redrawing the whole screen: ${err instanceof Error ? err.message : String(err)}`);
    onScreen.clear();
    await device.clear({ application_name: APP });
    await send(elements, led);
  }
  onScreen.clear();
  elements.forEach((e, i) => onScreen.set(e.id, json[i]!));
}

function backLines(lines: string[]): Element[] {
  return lines.map((value, i) => ({ id: `h_${i}`, type: "text", display: "back", text: value, font: "small", color: i === 0 ? COLORS.white : COLORS.grey, x: 0, y: i * 11, align: "top_left", z_index: 2 }));
}

// -- the app ------------------------------------------------------------------------------------------------------

function main(): void {
  let settings: Settings = { bases: [], token: "", showIdle: true, sound: true };
  let active = 0;
  let attempts = 0;
  let refused: "token" | "lan" | null = null;
  let tooNew = false;
  let state: State | null = null;
  /** Bridge clock minus bar clock, seconds. */
  let offset = 0;
  const errors = new Map<string, string>();

  let level: Level = "herd";
  let cursorKey = "";
  let top = 0;
  let tick = 0;
  let stopped = false;

  /** The blocked agent on the alert screen, and the alerts already seen. */
  let alert: Agent | null = null;
  const acknowledged = new Set<string>();
  let blinkedAt = 0;
  let blinkedFor = "";

  /** Last screen lines read, for the detail view and the back screen. */
  const screenText = new Map<string, string[]>();
  const screenKey = (agent: Agent) => `${alertId(agent)}:${agent.status}`;

  const timers = new Map<ReturnType<typeof setTimeout>, () => void>();
  const report = (err: unknown) => console.error(`${APP}: ${err instanceof Error ? err.message : String(err)}`);
  const base = () => settings.bases[active] ?? "";
  const headers = () => ({ Authorization: `Bearer ${settings.token}` });

  function later(ms: number, done: () => void): void {
    if (stopped) return done();
    const handle = setTimeout(() => {
      timers.delete(handle);
      done();
    }, ms);
    timers.set(handle, done);
  }
  const sleep = (ms: number) => new Promise<void>((resolve) => later(ms, resolve));

  const visible = () => (state ? visibleAgents(state, settings.showIdle) : []);
  const findAgent = (key: string) => state?.agents.find((a) => a.key === key) ?? null;

  function cursorIndex(list: Agent[]): number {
    const i = list.findIndex((a) => a.key === cursorKey);
    if (i >= 0) return i;
    cursorKey = list[0]?.key ?? "";
    return 0;
  }

  function linesFor(a: Agent | null): string[] | null {
    return a && (screenText.get(screenKey(a)) ?? null);
  }

  function screen(): { elements: Element[]; led: string | null } {
    if (settings.token === "" || settings.bases.length === 0) {
      return { elements: [...messageScreen("Needs setup", "look at the back"), ...setupBack()], led: null };
    }
    if (tooNew) return { elements: [...messageScreen("Update the app", "the bridge is newer"), ...backLines(["Update Herdr Bar", "from the Apps catalog."])], led: null };
    if (state === null) {
      const host = shortHost(base());
      if (refused === "token") return { elements: [...messageScreen("Wrong token", "pair again"), ...backLines(["Wrong token", "In herdr, run Herdr Bar: show", "pairing details, and paste the", "token into the bar's settings."])], led: null };
      if (refused === "lan") return { elements: [...messageScreen("Refused", host), ...backLines(["The bridge refused this bar", "Check HERDR_BAR_ALLOW on", "the computer."])], led: null };
      const stale = attempts >= Math.max(STALE_AFTER, settings.bases.length);
      return {
        elements: [...messageScreen(stale ? "No bridge" : "Connecting", host), ...backLines([stale ? "No bridge at" : "Connecting to", host, "Is herdr running there, with", "the Herdr Bar plugin?"])],
        led: null,
      };
    }

    const list = visible();
    const { back: blockedAgent } = screenAgents(state, alert, null);
    const back = backScreen(state, list, blockedAgent ? { agent: blockedAgent, lines: linesFor(blockedAgent) ?? [] } : null);
    const pulse = tick % 2 === 1;

    if (alert) {
      const now = Date.now();
      const id = alertId(alert);
      const fresh = id !== blinkedFor;
      const led = fresh || now - blinkedAt >= LED_REPEAT_MS ? COLORS.blocked : null;
      if (led) {
        blinkedAt = now;
        blinkedFor = id;
      }
      // The chime goes with the first blink only; the LED keeps repeating while the alert is up.
      if (fresh && settings.sound) device.play({ application_name: APP, stock_path: ALERT_SOUND }).catch(report);
      return { elements: [...alertScreen(alert, state, pulse), ...back], led };
    }

    if (level === "detail") {
      const a = findAgent(cursorKey);
      if (a) {
        const lines = linesFor(a);
        // A question reads whole (its last line is only the last choice); otherwise the latest line says enough.
        const line = lines === null ? null : a.status === "blocked" ? lines.join(" | ") : (lines[lines.length - 1] ?? "");
        return { elements: [...detailScreen(a, state, line, offset), ...back], led: null };
      }
      // The agent left while it was open.
      level = "list";
    }

    if (level === "list") {
      if (list.length === 0) return { elements: [...messageScreen("No agents", settings.showIdle ? "start one in herdr" : "idle ones are hidden"), ...back], led: null };
      const cursor = cursorIndex(list);
      top = listTop(top, cursor, list.length);
      return { elements: [...listScreen(list, state, cursor, top, offset), ...back], led: null };
    }

    return { elements: [...herdScreen(state, pulse), ...back], led: null };
  }

  // Draws go one after another; a request made while one is running is folded into the next.
  let drawing = false;
  let dirty = false;
  async function render(): Promise<void> {
    dirty = true;
    if (drawing) return;
    drawing = true;
    while (dirty) {
      dirty = false;
      if (stopped) break;
      const { elements, led } = screen();
      try {
        await draw(elements, led);
      } catch (err) {
        report(err);
      }
    }
    drawing = false;
  }

  /** A new state: alerts start for agents newly blocked and end for those no longer blocked. */
  function apply(next: State): void {
    const measured = next.now - Date.now() / 1000;
    if (state === null || Math.abs(measured - offset) > OFFSET_SLACK) offset = measured;
    state = next;
    pruneAcknowledged(next, acknowledged);
    if (alert && !next.agents.some((a) => a.status === "blocked" && alertId(a) === alertId(alert!))) alert = null;
    if (!alert) checkAlert();
    else alert = next.agents.find((a) => a.key === alert!.key) ?? alert;
  }

  /** Starts an alert once an agent has been blocked past the grace period; the ticker calls it every second. */
  function checkAlert(): void {
    if (!alert && state) alert = nextAlert(state, acknowledged, Date.now() / 1000 + offset);
  }

  /** Brings the agent's pane to the front in herdr on the computer. Best effort: the bar has nothing to show for it. */
  function focus(a: Agent): void {
    const path = `${encodeURIComponent(a.machine)}/${encodeURIComponent(a.pane)}`;
    fetch(`${base()}/v1/agent/${path}/action`, {
      method: "POST",
      headers: { ...headers(), "Content-Type": "application/json" },
      body: JSON.stringify({ action: "focus" }),
    })
      .then(async (response) => {
        const text = await response.text().catch(() => "");
        if (!response.ok) report(`focus ${a.key}: HTTP ${response.status} ${text.slice(0, 80)}`);
      })
      .catch(report);
  }

  /**
   * A press on the alert answers for every agent blocked right now: the "+N" already said there are more, and the
   * blocked counter keeps pulsing. An agent that becomes blocked later alerts again.
   */
  function acknowledge(): void {
    for (const a of state?.agents ?? []) if (a.status === "blocked") acknowledged.add(alertId(a));
    alert = null;
  }

  /** Long-polls the bridge, trying the addresses in order; the first that answers is kept. */
  async function poll(): Promise<void> {
    while (!stopped) {
      try {
        const v = state?.v ?? 0;
        const response = await fetch(`${base()}/v1/state?v=${v}&wait=${state ? WAIT_S : 0}`, { headers: headers() });
        if (!response.ok) {
          await response.text().catch(() => "");
          if (response.status === 401 || response.status === 403) {
            const kind = response.status === 401 ? "token" : "lan";
            if (refused !== kind) {
              refused = kind;
              state = null;
              void render();
            }
            throw new Error(`${shortHost(base())}: ${kind === "token" ? "wrong token" : "refused this bar"}`);
          }
          throw new Error(`${shortHost(base())}: bridge answered ${response.status}`);
        }
        const body: unknown = await response.json();
        refused = null;
        attempts = 0;
        errors.clear();
        const api = (body as { api?: number }).api;
        if (typeof api === "number" && api > API) {
          if (!tooNew) report(`bridge api ${api}, app understands ${API}: update the app`);
          tooNew = true;
          state = null;
          void render();
          await sleep(TOO_NEW_RETRY_MS);
          continue;
        }
        tooNew = false;
        if (isUnchanged(body)) continue;
        if (!isState(body)) throw new Error(`${shortHost(base())}: unexpected answer`);
        apply(body);
        void render();
      } catch (err) {
        attempts += 1;
        const message = err instanceof Error ? err.message : String(err);
        if (errors.get(base()) !== message) report(err);
        errors.set(base(), message);
        const hosts = settings.bases.length;
        active = (active + 1) % hosts;
        if (attempts >= Math.max(STALE_AFTER, hosts) && state !== null) {
          state = null;
          alert = null;
        }
        if (state === null) void render();
        const round = Math.ceil(attempts / hosts);
        await sleep(attempts % hosts !== 0 ? NEXT_HOST_MS : RETRY_MS[Math.min(round, RETRY_MS.length) - 1]!);
      }
    }
  }

  async function readScreen(target: Agent): Promise<void> {
    try {
      const path = `${encodeURIComponent(target.machine)}/${encodeURIComponent(target.pane)}`;
      const response = await fetch(`${base()}/v1/agent/${path}/screen?lines=${SCREEN_LINES}`, { headers: headers() });
      const body = await response.text().catch(() => "");
      if (!response.ok) return;
      const lines = (JSON.parse(body) as { lines?: unknown }).lines;
      const clean = Array.isArray(lines) ? lines.filter((l): l is string => typeof l === "string") : [];
      const key = screenKey(target);
      if (JSON.stringify(screenText.get(key)) !== JSON.stringify(clean)) {
        screenText.set(key, clean);
        void render();
      }
    } catch (err) {
      report(err);
    }
  }

  /** Reads the back and open detail independently, with one request when they show the same agent. */
  async function readScreens(): Promise<void> {
    while (!stopped) {
      const openDetail = level === "detail" ? findAgent(cursorKey) : null;
      const { back, detail } = state ? screenAgents(state, alert, openDetail) : { back: null, detail: null };
      // An alert hides Detail temporarily, so keep its cached lines even when it is not being read.
      const wanted = new Set([back, openDetail].filter((agent) => agent !== null).map(screenKey));
      for (const key of screenText.keys()) if (!wanted.has(key)) screenText.delete(key);
      if (back) await readScreen(back);
      if (detail && !stopped) await readScreen(detail);
      await sleep(SCREEN_MS);
    }
  }

  function quit(): void {
    stopped = true;
    clearInterval(ticker);
    for (const [handle, done] of timers) {
      clearTimeout(handle);
      done();
    }
    timers.clear();
    // Not detached from inside the handler itself: with nothing else left the unbind stops the app on the spot.
    setTimeout(unbind, 0);
  }

  // The listener keeps the app alive; a long Back is handled by the firmware and quits it.
  const unbind = listen("input", (event) => {
    if (stopped) return;
    const press = event.action === "short";
    const enter = press && (event.key === "start" || event.key === "ok");
    const back = press && event.key === "back";
    const wheel = event.key === "encoder" ? event.delta : 0;
    let changed = true;

    if (alert) {
      // Any press acknowledges; Start brings the agent up on the computer and opens it here.
      if (enter) {
        focus(alert);
        cursorKey = alert.key;
        level = "detail";
        acknowledge();
      } else if (back || wheel !== 0) {
        acknowledge();
      } else changed = false;
    } else if (state === null) {
      if (back) return quit();
      changed = false;
    } else if (level === "herd") {
      if (enter || wheel !== 0) {
        level = "list";
        cursorKey = visible()[0]?.key ?? "";
        top = 0;
      } else if (back) return quit();
      else changed = false;
    } else if (level === "list") {
      const list = visible();
      if (wheel !== 0 && list.length > 0) {
        // Counterclockwise (delta -1) is the wheel's "down", so it moves down the list.
        const next = Math.min(list.length - 1, Math.max(0, cursorIndex(list) - wheel));
        cursorKey = list[next]!.key;
      } else if (enter && list.length > 0) {
        cursorIndex(list);
        level = "detail";
      } else if (back) level = "herd";
      else changed = false;
    } else if (level === "detail") {
      const a = enter ? findAgent(cursorKey) : null;
      if (a) focus(a);
      if (back) level = "list";
      changed = back;
    }
    if (changed) void render();
  });

  const ticker = setInterval(() => {
    tick += 1;
    checkAlert();
    void render();
  }, TICK_MS);

  void (async () => {
    settings = await loadSettings();
    await render();
    if (settings.token !== "" && settings.bases.length > 0) {
      void readScreens().catch(report);
      await poll();
    }
  })().catch(report);
}

main();
