// Interaction layer acceptance fixtures (SIGO-185): dispatch pointer and IME events on a pane and inspect screenshots cell by cell.
// Coordinates convert solely via public cellSize and the presented screen element's bounds, matching terminal-view's pointer test fixtures.
/// <reference types="@vitest/browser-playwright" />
// ^ Include provider types so cdp() carries Playwright CDPSession's send signature.
import { cdp, server } from "vitest/browser";

import { nextFrames } from "./panes.ts";
import type { Pane, Pixels } from "./panes.ts";

export type Rgb = readonly [number, number, number];

/** Presented screen element inside the view (container holding the canvas): receives pointer events. */
export function screenOf(pane: Pane): HTMLElement {
  const screen = pane.host.querySelector("[data-terminal-view]")?.firstElementChild;
  if (!(screen instanceof HTMLElement)) throw new Error("视图里没有画面元素");
  return screen;
}

export function rootOf(pane: Pane): HTMLElement {
  const root = pane.host.querySelector<HTMLElement>("[data-terminal-view]");
  if (!root) throw new Error("视图里没有根元素");
  return root;
}

export interface ClientPoint {
  readonly x: number;
  readonly y: number;
}

/** Viewport coordinates of a cell's center. */
export function cellPoint(pane: Pane, col: number, row: number): ClientPoint {
  const rect = screenOf(pane).getBoundingClientRect();
  const { width, height } = pane.view.cellSize;
  return { x: rect.left + (col + 0.5) * width, y: rect.top + (row + 0.5) * height };
}

export function mouseAt(
  target: EventTarget,
  type: string,
  point: ClientPoint,
  options: { buttons?: number; detail?: number; metaKey?: boolean } = {},
): void {
  target.dispatchEvent(
    new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: point.x,
      clientY: point.y,
      button: 0,
      buttons: options.buttons ?? (type === "mousedown" ? 1 : 0),
      detail: options.detail ?? 1,
      metaKey: options.metaKey ?? false,
    }),
  );
}

/** Drag from one cell to another (mousedown, mousemove, mouseup). */
export function drag(pane: Pane, from: [number, number], to: [number, number]): void {
  mouseAt(screenOf(pane), "mousedown", cellPoint(pane, ...from));
  mouseAt(document, "mousemove", cellPoint(pane, ...to), { buttons: 1 });
  mouseAt(document, "mouseup", cellPoint(pane, ...to));
}

/** Let the view flush pending state, then wait for both sides to finish drawing (new renderer awaits GPU completion). */
export async function settle(...panes: Pane[]): Promise<void> {
  await nextFrames(2);
  for (const pane of panes) await pane.settle();
}

function pixel(image: Pixels, x: number, y: number): Rgb {
  const at = (y * image.width + x) * 4;
  return [image.data[at] ?? 0, image.data[at + 1] ?? 0, image.data[at + 2] ?? 0];
}

export function distance(a: Rgb, b: Rgb): number {
  return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
}

export function hexToRgb(hex: string): Rgb {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

/** All pixels of a cell in the screenshot (screenshot is cropped to the presented element, and cells divide the grid evenly). */
export function cellPixels(
  image: Pixels,
  grid: { cols: number; rows: number },
  col: number,
  row: number,
): Rgb[] {
  const cellWidth = image.width / grid.cols;
  const cellHeight = image.height / grid.rows;
  const x0 = Math.round(col * cellWidth);
  const y0 = Math.round(row * cellHeight);
  const x1 = Math.round((col + 1) * cellWidth);
  const y1 = Math.round((row + 1) * cellHeight);
  const pixels: Rgb[] = [];
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) pixels.push(pixel(image, x, y));
  return pixels;
}

/** Most frequent pixel color within the cell (background). */
export function ground(pixels: readonly Rgb[]): Rgb {
  const counts = new Map<number, number>();
  let best = 0;
  let bestCount = 0;
  for (const [r, g, b] of pixels) {
    const key = (r << 16) | (g << 8) | b;
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    if (count > bestCount) {
      best = key;
      bestCount = count;
    }
  }
  return [(best >> 16) & 0xff, (best >> 8) & 0xff, best & 0xff];
}

/** Compare backgrounds cell by cell across the screenshot and return cells whose delta exceeds `limit`. */
export function groundOffenders(
  left: Pixels,
  right: Pixels,
  grid: { cols: number; rows: number },
  limit: number,
): string[] {
  const offenders: string[] = [];
  for (let row = 0; row < grid.rows; row++) {
    for (let col = 0; col < grid.cols; col++) {
      const a = ground(cellPixels(left, grid, col, row));
      const b = ground(cellPixels(right, grid, col, row));
      const gap = distance(a, b);
      if (gap > limit) offenders.push(`(${col},${row}) 底色 ${a.join(",")} ≠ ${b.join(",")}`);
    }
  }
  return offenders;
}

/** Pixels along a vertical column (device pixel x in screenshot) brighter than `background` from top to bottom. */
export function columnBrighter(image: Pixels, x: number, background: Rgb, by: number): boolean[] {
  const rows: boolean[] = [];
  for (let y = 0; y < image.height; y++) rows.push(pixel(image, x, y)[0] > background[0] + by);
  return rows;
}

// -- IME: Chromium uses real CDP composition; WebKit dispatches synthetic events in Safari's order (matching terminal-view fixtures).

export const isChromium: boolean = server.browser === "chromium";

function focusedInput(): HTMLElement {
  const target = document.activeElement;
  if (!(target instanceof HTMLElement)) throw new Error("没有聚焦的输入元素");
  return target;
}

function dispatchComposition(type: string, data: string) {
  focusedInput().dispatchEvent(new CompositionEvent(type, { bubbles: true, data }));
}

function dispatchInput(inputType: string, data: string | null, isComposing: boolean) {
  focusedInput().dispatchEvent(
    new InputEvent("input", { bubbles: true, composed: true, inputType, data, isComposing }),
  );
}

function dispatchKey(key: string, keyCode: number, isComposing: boolean) {
  focusedInput().dispatchEvent(
    new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key,
      code: key === "Process" ? "KeyN" : key,
      keyCode,
      isComposing,
    }),
  );
}

let composing = false;

export async function compose(text: string): Promise<void> {
  if (isChromium) {
    await cdp().send("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
    return;
  }
  dispatchKey("Process", 229, composing);
  if (!composing) {
    composing = true;
    dispatchComposition("compositionstart", "");
  }
  dispatchComposition("compositionupdate", text);
  dispatchInput("insertCompositionText", text, true);
}

/** Commit composed text; on WebKit, Enter keydown arrives after compositionend (keyCode 229, isComposing=false). */
export async function commit(text: string): Promise<void> {
  if (isChromium) {
    await cdp().send("Input.insertText", { text });
    return;
  }
  dispatchComposition("compositionupdate", text);
  dispatchInput("insertCompositionText", text, true);
  composing = false;
  dispatchComposition("compositionend", text);
  dispatchKey("Enter", 229, false);
}

export function resetIme(): void {
  composing = false;
}
