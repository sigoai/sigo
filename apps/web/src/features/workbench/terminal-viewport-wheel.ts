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
  const factor =
    event.deltaMode === WheelEvent.DOM_DELTA_LINE
      ? input.lineHeight
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
        ? viewport.clientHeight
        : 1;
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
