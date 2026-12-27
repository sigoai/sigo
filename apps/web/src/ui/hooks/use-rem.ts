// oxlint-disable-next-line sigo/state -- The browser owns the root font size.
import { useLayoutEffect, useRef, useSyncExternalStore } from "react";

// How many pixels one rem is. Text follows the browser's font size (design decision 0217), so a list that places its
// rows by number multiplies by this instead of writing pixels.

const DEFAULT_REM = 16;
const listeners = new Set<() => void>();
let current: number | undefined;
let stopWatching: (() => void) | undefined;

function readRem(): number {
  return Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || DEFAULT_REM;
}

/** The browser sends no event when its font size changes, but an element that is one rem wide changes its size. */
function watch(): () => void {
  const probe = document.createElement("div");
  probe.setAttribute("aria-hidden", "true");
  probe.style.cssText = "position:absolute;visibility:hidden;width:1rem;height:0";
  document.body.append(probe);
  const observer = new ResizeObserver(() => {
    const next = readRem();
    if (next === current) return;
    current = next;
    for (const listener of listeners) listener();
  });
  observer.observe(probe);
  return () => {
    observer.disconnect();
    probe.remove();
    current = undefined;
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  stopWatching ??= watch();
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    stopWatching?.();
    stopWatching = undefined;
  };
}

const getSnapshot = () => (current ??= readRem());
const getServerSnapshot = () => DEFAULT_REM;

/** Pixels per rem, kept up to date with the browser's font size. */
export function useRem(): number {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

/** TanStack Virtual keeps the sizes it estimated, so it has to forget them when the rem changes. */
export function useRemeasureOnRem(virtualizer: { readonly measure: () => void }, rem: number) {
  const measured = useRef(rem);
  useLayoutEffect(() => {
    if (measured.current === rem) return;
    measured.current = rem;
    virtualizer.measure();
  }, [virtualizer, rem]);
}
