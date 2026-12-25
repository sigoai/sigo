import type { PointerRules } from "@sigo/terminal-engine/bindings";
import { MOUSE_ACTION, type MouseAction, type MouseReport } from "@sigo/terminal-engine/parser";

import type { SelectionUnit, TerminalCell } from "./terminal-selection.ts";

/** Where the pointer is. Outside the screen, the cell is the nearest one. */
export interface PointerPlace extends TerminalCell {
  /** Whole device pixels per cell, from the top left cell of the screen. */
  readonly x: number;
  readonly y: number;
}

export interface CellSize {
  readonly cellWidth: number;
  readonly cellHeight: number;
}

/** What Command or Control with a click opens; both columns belong to it. */
export interface OpenableLink {
  readonly startCol: number;
  readonly endCol: number;
  readonly open: () => void;
}

export interface TerminalPointerOptions {
  /** The scroll container of the terminal. */
  readonly host: HTMLElement;
  readonly mac: boolean;
  readonly rules: Pick<PointerRules, "wheel" | "mouse" | "reset">;
  /** `undefined` while nothing is drawn. */
  readonly place: (clientX: number, clientY: number) => PointerPlace | undefined;
  /** One cell in CSS pixels. */
  readonly cell: () => CellSize;
  readonly selection: {
    press(cell: TerminalCell, unit: SelectionUnit): void;
    extend(cell: TerminalCell): void;
    release(): void;
    clear(): void;
  };
  readonly link: (cell: TerminalCell) => Promise<OpenableLink | undefined>;
  /** The link under the pointer changed. */
  readonly hovered: (link: (OpenableLink & { readonly line: number }) | undefined) => void;
  /** A mouse event for the program. A press is typing: it takes control. */
  readonly report: (report: MouseReport, press: boolean) => void;
  /** Cursor keys that the wheel stands for. */
  readonly send: (bytes: Uint8Array<ArrayBuffer>) => void;
}

const MODS = { shift: 1, control: 2, alt: 4, command: 8 } as const;
/** Ghostty's numbers for `MouseEvent.button`. The back and forward buttons belong to the browser. */
const BUTTONS: readonly number[] = [1, 3, 2];
/** A pause this long ends a trackpad gesture; browsers do not say when the fingers lift. */
const GESTURE_GAP_MS = 150;
/** Firefox scrolls three lines for one notch of a mouse wheel. */
const LINES_PER_NOTCH = 3;
/** How often a drag past the edge scrolls by one line. */
const EDGE_SCROLL_MS = 40;

/** Turns the mouse and the wheel into selection, links and program input, by Desktop's rules. */
export class TerminalPointer {
  readonly #options: TerminalPointerOptions;
  readonly #abort = new AbortController();
  /** What the pressed button does until it is released. */
  #drag: "report" | "select" | "link" | undefined;
  #edge: ReturnType<typeof setInterval> | undefined;
  #lastWheel = Number.NEGATIVE_INFINITY;
  /** The cell whose link is looked up or shown. */
  #hover: string | undefined;

