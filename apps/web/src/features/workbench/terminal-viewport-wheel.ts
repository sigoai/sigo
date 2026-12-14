// Wheel handling for `TerminalViewport`: Shift pans locally, blocked history scrolls with a wheel,
// and an upward pull at the top sets the at-history-top projection (SIGO-287, SIGO-301).

export interface WheelInput {
  readonly viewport: HTMLElement;
  readonly historyScrollBlocked: boolean;
  readonly lineHeight: number;
}

export interface WheelResult {
  /** New pulled-at-top state when this wheel event changed it. */
  readonly pulledTop?: boolean;
}

function wheelFactor(event: WheelEvent, lineHeight: number, clientHeight: number): number {
  if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) return lineHeight;
  if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) return clientHeight;
  return 1;
}

/** Keep passive wheel gestures on the native viewport while observing, even when a TUI enables mouse reporting. */
export function observingWheel(
  event: WheelEvent,
  input: {
    readonly viewport: HTMLElement;
    readonly ownsGrid: boolean;
    readonly lineHeight: number;
  },
): void {
  if (input.ownsGrid || event.ctrlKey) return;
  event.stopPropagation();
  if (event.shiftKey && input.viewport.scrollWidth > input.viewport.clientWidth) {
    event.preventDefault();
    input.viewport.scrollLeft +=
      (event.deltaX || event.deltaY) *
      wheelFactor(event, input.lineHeight, input.viewport.clientHeight);
  }
}

/** Apply one wheel event; `undefined` leaves the viewport untouched (already handled by the program). */
export function viewportWheel(event: WheelEvent, input: WheelInput): WheelResult | undefined {
  // Never move the local viewport for wheel events already handled by the program. Shift always stays with local panning without switching roles at boundaries.
  if (event.defaultPrevented || event.ctrlKey) return;
  const { viewport } = input;
  let pulledTop: boolean | undefined;
  if (!event.shiftKey && !input.historyScrollBlocked) {
    const pulled =
      event.deltaY < 0 && viewport.scrollTop < 1 ? true : event.deltaY > 0 ? false : undefined;
    if (pulled !== undefined) pulledTop = pulled;
  }
  const factor = wheelFactor(event, input.lineHeight, viewport.clientHeight);
  if (event.shiftKey) {
    event.preventDefault();
    if (input.historyScrollBlocked && viewport.scrollHeight > viewport.clientHeight)
      viewport.scrollTop += event.deltaY * factor;
    else viewport.scrollLeft += (event.deltaX || event.deltaY) * factor;
  } else if (input.historyScrollBlocked && Math.abs(event.deltaY) >= Math.abs(event.deltaX)) {
    event.preventDefault();
  }
  return pulledTop === undefined ? {} : { pulledTop };
}
