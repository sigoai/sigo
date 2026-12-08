// Wheel: convert various deltaModes to whole lines, and translate to arrow keys in alternate-screen programs.

// There is no universal pixel-per-line standard: DOM_DELTA_PIXEL divides by cell height, LINE is already lines, PAGE is one screen.
const WHEEL_LINE_PIXELS = 33;
// Maximum number of arrow keys emitted per wheel event.
const MAX_WHEEL_ARROWS = 5;

/** Accumulate fractional scroll deltas and return whole lines reached on each call; negative means up. */
export class WheelLines {
  #remainder = 0;

  lines(event: WheelEvent, cellHeight: number, rows: number): number {
    let lines: number;
    if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) lines = event.deltaY;
    else if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) lines = event.deltaY * rows;
    else lines = event.deltaY / (cellHeight || WHEEL_LINE_PIXELS);
    lines += this.#remainder;
    const whole = Math.trunc(lines);
    this.#remainder = lines - whole;
    return whole;
  }
}

export function wheelArrowCount(lines: number): number {
  return Math.min(Math.abs(lines), MAX_WHEEL_ARROWS);
}
