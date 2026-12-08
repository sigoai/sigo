// Pointer test fixture: dispatch mouse events by cell coordinates. Coordinates use cell center, relying only on public cellSize and screen container position.
import type { Mounted } from "./fixture.ts";

export interface MouseOptions {
  button?: number;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  detail?: number;
  /** Held button bitmask; by default includes only the pressed button on mousedown. */
  buttons?: number;
}

/** Attached screen element (container handed to the renderer): pointer events attach here and coordinates map against it. */
export function canvasOf(mounted: Mounted): HTMLElement {
  const screen = mounted.renderer.container;
  if (!screen) throw new Error("View did not attach container to renderer");
  return screen;
}

export function textareaOf(mounted: Mounted): HTMLTextAreaElement {
  const textarea = mounted.host.querySelector("textarea");
  if (!textarea) throw new Error("View has no input textarea");
  return textarea;
}

export interface ClientPoint {
  readonly x: number;
  readonly y: number;
}

/** Viewport coordinates of the cell center. */
export function cellPoint(mounted: Mounted, col: number, row: number): ClientPoint {
  const rect = canvasOf(mounted).getBoundingClientRect();
  const { width, height } = mounted.view.cellSize;
  return { x: rect.left + (col + 0.5) * width, y: rect.top + (row + 0.5) * height };
}

function buttonMask(button: number): number {
  return button === 1 ? 4 : button === 2 ? 2 : 1;
}

export function mouseAt(
  target: EventTarget,
  type: string,
  point: ClientPoint,
  options: MouseOptions = {},
): MouseEvent {
  const button = options.button ?? 0;
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: point.x,
    clientY: point.y,
    button,
    buttons: options.buttons ?? (type === "mousedown" ? buttonMask(button) : 0),
    detail: options.detail ?? 1,
    shiftKey: options.shiftKey ?? false,
    ctrlKey: options.ctrlKey ?? false,
    metaKey: options.metaKey ?? false,
    altKey: options.altKey ?? false,
  });
  target.dispatchEvent(event);
  return event;
}

/** Drag from one cell to another (mousedown, move to target, mouseup). */
export function drag(
  mounted: Mounted,
  from: [number, number],
  to: [number, number],
  options: MouseOptions = {},
): void {
  const canvas = canvasOf(mounted);
  const start = cellPoint(mounted, ...from);
  const end = cellPoint(mounted, ...to);
  mouseAt(canvas, "mousedown", start, options);
  mouseAt(canvas, "mousemove", end, { buttons: buttonMask(options.button ?? 0), ...options });
  mouseAt(canvas, "mouseup", end, options);
}

export function click(
  mounted: Mounted,
  col: number,
  row: number,
  options: MouseOptions = {},
): void {
  const canvas = canvasOf(mounted);
  const point = cellPoint(mounted, col, row);
  mouseAt(canvas, "mousedown", point, options);
  mouseAt(canvas, "mouseup", point, options);
  mouseAt(canvas, "click", point, options);
}

/** Dispatch copy on the input element and return the text written to clipboard data. */
export function copyFrom(element: HTMLElement): string {
  const clipboardData = new DataTransfer();
  element.dispatchEvent(
    new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData }),
  );
  return clipboardData.getData("text/plain");
}
