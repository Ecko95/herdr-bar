// What each screen draws, as display/draw elements. Pure functions of the state, so they are unit-tested.
//
// Front: 72x16. Back: 160x80, of which the left 148 px are free (the firmware's status bar is on the right).
// Element ids keep one type for good: the firmware refuses to turn an element into another type, so `*_icon` and
// `b_i*` are always xpmbitmaps, `*_timer` a countdown, `*_bg`, `cursor` and `scrollbar` rectangles, the rest text.

import { COLORS, ICON_SIZE, STATUS_COLOR, iconData } from "./icons.ts";
import { type Agent, type State, type Status, ascii, place, summary } from "./model.ts";

export type Element = Record<string, unknown> & { id: string };

const W = 72;
const LINE_1_Y = 0;
const LINE_2_Y = 8;
const ICON_Y = 2;
const TEXT_X = ICON_SIZE + 3;
/** Small-font letters are about 4 px wide. */
const CHAR_W = 4;
/** "12:34" in the countdown's digits; "01:23:45" past an hour. */
const TIMER_W = { short: 17, hours: 27 };

/** Marquee for text wider than its box: pixels per minute and pauses. */
const SCROLL = { scroll_rate: 1500, scroll_start_delay: 1500, scroll_repeat_delay: 2000 };

function text(id: string, value: string, x: number, y: number, color: string, extra: Record<string, unknown> = {}): Element {
  return { id, type: "text", text: ascii(value, 120), font: "small", color, x, y, align: "top_left", z_index: 2, ...extra };
}

function icon(id: string, status: Status, x: number, y: number, color: string = STATUS_COLOR[status]): Element {
  return { id, type: "xpmbitmap", data: iconData(status, color), x, y, align: "top_left", z_index: 2 };
}

function rect(id: string, x: number, y: number, width: number, height: number, color: string, extra: Record<string, unknown> = {}): Element {
  return { id, type: "rectangle", x, y, width, height, fill: "solid", fill_colors: [color], border_width: 0, z_index: 0, ...extra };
}

/** Counts up from `since` on the bar itself, so a running clock needs no redraws. `offset` = bridge clock − bar clock. */
function timer(id: string, since: number, offset: number, color: string, x: number, y: number): Element {
  return {
    id,
    type: "countdown",
    timestamp: String(Math.round(since - offset)),
    direction: "time_since",
    show_hours: "when_non_zero",
    color,
    x,
    y,
    align: "top_right",
    z_index: 2,
  };
}

/** Cuts to `max` characters without leaving a dangling separator. */
export function cut(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max).replace(/[\s-]+$/, "");
}

const timerWidth = (since: number, offset: number) => (Date.now() / 1000 + offset - since >= 3600 ? TIMER_W.hours : TIMER_W.short);

// -- front ------------------------------------------------------------------------------------------------------

const CELLS: readonly Status[] = ["blocked", "working", "done", "idle"];
const CELL_W = 18;

/**
 * The default screen: four counters, blocked, working, done and idle, and under them the one thing that matters
 * most. Blocked turns amber and pulses (`pulse` flips every tick) while anything waits.
 */
export function herdScreen(state: State, pulse: boolean): Element[] {
  const out: Element[] = [];
  CELLS.forEach((status, i) => {
    const x = i * CELL_W;
    const n = state.counts[status];
    let color: string = n > 0 ? STATUS_COLOR[status] : COLORS.faint;
    if (status === "blocked" && n > 0 && pulse) color = COLORS.blockedDim;
    out.push(icon(`c${i}_icon`, status, x + 1, ICON_Y, color));
    out.push(text(`c${i}_n`, n > 99 ? "99+" : String(n), x + TEXT_X, LINE_1_Y, n > 0 ? COLORS.white : COLORS.dim));
  });
  const s = summary(state);
  const color = s.status === "blocked" ? COLORS.blocked : s.status === "done" ? COLORS.done : COLORS.grey;
  out.push(text("summary", s.text, 0, LINE_2_Y, color, { width: W, ...SCROLL }));
  return out;
}

const LIST_ROWS = 2;
const LIST_ROW_H = 8;
const LIST_RIGHT = 69;

