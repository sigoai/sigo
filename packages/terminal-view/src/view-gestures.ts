// Local gestures on the view root element (SIGO-152 / SIGO-192): clicks always focus the single input element; wheel scrolls
// history when the program does not capture the mouse and is not in alternate screen (pixel-direct or line/page easing), or sends arrow keys in alternate-screen programs.
import type { PointerController } from "./pointer/controller.ts";
import type { TerminalHistoryScrollBlock } from "./view-api.ts";
import type { ScrollPosition } from "./view-scroll.ts";
import { WheelLines, wheelArrowCount } from "./wheel.ts";

export interface GestureHost {
  readonly pointer: PointerController;
  readonly scroll: ScrollPosition;
  cellHeight(): number;
  rows(): number;
  focusInput(): void;
  historyScrollBlocked(): TerminalHistoryScrollBlock | undefined;
  wheelArrow(code: "ArrowUp" | "ArrowDown"): void;
  /** Host provides a unified native scroll area (SIGO-195): history wheel and scrollbar belong to host; keep only program mouse reporting and alternate-screen arrow keys here. */
  externalScroll: boolean;
}

export class ViewGestures {
  readonly #root: HTMLElement;
  readonly #host: GestureHost;
  readonly #wheel = new WheelLines();

  constructor(root: HTMLElement, host: GestureHost) {
    this.#root = root;
    this.#host = host;
    root.addEventListener("mousedown", this.#onMouseDown);
    root.addEventListener("wheel", this.#onWheel, { passive: false });
  }

  dispose(): void {
    this.#root.removeEventListener("mousedown", this.#onMouseDown);
    this.#root.removeEventListener("wheel", this.#onWheel);
  }

  #onMouseDown = (event: MouseEvent) => {
    // Clicks in the terminal always focus the single input element; prevent default so focus does not land on canvas or page.
    event.preventDefault();
    this.#host.focusInput();
  };

  #onWheel = (event: WheelEvent) => {
    const { pointer, scroll } = this.#host;
    const external = this.#host.externalScroll;
    if (!external) event.preventDefault();
    // Explicitly leave Shift / Ctrl / horizontal gestures to the local viewport (pan, zoom) rather than history scroll or program arrow keys.
    if (
      external &&
      (event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY))
    )
      return;
    const block = this.#host.historyScrollBlocked();
    const reportsMouse = pointer.reportsWheel(event);
    if (reportsMouse || block === "alternate-screen") {
      event.preventDefault();
      const lines = this.#wheel.lines(event, this.#host.cellHeight(), this.#host.rows());
      if (lines === 0) return;
      if (reportsMouse) {
        pointer.reportWheel(event, lines);
        return;
      }
      const code = lines < 0 ? "ArrowUp" : "ArrowDown";
      const count = wheelArrowCount(lines);
      for (let index = 0; index < count; index++) this.#host.wheelArrow(code);
      return;
    }
    if (external) return;
    // Pixel deltas track directly; line or page wheel deltas use easing.
    const pixels = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL;
    const rows =
      event.deltaMode === WheelEvent.DOM_DELTA_LINE
        ? event.deltaY
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
          ? event.deltaY * this.#host.rows()
          : event.deltaY / (this.#host.cellHeight() || 1);
    scroll.scrollBy(-rows, !pixels);
  };
}
