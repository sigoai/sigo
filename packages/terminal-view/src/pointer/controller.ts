// Pointer interaction (SIGO-152): drag selection & copy, context menu, links, mouse reporting, scrollbar.
//
// SelectionManager reuse decision: custom implementation, neither using ghostty-web 0.4.0 SelectionManager nor wrapping an adapter.
// - Its constructor attaches an anonymous mousedown listener on document that dispose cannot remove, plus six anonymous listeners on canvas.
//   Every disposed view would leak a closure referencing the wasm terminal and renderer, leaking continuously as the workbench opens/closes terminals.
// - contextmenu and copy-failure fallback borrow and move the textarea (changing to position: fixed, mutating value, focusing),
//   directly breaking "single hidden textarea tracks cursor cell" (ADR-0013) and SIGO-151 preedit positioning.
// - Local selection must yield when a program enables mouse reporting; it has no toggle and would fight its own document listener in capture phase.
// - Its genuinely useful logic (endpoint coordinates, text extraction, viewport conversion) is under 200 lines; the renderer reads selection
//   through only four methods, so a custom selection model matching that shape (`PointerPaint.setSelection`) avoids constructing it.
import type { TerminalModel } from "../model.ts";
import type { TerminalFileAction, TerminalMouseEvent, TerminalViewOptions } from "../view-api.ts";
import type { CellPoint } from "./cells.ts";
import { ContextMenuPrep } from "./context-menu.ts";
import { LinkHover } from "./link-hover.ts";
import type { ViewportLink } from "./link-hover.ts";
import type { Link } from "./links.ts";
import { mouseModes, reportsMouse } from "./mouse-report.ts";
import type { MouseReport } from "./mouse-report.ts";
import type { PointerPaint } from "./paint.ts";
import { isMacPlatform } from "./platform.ts";
import { offsetForDrag, offsetForTrackClick, onThumb, scrollbarGeometry } from "./scrollbar.ts";
import type { ScrollbarGeometry } from "./scrollbar.ts";
import { Selection } from "./selection.ts";
import type { ViewportSelection } from "./selection.ts";
import { smartRangeAt } from "./smart-word.ts";

export interface PointerHost {
  readonly root: HTMLElement;
  /** Rendered screen element (CanvasRenderer canvas or external renderer container): used only for pointer events and coordinate conversion. */
  readonly canvas: HTMLElement;
  /** Single focusable element for the input layer. */
  readonly input: HTMLElement;
  inputComposing(): boolean;
  /** Hide the engine scrollbar when the host provides a unified native scroll region (SIGO-195). */
  readonly externalScroll?: boolean;
  /** Paint surface: destination for cell metrics, selection, and hovered link (CanvasRenderer or external renderer adapter). */
  readonly paint: PointerPaint;
  readonly fileLinks?: TerminalFileAction | undefined;
  terminal(): TerminalModel;
  historyScrollbackLength(): number;
  offset(): number;
  /** Sub-line scroll (SIGO-192): fractional rows scrolled further up above `offset` (0 <= fraction < 1); the screen shifts down by this amount. */
  fraction(): number;
  setOffset(offset: number): void;
  rows(): number;
  cols(): number;
  focusInput(): void;
  /** Reposition the textarea to the cursor cell. */
  placeCaret(): void;
  requestRender(): void;
  emitSelection(text: string): void;
  /** Mouse report, treated as user input: semantic event (SIGO-186); bytes are encoded by the host per the program's requested reporting format. */
  emitMouse(event: TerminalMouseEvent): void;
  readonly screenClick?: TerminalViewOptions["screenClick"];
}

type Drag =
  | {
      readonly kind: "select";
      /** Whether a selection existed before pointer down: determines whether a click-clear emits an empty selection event. */
      readonly hadSelection: boolean;
      readonly file: readonly Link[] | null;
      readonly activation?: MouseEvent;
      moved: boolean;
    }
  | { readonly kind: "file"; readonly file: readonly Link[]; moved: boolean }
  | { readonly kind: "report"; readonly button: number }
  | { readonly kind: "activate"; readonly press: MouseEvent; moved: boolean }
  | {
      readonly kind: "scrollbar";
      readonly geometry: ScrollbarGeometry;
      readonly startY: number;
      readonly startOffset: number;
    };

/** Clamp a pixel offset inside cell `index` (matching coordinates computed from cell index). */
function withinCell(offset: number, cell: number, index: number): number {
  return Math.min(Math.max(offset, index * cell), (index + 1) * cell - 0.001);
}

