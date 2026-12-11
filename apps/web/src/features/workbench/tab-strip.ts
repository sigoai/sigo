import { useEffect, type RefObject } from "react";

// Title-bar tab strip overflow (decision 0084): the strip scrolls without a scrollbar, an edge fades while tabs
// hide past it (`data-overflow-start` / `data-overflow-end`, styled by `.tab-strip`), and the selected tab stays in view.

export interface StripMetrics {
  scrollLeft: number;
  clientWidth: number;
  scrollWidth: number;
}

/** Which edges of the strip have tabs hidden past them; 1px of slack absorbs fractional scroll positions. */
export function hiddenEdges({ scrollLeft, clientWidth, scrollWidth }: StripMetrics) {
  return { start: scrollLeft > 1, end: scrollLeft + clientWidth < scrollWidth - 1 };
}

/**
 * The scrollLeft that brings an item spanning `left`..`left + width` inside the strip with `inset` to spare at
 * each edge, or undefined when it already is. An item wider than the strip shows its start.
 */
export function revealScrollLeft(
  { scrollLeft, clientWidth }: Pick<StripMetrics, "scrollLeft" | "clientWidth">,
  left: number,
  width: number,
  inset: number,
): number | undefined {
  if (left - inset < scrollLeft) return left - inset;
  if (left + width + inset > scrollLeft + clientWidth) return left + width + inset - clientWidth;
  return undefined;
}

/** Mirrors which edges of the strip hide tabs onto its `data-overflow-start` / `data-overflow-end` attributes. */
export function useStripEdges(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const strip = ref.current;
    if (!strip) return;
    const update = () => {
      const edges = hiddenEdges(strip);
      strip.toggleAttribute("data-overflow-start", edges.start);
      strip.toggleAttribute("data-overflow-end", edges.end);
    };
    // Once the strip is full a tab can resize without the strip resizing, so watch every tab as tabs come and go.
    const sizes = new ResizeObserver(update);
    const watchTabs = () => {
      sizes.disconnect();
      sizes.observe(strip);
      for (const tab of strip.children) sizes.observe(tab);
    };
    const tabs = new MutationObserver(watchTabs);
    watchTabs();
    tabs.observe(strip, { childList: true });
    strip.addEventListener("scroll", update, { passive: true });
    return () => {
      sizes.disconnect();
      tabs.disconnect();
      strip.removeEventListener("scroll", update);
    };
  }, [ref]);
}

/** Scrolls the strip holding `item` so the item sits clear of the edge fades (the strip's `scroll-padding-inline`). */
export function revealInStrip(item: HTMLElement) {
  const strip = item.closest<HTMLElement>('[role="tablist"]');
  if (!strip) return;
  const inset = Number.parseFloat(getComputedStyle(strip).scrollPaddingInlineStart) || 0;
  const left = revealScrollLeft(strip, item.offsetLeft, item.offsetWidth, inset);
  if (left !== undefined) strip.scrollLeft = left;
}