/** The list: two rows a page, icon, name and where it runs, and the time in its state; the cursor row scrolls. */
export function listScreen(agents: readonly Agent[], state: State, cursor: number, top: number, offset: number): Element[] {
  const out: Element[] = [];
  for (let row = 0; row < LIST_ROWS; row++) {
    const a = agents[top + row];
    if (!a) break;
    const y = row * LIST_ROW_H;
    const selected = top + row === cursor;
    if (selected) out.push(rect("cursor", 0, y, LIST_RIGHT + 1, LIST_ROW_H, COLORS.cursor, { radius: 1 }));
    out.push(icon(`r${row}_icon`, a.status, 1, y + 1));
    const tColor = a.status === "blocked" ? COLORS.blocked : a.status === "done" ? COLORS.done : COLORS.grey;
    out.push(timer(`r${row}_timer`, a.since, offset, tColor, LIST_RIGHT, y));
    const width = LIST_RIGHT - TEXT_X - timerWidth(a.since, offset) - 2;
    const label = `${a.name} - ${place(a, state.machines)}`;
    out.push(
      selected
        ? text(`r${row}_name`, label, TEXT_X, y, COLORS.white, { width, ...SCROLL })
        : text(`r${row}_name`, cut(label, Math.floor(width / CHAR_W)), TEXT_X, y, COLORS.grey),
    );
  }
  if (agents.length > LIST_ROWS) {
    const thumb = Math.max(2, Math.round((16 * LIST_ROWS) / agents.length));
    const y = Math.round(((16 - thumb) * top) / (agents.length - LIST_ROWS));
    out.push(rect("scrollbar", 71, y, 1, thumb, COLORS.dim, { z_index: 1 }));
  }
  return out;
}

/** Keeps the cursor row on the page. */
export function listTop(top: number, cursor: number, count: number): number {
  return Math.max(0, Math.min(Math.max(top, cursor - LIST_ROWS + 1), cursor, Math.max(0, count - LIST_ROWS)));
}

/** One agent: name and machine on line 1, its last screen line scrolling on line 2. */
export function detailScreen(a: Agent, state: State, lastLine: string | null, offset: number): Element[] {
  const tColor = a.status === "blocked" ? COLORS.blocked : a.status === "done" ? COLORS.done : COLORS.grey;
  const tw = timerWidth(a.since, offset);
  return [
    icon("d_icon", a.status, 1, ICON_Y),
    text("d_title", `${a.name} - ${place(a, state.machines)}`, TEXT_X, LINE_1_Y, COLORS.white, { width: W - TEXT_X - tw - 2, ...SCROLL }),
    timer("d_timer", a.since, offset, tColor, W - 1, LINE_1_Y),
    lastLine === null
      ? text("d_line", "...", 0, LINE_2_Y, COLORS.dim)
      : text("d_line", lastLine === "" ? "(empty screen)" : lastLine, 0, LINE_2_Y, COLORS.grey, { width: W, ...SCROLL }),
  ];
}

/** "codex needs you - build-box", on amber, with the LED blinking (the caller sets the LED). */
export function alertScreen(a: Agent, state: State, pulse: boolean): Element[] {
  const out: Element[] = [
    rect("alert_bg", 0, 0, W, 16, COLORS.alertBg),
    icon("a_icon", "blocked", 1, ICON_Y, pulse ? COLORS.blockedDim : COLORS.blocked),
    text("a_title", `${a.name} needs you`, TEXT_X, LINE_1_Y, COLORS.white, { width: W - TEXT_X - 1, ...SCROLL }),
    text("a_place", place(a, state.machines), TEXT_X, LINE_2_Y, COLORS.blocked, { width: 46, ...SCROLL }),
  ];
  if (state.counts.blocked > 1) out.push(text("a_more", `+${state.counts.blocked - 1}`, W - 1, LINE_2_Y, COLORS.blocked, { align: "top_right" }));
  return out;
}

export function messageScreen(line1: string, line2: string, status: Status = "idle"): Element[] {
  return [
    icon("m_icon", status, 1, ICON_Y, status === "idle" ? COLORS.dim : STATUS_COLOR[status]),
    text("m_line1", line1, TEXT_X, LINE_1_Y, COLORS.grey, { width: W - TEXT_X, ...SCROLL }),
    text("m_line2", line2, 0, LINE_2_Y, COLORS.dim, { width: W, ...SCROLL }),
  ];
}

