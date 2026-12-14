// Coordinate mapping, mouse reports, and file-link hit testing for the pointer controller (controller.ts).
import type { TerminalMouseEvent } from "../view-api.ts";
import type { CellPoint } from "./cells.ts";
import type { PointerHost } from "./controller.ts";
import type { LinkHover } from "./link-hover.ts";
import type { Link } from "./links.ts";
import { mouseModes, reportsMouse } from "./mouse-report.ts";
import type { MouseReport } from "./mouse-report.ts";
import { isMacPlatform } from "./platform.ts";
import { scrollbarGeometry } from "./scrollbar.ts";
import type { ScrollbarGeometry } from "./scrollbar.ts";
import { Selection } from "./selection.ts";
import { smartRangeAt } from "./smart-word.ts";

/** Clamp a pixel offset inside cell `index` (matching coordinates computed from cell index). */
export function withinCell(offset: number, cell: number, index: number): number {
  return Math.min(Math.max(offset, index * cell), (index + 1) * cell - 0.001);
}

/** Local report button code -> semantic event button (3 = motion with no button pressed). */
export const MOUSE_BUTTONS: Readonly<Record<number, TerminalMouseEvent["button"]>> = {
  0: "left",
  1: "middle",
  2: "right",
  64: "wheelUp",
  65: "wheelDown",
};

/** Viewport cell under the pointer (during sub-line scroll the screen shifts down by `fraction` rows, exposing row -1 at the top). */
export function cellAt(host: PointerHost, event: MouseEvent): { col: number; row: number } {
  const { x, y } = positionOf(host, event);
  const top = host.fraction() > 0 ? -1 : 0;
  return {
    col: Math.max(0, Math.min(host.cols() - 1, Math.floor(x))),
    row: Math.max(top, Math.min(host.rows() - 1, Math.floor(y))),
  };
}

/** Pointer position in the viewport measured in cells (with sub-cell fraction; unclamped). */
export function positionOf(host: PointerHost, event: MouseEvent): { x: number; y: number } {
  const rect = host.canvas.getBoundingClientRect();
  // Derive cell from the actual display rect so selection, links, and mouse reports still hit the same cell when the viewer is uniformly scaled (SIGO-195).
  return {
    x: ((event.clientX - rect.left) / rect.width) * host.cols(),
    y: ((event.clientY - rect.top) / rect.height) * host.rows() - host.fraction(),
  };
}

export function pointAt(host: PointerHost, selection: Selection, event: MouseEvent): CellPoint {
  const { col, row } = cellAt(host, event);
  return selection.toAbsolute(row, col);
}

export function reporting(host: PointerHost): boolean {
  return mouseModes(host.terminal()).tracking !== "off";
}

export function report(
  host: PointerHost,
  event: MouseEvent,
  action: MouseReport["action"],
  button: number,
): void {
  const modes = mouseModes(host.terminal());
  if (!reportsMouse(modes, action, button)) return;
  const { col, row } = cellAt(host, event);
  host.emitMouse(mouseEvent(host, event, action, button, col, row));
}

/**
 * Semantic event for the same report (SIGO-186): CSS pixel position within the grid (clamped to the grid to match
 * cell coordinates) and cell dimensions. Modifiers match local encoding, reporting only Alt and Ctrl
 * (Shift is reserved to bypass reporting and use local selection).
 */
export function mouseEvent(
  host: PointerHost,
  event: MouseEvent,
  action: MouseReport["action"],
  button: number,
  col: number,
  row: number,
): TerminalMouseEvent {
  const point = positionOf(host, event);
  const { width, height } = host.paint.getMetrics();
  const named = MOUSE_BUTTONS[button];
  return {
    action: action === "move" ? "motion" : action,
    ...(named && { button: named }),
    mods: (event.altKey ? 4 : 0) | (event.ctrlKey ? 2 : 0),
    x: withinCell(point.x * width, width, col),
    y: withinCell(point.y * height, height, row),
    cellWidth: width,
    cellHeight: height,
  };
}

export function scrollbarAt(
  host: PointerHost,
  event: MouseEvent,
  shown: boolean,
): ScrollbarGeometry | null {
  if (!shown) return null;
  const rect = host.canvas.getBoundingClientRect();
  const geometry = scrollbarGeometry(
    rect.width,
    rect.height,
    host.rows(),
    host.historyScrollbackLength(),
    host.offset(),
  );
  return event.clientX - rect.left >= geometry.hitLeft ? geometry : null;
}

export function activationEvent(event: MouseEvent): boolean {
  return event.button === 0 && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
}

export function activateAt(host: PointerHost, press: MouseEvent, release: MouseEvent): void {
  if (!activationEvent(release)) return;
  const rect = host.canvas.getBoundingClientRect();
  if (
    release.clientX < rect.left ||
    release.clientX >= rect.right ||
    release.clientY < rect.top ||
    release.clientY >= rect.bottom
  )
    return;
  const first = cellAt(host, press);
  const last = cellAt(host, release);
  host.screenClick?.activate(
    mouseEvent(host, press, "press", 0, first.col, first.row),
    mouseEvent(host, release, "release", 0, last.col, last.row),
  );
}

export function fileModifier(event: MouseEvent | KeyboardEvent): boolean {
  return isMacPlatform() ? event.metaKey && !event.ctrlKey : event.ctrlKey || event.metaKey;
}

export function pressedFile(
  host: PointerHost,
  selection: Selection,
  links: LinkHover,
  event: MouseEvent,
  verified: boolean,
): readonly Link[] | null {
  if (!host.fileLinks || event.button !== 0 || !fileModifier(event)) return null;
  return links.fileAt(pointAt(host, selection, event), verified);
}

export function releasedOnFile(
  host: PointerHost,
  selection: Selection,
  links: LinkHover,
  event: MouseEvent,
  pressed: readonly Link[],
): boolean {
  if (event.button !== 0 || !fileModifier(event)) return false;
  const rect = host.canvas.getBoundingClientRect();
  if (
    event.clientX < rect.left ||
    event.clientX >= rect.right ||
    event.clientY < rect.top ||
    event.clientY >= rect.bottom
  )
    return false;
  return links.openFile(pointAt(host, selection, event), pressed);
}

/** Double-click word selection: select the entire span when over a URL / path (Ghostty Surface double-click rule, SIGO-192), otherwise by word. */
export function selectWord(host: PointerHost, selection: Selection, point: CellPoint): void {
  const smart = smartRangeAt(host.terminal(), point);
  if (smart)
    selection.set({ row: point.row, col: smart.startCol }, { row: point.row, col: smart.endCol });
  else selection.selectWord(point);
}
