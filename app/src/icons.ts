// Status icons, 6x6, drawn as XPM bitmaps so the app needs no image assets for them.

import type { Status } from "./model.ts";

export const COLORS = {
  blocked: "#FFB000FF",
  blockedDim: "#7A5400FF",
  working: "#5AA9FFFF",
  done: "#5FD068FF",
  idle: "#8A8E9CFF",
  white: "#FFFFFFFF",
  grey: "#A3A7B4FF",
  dim: "#6C6F7CFF",
  faint: "#3A3D48FF",
  cursor: "#2E313DFF",
  alertBg: "#3A2608FF",
} as const;

export const STATUS_COLOR: Record<Status, string> = {
  blocked: COLORS.blocked,
  working: COLORS.working,
  done: COLORS.done,
  idle: COLORS.idle,
};

/** A bell: something waits for you. A play arrow: busy. A tick: finished, not seen yet. A ring: idle. */
const SHAPES: Record<Status, readonly string[]> = {
  blocked: ["..##..", ".####.", ".####.", ".####.", "######", "..##.."],
  working: ["##....", "####..", "######", "######", "####..", "##...."],
  done: ["......", ".....#", "....##", "#..##.", "####..", ".##..."],
  idle: [".####.", "#....#", "#....#", "#....#", "#....#", ".####."],
};

export const ICON_SIZE = 6;

export function xpm(rows: readonly string[], color: string): string {
  return ["! XPM2", `${rows[0]!.length} ${rows.length} 2 1`, ". c none", `# c ${color.slice(0, 7)}`, ...rows].join("\n");
}

export function iconData(status: Status, color: string = STATUS_COLOR[status]): string {
  return xpm(SHAPES[status], color);
}