// -- back -------------------------------------------------------------------------------------------------------

const BACK_W = 148;
const BACK_H = 80;
const BACK_LINE = 9;
const BACK_CHARS = Math.floor(BACK_W / CHAR_W);
const DOT = ICON_SIZE;
const DOT_STEP = DOT + 2;
const DOTS_PER_ROW = Math.floor((BACK_W + DOT_STEP - DOT) / DOT_STEP);
const MAX_SCREEN_LINES = 4;

/**
 * The back display is greyscale: the four status colours come out as neighbouring greys. So each agent is its status
 * icon, and brightness only adds weight: white for what needs you, grey for the rest.
 */
const BACK_ICON_COLOR: Record<Status, string> = { blocked: COLORS.white, done: COLORS.white, working: COLORS.grey, idle: COLORS.grey };

function backText(id: string, value: string, x: number, y: number, color: string): Element {
  return { ...text(id, ascii(value, BACK_CHARS), x, y, color), display: "back" };
}

/**
 * Every agent grouped by machine, one status icon each; and while one is blocked, its last screen lines at the
 * bottom so you can read the question from your chair.
 */
export function backScreen(state: State, agents: readonly Agent[], blocked: { agent: Agent; lines: readonly string[] } | null): Element[] {
  const out: Element[] = [];
  const reserved = blocked ? (Math.min(MAX_SCREEN_LINES, blocked.lines.length) + 1) * BACK_LINE : 0;
  // The blocked question's letters start 2 px below its top, so the grid may use every row above it.
  const limit = BACK_H - reserved;
  let y = 0;
  let dot = 0;
  let label = 0;
  for (const m of state.machines) {
    if (y + BACK_LINE > limit) {
      out.push(backText("b_more", "more machines...", 0, Math.max(0, Math.min(y, limit - BACK_LINE)), COLORS.dim));
      break;
    }
    const mine = agents.filter((a) => a.machine === m.id);
    const status = m.reachable ? (mine.length === 0 ? "no agents" : `${mine.length}`) : "unreachable";
    out.push(backText(`b_l${label++}`, `${m.label}  ${status}`, 0, y, m.reachable ? COLORS.grey : COLORS.blocked));
    y += BACK_LINE;
    for (let i = 0; i < mine.length; i++) {
      const col = i % DOTS_PER_ROW;
      if (col === 0 && i > 0) y += DOT_STEP;
      if (y + DOT > limit) break;
      const status = mine[i]!.status;
      out.push({ ...icon(`b_i${dot++}`, status, col * DOT_STEP, y, BACK_ICON_COLOR[status]), display: "back" });
    }
    if (mine.length > 0) y += DOT_STEP + 2;
  }
  if (blocked) {
    let by = BACK_H - reserved;
    out.push(backText("b_q", `${blocked.agent.name} - ${place(blocked.agent, state.machines)}:`, 0, by, COLORS.blocked));
    for (const [i, line] of blocked.lines.slice(-MAX_SCREEN_LINES).entries()) {
      by += BACK_LINE;
      out.push(backText(`b_s${i}`, line, 0, by, COLORS.white));
    }
  }
  return out;
}

/** The back screen while nothing is set up: how to install the bridge and pair. */
export function setupBack(): Element[] {
  const lines: [string, string][] = [
    ["Herdr Bar is not set up yet", COLORS.white],
    ["1. On your computer, run:", COLORS.grey],
    ["herdr plugin install", COLORS.blocked],
    ["  ecko95/herdr-bar/bridge", COLORS.blocked],
    ["2. Start it and pair: run", COLORS.grey],
    ["Herdr Bar: show pairing details", COLORS.blocked],
    ["3. Bar's web page > Apps >", COLORS.grey],
    ["Herdr Bar: paste both fields", COLORS.grey],
  ];
  // 10 px a line: the small font draws 2-6 px below its y, so the eighth line ends at 76 of the 80 rows.
  return lines.map(([value, color], i) => backText(`h_${i}`, value, 0, i * (BACK_LINE + 1), color));
}