/** Local report button code -> semantic event button (3 = motion with no button pressed). */
const MOUSE_BUTTONS: Readonly<Record<number, TerminalMouseEvent["button"]>> = {
  0: "left",
  1: "middle",
  2: "right",
  64: "wheelUp",
  65: "wheelDown",
};

// Maximum wheel reports per scroll gesture when converting wheel events to mouse reports (matches arrow-key cap in full-screen apps).
const MAX_WHEEL_REPORTS = 5;
// Interval for scrolling one line when drag-selecting past the top or bottom edge.
const AUTO_SCROLL_INTERVAL_MS = 50;

export class PointerController {
  readonly #host: PointerHost;
  readonly #selection: Selection;
  readonly #menu: ContextMenuPrep;
  readonly #links: LinkHover;
  #drag: Drag | null = null;
  #pointerInside = false;
  #lastHover: MouseEvent | null = null;
  #scrollbarShown = false;
  #autoScroll: { timer: ReturnType<typeof setInterval>; direction: -1 | 1 } | null = null;

  constructor(host: PointerHost) {
    this.#host = host;
    this.#selection = new Selection({
      terminal: () => host.terminal(),
      offset: () => host.offset(),
      rows: () => host.rows(),
      cols: () => host.cols(),
    });
    // The renderer only calls hasSelection / getSelectionCoords / getDirtySelectionRows / clearDirtySelectionRows.
    host.paint.setSelection(this.#selection.renderTarget);
    this.#links = new LinkHover({
      root: host.root,
      paint: host.paint,
      fileLinks: host.fileLinks,
      terminal: () => host.terminal(),
      offset: () => host.offset(),
      requestRender: () => host.requestRender(),
    });
    this.#menu = new ContextMenuPrep({
      root: host.root,
      input: host.input,
      restoreCaret: () => host.placeCaret(),
    });
    host.canvas.addEventListener("mousedown", this.#onMouseDown);
    host.canvas.addEventListener("mousemove", this.#onHover);
    host.root.addEventListener("contextmenu", this.#onContextMenu);
    host.root.addEventListener("mouseenter", this.#onEnter);
    host.root.addEventListener("mouseleave", this.#onLeave);
    host.input.addEventListener("copy", this.#onCopy);
    if (host.fileLinks) {
      const window = host.root.ownerDocument.defaultView;
      window?.addEventListener("keydown", this.#onModifier, true);
      window?.addEventListener("keyup", this.#onModifier, true);
      window?.addEventListener("blur", this.#onBlur);
    }
  }

  /** During context menu preparation the textarea stays at the pointer; the view should not move it to the cursor cell. */
  get holdsCaret(): boolean {
    return this.#menu.active;
  }

  getSelection(): string {
    return this.#selection.text();
  }

  clearSelection(): void {
    if (!this.#selection.hasSelection()) return;
    this.#selection.clear();
    this.#host.requestRender();
    this.#host.emitSelection("");
  }

  /** Whether this wheel event will be converted to a mouse report (program enabled reporting and Shift is not held). */
  reportsWheel(event: WheelEvent): boolean {
    return !event.shiftKey && this.#reporting();
  }

  /** Report converted integer line count, negative for up. */
  reportWheel(event: WheelEvent, lines: number): void {
    const button = lines < 0 ? 64 : 65;
    for (let index = 0; index < Math.min(Math.abs(lines), MAX_WHEEL_REPORTS); index++) {
      this.#report(event, "press", button);
    }
  }

  /**
   * Queried once per frame for the scrollbar: shown when scrollback exists, not in an alternate screen app,
   * and the pointer is over the view, scrolled back, or dragging. When transitioning from shown to hidden,
   * cells covered by the vertical bar need a full frame repaint (`repaint`).
   */
  scrollbarFrame(): { opacity: number; repaint: boolean } {
    const shown =
      this.#host.historyScrollbackLength() > 0 &&
      !this.#host.externalScroll &&
      (this.#pointerInside || this.#host.offset() > 0 || this.#drag?.kind === "scrollbar");
    const repaint = this.#scrollbarShown && !shown;
    this.#scrollbarShown = shown;
    return { opacity: shown ? 1 : 0, repaint };
  }

  /** Pointer state for the external renderer (SIGO-185): selection and hovered link in viewport coordinates. */
  layers(): { selection: ViewportSelection | null; link: ViewportLink | null } {
    return {
      selection: this.#selection.renderTarget.getSelectionCoords(),
      link: this.#links.hovered,
    };
  }

  /** A new terminal frame can replace text even with a stationary pointer. */
  refresh(): void {
    const position = this.#lastHover;
    if (position && this.#links.trackingFile)
      this.#links.hoverAt(this.#pointAt(position), true, !position.shiftKey && this.#reporting());
  }

  /** Hovered link position is invalidated after viewport scroll; recompute on next pointer move. */
  onScroll(): void {
    this.#clearHover();
  }

  /** Terminal state was rebuilt or resized: old coordinates are no longer valid. */
  reset(): void {
    this.clearSelection();
    this.#clearHover();
  }

  dispose(): void {
    this.#endDrag();
    this.#menu.dispose();
    this.#host.canvas.removeEventListener("mousedown", this.#onMouseDown);
    this.#host.canvas.removeEventListener("mousemove", this.#onHover);
    this.#host.root.removeEventListener("contextmenu", this.#onContextMenu);
    this.#host.root.removeEventListener("mouseenter", this.#onEnter);
    this.#host.root.removeEventListener("mouseleave", this.#onLeave);
    this.#host.input.removeEventListener("copy", this.#onCopy);
    const window = this.#host.root.ownerDocument.defaultView;
    window?.removeEventListener("keydown", this.#onModifier, true);
    window?.removeEventListener("keyup", this.#onModifier, true);
    window?.removeEventListener("blur", this.#onBlur);
    this.#lastHover = null;
    this.#links.dispose();
  }

  /** Viewport cell under the pointer (during sub-line scroll the screen shifts down by `fraction` rows, exposing row -1 at the top). */
  #cellAt(event: MouseEvent): { col: number; row: number } {
    const { x, y } = this.#position(event);
    const top = this.#host.fraction() > 0 ? -1 : 0;
    return {
      col: Math.max(0, Math.min(this.#host.cols() - 1, Math.floor(x))),
      row: Math.max(top, Math.min(this.#host.rows() - 1, Math.floor(y))),
    };
  }

  /** Pointer position in the viewport measured in cells (with sub-cell fraction; unclamped). */
  #position(event: MouseEvent): { x: number; y: number } {
    const rect = this.#host.canvas.getBoundingClientRect();
    // Derive cell from the actual display rect so selection, links, and mouse reports still hit the same cell when the viewer is uniformly scaled (SIGO-195).
    return {
      x: ((event.clientX - rect.left) / rect.width) * this.#host.cols(),
      y: ((event.clientY - rect.top) / rect.height) * this.#host.rows() - this.#host.fraction(),
    };
  }

  #pointAt(event: MouseEvent): CellPoint {
    const { col, row } = this.#cellAt(event);
    return this.#selection.toAbsolute(row, col);
  }

  #reporting(): boolean {
    return mouseModes(this.#host.terminal()).tracking !== "off";
  }

  #report(event: MouseEvent, action: MouseReport["action"], button: number) {
    const modes = mouseModes(this.#host.terminal());
    if (!reportsMouse(modes, action, button)) return;
    const { col, row } = this.#cellAt(event);
    this.#host.emitMouse(this.#mouseEvent(event, action, button, col, row));
  }

  /**
   * Semantic event for the same report (SIGO-186): CSS pixel position within the grid (clamped to the grid to match
   * cell coordinates) and cell dimensions. Modifiers match local encoding, reporting only Alt and Ctrl
   * (Shift is reserved to bypass reporting and use local selection).
   */
  #mouseEvent(
    event: MouseEvent,
    action: MouseReport["action"],
    button: number,
    col: number,
    row: number,
  ): TerminalMouseEvent {
    const point = this.#position(event);
    const { width, height } = this.#host.paint.getMetrics();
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

  #scrollbarAt(event: MouseEvent): ScrollbarGeometry | null {
    if (!this.#scrollbarShown) return null;
    const rect = this.#host.canvas.getBoundingClientRect();
    const geometry = scrollbarGeometry(
      rect.width,
      rect.height,
      this.#host.rows(),
      this.#host.historyScrollbackLength(),
      this.#host.offset(),
    );
    return event.clientX - rect.left >= geometry.hitLeft ? geometry : null;
  }

  #activationEvent(event: MouseEvent): boolean {
    return (
      event.button === 0 && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
    );
  }

  #activateAt(press: MouseEvent, release: MouseEvent): void {
    if (!this.#activationEvent(release)) return;
    const rect = this.#host.canvas.getBoundingClientRect();
    if (
      release.clientX < rect.left ||
      release.clientX >= rect.right ||
      release.clientY < rect.top ||
      release.clientY >= rect.bottom
    )
      return;
    const first = this.#cellAt(press);
    const last = this.#cellAt(release);
    this.#host.screenClick?.activate(
      this.#mouseEvent(press, "press", 0, first.col, first.row),
      this.#mouseEvent(release, "release", 0, last.col, last.row),
    );
  }

  #onMouseDown = (event: MouseEvent) => {
    const scrollbar = event.button === 0 ? this.#scrollbarAt(event) : null;
    if (scrollbar) {
      event.preventDefault();
      const y = event.clientY - this.#host.canvas.getBoundingClientRect().top;
      if (!onThumb(scrollbar, y)) this.#host.setOffset(offsetForTrackClick(scrollbar, y));
      this.#startDrag({
        kind: "scrollbar",
        geometry: scrollbar,
        startY: event.clientY,
        startOffset: this.#host.offset(),
      });
      return;
    }
    const pending = this.#host.screenClick?.pending();
    const activate = pending && event.detail === 1 && this.#activationEvent(event);
    if (!event.shiftKey && event.button <= 2 && this.#reporting()) {
      const file = this.#pressedFile(event, true);
      if (file) {
        this.#startDrag({ kind: "file", file, moved: false });
        return;
      }
      // Program took over the mouse: skip local selection; default behavior is prevented by the view root and focus still lands on the textarea.
      event.preventDefault();
      if (pending) {
        if (activate) this.#startDrag({ kind: "activate", press: event, moved: false });
        return;
      }
      this.#report(event, "press", event.button);
      this.#startDrag({ kind: "report", button: event.button });
      return;
    }
    const mac = isMacPlatform();
    // On macOS, Ctrl + left-click is right-click: the browser will show a native context menu, so prepare for it here without opening links or starting selection.
    if (event.button === 2 || (mac && event.button === 0 && event.ctrlKey)) {
      this.#menu.prepare(event, this.#selection.text());
      return;
    }
    if (event.button !== 0) return;
    const point = this.#pointAt(event);
    const file = this.#pressedFile(event, false);
    if (!file && (event.metaKey || (!mac && event.ctrlKey)) && this.#links.openUrl(point)) return;
    const hadSelection = this.#selection.text() !== "";
    if (event.detail === 2) this.#selectWord(point);
    else if (event.detail >= 3) this.#selection.selectLine(point.row);
    else if (event.shiftKey && this.#selection.hasSelection()) this.#selection.extendTo(point);
    else this.#selection.set(point, point);
    this.#host.requestRender();
    this.#startDrag({
      kind: "select",
      hadSelection,
      file,
      ...(activate && !file && { activation: event }),
      moved: event.detail >= 2 || event.shiftKey,
    });
  };

  #fileModifier(event: MouseEvent | KeyboardEvent): boolean {
    return isMacPlatform() ? event.metaKey && !event.ctrlKey : event.ctrlKey || event.metaKey;
  }

  #pressedFile(event: MouseEvent, verified: boolean): readonly Link[] | null {
    if (!this.#host.fileLinks || event.button !== 0 || !this.#fileModifier(event)) return null;
    return this.#links.fileAt(this.#pointAt(event), verified);
  }

  #releasedOnFile(event: MouseEvent, pressed: readonly Link[]): boolean {
    if (event.button !== 0 || !this.#fileModifier(event)) return false;
    const rect = this.#host.canvas.getBoundingClientRect();
    if (
      event.clientX < rect.left ||
      event.clientX >= rect.right ||
      event.clientY < rect.top ||
      event.clientY >= rect.bottom
    )
      return false;
    return this.#links.openFile(this.#pointAt(event), pressed);
  }

  /** Double-click word selection: select the entire span when over a URL / path (Ghostty Surface double-click rule, SIGO-192), otherwise by word. */
  #selectWord(point: CellPoint) {
    const smart = smartRangeAt(this.#host.terminal(), point);
    if (smart)
      this.#selection.set(
        { row: point.row, col: smart.startCol },
        { row: point.row, col: smart.endCol },
      );
    else this.#selection.selectWord(point);
  }

  #startDrag(drag: Drag) {
    this.#endDrag();
    this.#drag = drag;
    const doc = this.#host.root.ownerDocument;
    doc.addEventListener("mousemove", this.#onDragMove);
    doc.addEventListener("mouseup", this.#onDragEnd);
  }

  #endDrag() {
    this.#stopAutoScroll();
    if (!this.#drag) return;
    this.#drag = null;
    const doc = this.#host.root.ownerDocument;
    doc.removeEventListener("mousemove", this.#onDragMove);
    doc.removeEventListener("mouseup", this.#onDragEnd);
  }

  #onHover = (event: MouseEvent) => {
    if (this.#drag || event.buttons !== 0) return;
    if (this.#host.fileLinks) this.#lastHover = event;
    const reporting = !event.shiftKey && this.#reporting();
    const ownsFileHover = this.#links.hoverAt(
      this.#pointAt(event),
      this.#fileModifier(event),
      reporting,
    );
    if (reporting && !ownsFileHover) this.#report(event, "move", 3);
  };

  #onModifier = (event: KeyboardEvent) => {
    const position = this.#lastHover;
    const relevantKey = event.key === "Meta" || (!isMacPlatform() && event.key === "Control");
    if (!position || !relevantKey) return;
    const active = this.#fileModifier(event);
    if (this.#drag) {
      if (!active) this.#links.reset();
      return;
    }
    this.#links.hoverAt(this.#pointAt(position), active, !position.shiftKey && this.#reporting());
  };

  #clearHover = () => {
    this.#lastHover = null;
    this.#links.reset();
  };

  #onBlur = () => {
    this.#clearHover();
    const drag = this.#drag;
    if (
      drag?.kind === "file" ||
      drag?.kind === "activate" ||
      (drag?.kind === "select" && (drag.file || drag.activation))
    )
      drag.moved = true;
  };

  #onEnter = () => {
    this.#pointerInside = true;
    this.#host.requestRender();
  };

  #onLeave = () => {
    this.#pointerInside = false;
    this.#clearHover();
    this.#host.requestRender();
  };

  #onDragMove = (event: MouseEvent) => {
    const drag = this.#drag;
    if (!drag) return;
    if (drag.kind === "report") {
      this.#report(event, "move", drag.button);
      return;
    }
    if (drag.kind === "scrollbar") {
      this.#host.setOffset(
        offsetForDrag(drag.geometry, drag.startOffset, event.clientY - drag.startY),
      );
      return;
    }
    drag.moved = true;
    if (drag.kind === "file" || drag.kind === "activate") return;
    this.#selection.extendTo(this.#pointAt(event));
    this.#host.requestRender();
    const rect = this.#host.canvas.getBoundingClientRect();
    if (event.clientY < rect.top) this.#startAutoScroll(-1);
    else if (event.clientY > rect.bottom) this.#startAutoScroll(1);
    else this.#stopAutoScroll();
  };

  /** Drag selection past an edge: scroll line-by-line in that direction with selection extending to the first or last viewport row. -1 is up (older history). */
  #startAutoScroll(direction: -1 | 1) {
    if (this.#autoScroll?.direction === direction) return;
    this.#stopAutoScroll();
    const timer = setInterval(() => {
      const host = this.#host;
      host.setOffset(host.offset() - direction);
      const edge =
        direction < 0
          ? this.#selection.toAbsolute(0, 0)
          : this.#selection.toAbsolute(host.rows() - 1, host.cols() - 1);
      this.#selection.extendTo(edge);
      host.requestRender();
    }, AUTO_SCROLL_INTERVAL_MS);
    this.#autoScroll = { timer, direction };
  }

  #stopAutoScroll() {
    if (!this.#autoScroll) return;
    clearInterval(this.#autoScroll.timer);
    this.#autoScroll = null;
  }

  #onDragEnd = (event: MouseEvent) => {
    const drag = this.#drag;
    if (!drag) return;
    this.#endDrag();
    if (drag.kind === "report") {
      this.#report(event, "release", drag.button);
      return;
    }
    if (drag.kind === "activate") {
      if (!drag.moved) this.#activateAt(drag.press, event);
      return;
    }
    if (drag.kind === "scrollbar") {
      this.#host.requestRender();
      return;
    }
    if (!drag.moved && drag.file && this.#releasedOnFile(event, drag.file)) {
      this.clearSelection();
      return;
    }
    if (drag.kind === "file") return;
    if (!drag.moved) {
      if (drag.activation) this.#activateAt(drag.activation, event);
      // Single click: clear selection without leaving a single-cell highlight.
      this.#selection.clear();
      this.#host.requestRender();
      if (drag.hadSelection) this.#host.emitSelection("");
      return;
    }
    const text = this.#selection.text();
    this.#host.emitSelection(text);
  };

  #onContextMenu = (event: MouseEvent) => {
    if (!event.shiftKey && this.#reporting()) {
      // Right-click was already forwarded to the program as a mouse report.
      event.preventDefault();
      return;
    }
    // Prepare here for triggers that did not go through mousedown first, such as the keyboard menu key.
    if (!this.#menu.active) this.#menu.prepare(event, this.#selection.text());
  };

  #onCopy = (event: ClipboardEvent) => {
    if (this.#host.inputComposing()) return;
    const text = this.#selection.text();
    if (!text || !event.clipboardData) return;
    event.clipboardData.setData("text/plain", text);
    event.preventDefault();
  };
}
