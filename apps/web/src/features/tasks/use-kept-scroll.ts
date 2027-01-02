import { useEffect, useEffectEvent, type RefObject } from "react";

import { TAKES_OVER } from "./comment-place.ts";

const KEPT_PLACES = 100;
/** How long a page may take to load what it is scrolled to. */
const SETTLE_MS = 3_000;

/** How far each page was scrolled, for as long as the window lives. The one that moved last is the last. */
const places = new Map<string, number>();

function keep(key: string, top: number): void {
  places.delete(key);
  places.set(key, top);
  const [oldest] = places.keys();
  if (places.size > KEPT_PLACES && oldest !== undefined) places.delete(oldest);
}

/**
 * Opens a page where it was left. Its content can still be on its way, so the place is taken again when the page changes
 * its height, until the person does anything. Reaching it is not the end: a text that becomes an editor is gone for a
 * moment, and the browser scrolls a page that is too short back to its top.
 */
export function useKeptScroll(
  ref: RefObject<HTMLElement | null>,
  /** Names the page. It is asked again when the page scrolls: the router can draw a page before its history entry. */
  name: () => string | undefined,
): void {
  const readName = useEffectEvent(name);
  useEffect(() => {
    const scroller = ref.current;
    if (!scroller) return;
    const opened = readName();
    const target = (opened !== undefined && places.get(opened)) || 0;
    let isSettling = target > 0;
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(place);
    const timer = setTimeout(settle, SETTLE_MS);

    function settle() {
      isSettling = false;
      observer?.disconnect();
      clearTimeout(timer);
      for (const type of TAKES_OVER) window.removeEventListener(type, settle, true);
    }
    function place() {
      if (isSettling && scroller) scroller.scrollTop = target;
    }
    const onScroll = () => {
      if (isSettling) return;
      const current = readName();
      if (current !== undefined) keep(current, scroller.scrollTop);
    };

    scroller.addEventListener("scroll", onScroll, { passive: true });
    if (isSettling) {
      for (const type of TAKES_OVER)
        window.addEventListener(type, settle, { capture: true, passive: true });
      for (const content of scroller.children) observer?.observe(content);
      place();
    } else settle();
    return () => {
      settle();
      scroller.removeEventListener("scroll", onScroll);
    };
  }, [ref]);
}
