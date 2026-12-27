import { startTransition, useEffect, useState } from "react";

/** Lines that fill a window before and after the first one that is looked at. */
const LINES_BEFORE = 6;
const LINES_AFTER = 16;
const LINES_PER_STEP = 60;

export interface LineRange {
  readonly from: number;
  readonly to: number;
}

/**
 * A long discussion draws what a person sees first in the first frame, and the rest right after it, in
 * steps that let the page answer. In the end every line is there, so that the page search of the browser
 * finds it and scrolling has nothing left to do.
 */
export function useDrawnLines(count: number, first: number, settled: boolean): LineRange {
  const [reach, setReach] = useState(0);
  const from = Math.max(0, first - LINES_BEFORE - reach);
  const to = first + LINES_AFTER + reach;
  const complete = from === 0 && to >= count;
  useEffect(() => {
    if (reach === Infinity || (complete && !settled)) return;
    // Once all are drawn, a line that comes later is drawn in its first frame.
    startTransition(() => setReach(complete ? Infinity : reach + LINES_PER_STEP));
  }, [reach, complete, settled]);
  return { from, to };
}