  constructor(options: TerminalPointerOptions) {
    this.#options = options;
    const { host } = options;
    const { signal } = this.#abort;
    const view = host.ownerDocument.defaultView ?? window;
    host.addEventListener("mousedown", (event) => this.#down(event), { signal });
    // A drag goes on outside the terminal, and ends wherever the button is released.
    view.addEventListener("mousemove", (event) => this.#dragged(event), { signal });
    view.addEventListener("mouseup", (event) => this.#up(event), { signal });
    view.addEventListener("blur", () => this.#cancel(), { signal });
    host.addEventListener("mousemove", (event) => this.#moved(event), { signal });
    host.addEventListener("mouseleave", () => this.#leaveLink(), { signal });
    host.addEventListener("contextmenu", (event) => this.#menu(event), { signal });
    // Before the listener that takes control for a click.
    host.addEventListener("click", (event) => this.#click(event), { signal, capture: true });
    host.addEventListener("wheel", (event) => this.#wheel(event), { signal, passive: false });
  }

  dispose(): void {
    this.#abort.abort();
    this.#cancel();
  }

  #down(event: MouseEvent): void {
    const button = BUTTONS[event.button];
    if (button === undefined || this.#drag || this.#onScrollbar(event)) return;
    const place = this.#place(event);
    if (!place) return;
    const { mac, selection } = this.#options;
    if (this.#report(MOUSE_ACTION.press, button, event, place)) {
      this.#drag = "report";
      // The program took the click, so a later copy must not repeat the old selection.
      if (event.button === 0) selection.clear();
      // The middle button would start to scroll the page.
      event.preventDefault();
    } else if (event.button !== 0 || (mac && event.ctrlKey)) return;
    else if (this.#opensLinks(event)) this.#drag = "link";
    else {
      this.#drag = "select";
      selection.press(place, selectionUnit(event));
    }
    this.#leaveLink();
  }

  #dragged(event: MouseEvent): void {
    const place = this.#drag && this.#place(event);
    if (!place) return;
    if (this.#drag === "report") this.#report(MOUSE_ACTION.motion, 0, event, place);
    if (this.#drag !== "select") return;
    this.#options.selection.extend(place);
    this.#scrollAtEdge(event);
  }

  #moved(event: MouseEvent): void {
    const place = this.#drag ? undefined : this.#place(event);
    if (!place || this.#report(MOUSE_ACTION.motion, 0, event, place)) return;
    void this.#hoverLink(place);
  }

  #up(event: MouseEvent): void {
    // Another button may still be down.
    if (!this.#drag || event.buttons !== 0) return;
    const drag = this.#drag;
    this.#drag = undefined;
    this.#stopEdge();
    const place = this.#place(event);
    const button = BUTTONS[event.button] ?? 0;
    if (drag === "report" && place) this.#report(MOUSE_ACTION.release, button, event, place);
    if (drag === "select") this.#options.selection.release();
  }

  #cancel(): void {
    if (this.#drag === "select") this.#options.selection.release();
    this.#drag = undefined;
    this.#stopEdge();
    this.#options.rules.reset();
  }

  /** Sends the event to the program if it asked for it. Returns whether the event is the program's. */
  #report(action: MouseAction, button: number, event: MouseEvent, place: PointerPlace): boolean {
    const mods = modifiers(event);
    const routed = this.#options.rules.mouse(action, button, mods);
    if (routed === undefined) return false;
    const { x, y } = place;
    this.#options.report({ action, button: routed, mods, x, y }, action === MOUSE_ACTION.press);
    return true;
  }

  #menu(event: MouseEvent): void {
    // Shift, which keeps the mouse from the program, also gives the browser's menu.
    if (this.#drag === "report") event.preventDefault();
  }

  #click(event: MouseEvent): void {
    if (!this.#opensLinks(event) || event.button !== 0) return;
    const place = this.#place(event);
    // The program got this press.
    if (!place || this.#options.rules.mouse(MOUSE_ACTION.motion, 0, modifiers(event)) !== undefined)
      return;
    // Opening a link is no reason to take control from another device.
    event.stopPropagation();
    void this.#options
      .link(place)
      .then((link) => link?.open())
      .catch(() => undefined);
  }

  async #hoverLink({ line, col }: TerminalCell): Promise<void> {
    const cell = `${line}:${col}`;
    if (cell === this.#hover) return;
    this.#hover = cell;
    const link = await this.#options.link({ line, col }).catch(() => undefined);
    if (this.#hover === cell) this.#options.hovered(link && { ...link, line });
  }

  #leaveLink(): void {
    if (this.#hover === undefined) return;
    this.#hover = undefined;
    this.#options.hovered(undefined);
  }

  #wheel(event: WheelEvent): void {
    // Pinching zooms the page.
    if (event.ctrlKey) return;
    const { host, rules, cell, send } = this.#options;
    const notches = event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL;
    const starts = event.timeStamp - this.#lastWheel > GESTURE_GAP_MS;
    this.#lastWheel = event.timeStamp;
    const { cellWidth, cellHeight } = cell();
    const units = notches ? LINES_PER_NOTCH : 1;
    const outcome = rules.wheel(
      event.deltaX / units,
      event.deltaY / units,
      notches,
      starts,
      modifiers(event),
      cellWidth,
      cellHeight,
    );
    if (outcome.kind === "scroll") {
      // Browsers turn the wheel sideways while Shift is down, but Shift only keeps it from the program.
      if (!event.shiftKey || event.deltaY !== 0) return;
      event.preventDefault();
      host.scrollTop += notches ? event.deltaX * cellHeight : event.deltaX;
      return;
    }
    event.preventDefault();
    if (outcome.kind === "keys") send(outcome.data);
    if (outcome.kind !== "buttons") return;
    const place = this.#place(event);
    if (!place) return;
    const { x, y } = place;
    const mods = modifiers(event);
    for (const button of outcome.data)
      this.#options.report({ action: MOUSE_ACTION.press, button, mods, x, y }, false);
  }

  /** Dragging past the top or the bottom edge selects on through the history. */
  #scrollAtEdge(event: MouseEvent): void {
    const { host, selection, cell } = this.#options;
    const { clientX, clientY } = event;
    const { top, bottom } = host.getBoundingClientRect();
    const direction = clientY < top ? -1 : clientY > bottom ? 1 : 0;
    this.#stopEdge();
    if (direction === 0) return;
    this.#edge = setInterval(() => {
      host.scrollTop += direction * cell().cellHeight;
      const place = this.#options.place(clientX, clientY);
      if (place) selection.extend(place);
    }, EDGE_SCROLL_MS);
  }

  #stopEdge(): void {
    clearInterval(this.#edge);
    this.#edge = undefined;
  }

  #opensLinks(event: MouseEvent): boolean {
    return this.#options.mac ? event.metaKey : event.ctrlKey;
  }

  #place(event: MouseEvent): PointerPlace | undefined {
    return this.#options.place(event.clientX, event.clientY);
  }

  #onScrollbar(event: MouseEvent): boolean {
    const { host } = this.#options;
    const { left, top } = host.getBoundingClientRect();
    return (
      event.clientX - left - host.clientLeft >= host.clientWidth ||
      event.clientY - top - host.clientTop >= host.clientHeight
    );
  }
}

function selectionUnit(event: MouseEvent): SelectionUnit {
  if (event.detail >= 3) return "line";
  if (event.detail === 2) return "word";
  return event.altKey ? "rectangle" : "character";
}

function modifiers(event: MouseEvent): number {
  return (
    (event.shiftKey ? MODS.shift : 0) |
    (event.ctrlKey ? MODS.control : 0) |
    (event.altKey ? MODS.alt : 0) |
    (event.metaKey ? MODS.command : 0)
  );
}
