import { useLayoutEffect, useState, type RefObject } from "react";

type Placement = { compact: boolean; bottom: number };

function safePlacement(viewport: HTMLElement, card: HTMLElement): Placement | undefined {
  const caret = viewport.querySelector("textarea");
  if (!caret) return undefined;
  const bounds = viewport.getBoundingClientRect();
  const input = caret.getBoundingClientRect();
  const shell = card.offsetParent?.getBoundingClientRect();
  if (!shell || bounds.height === 0) return undefined;
  // The textarea follows the actual VT cursor, even when the application hides it.
  const style = getComputedStyle(card);
  const surface = card.querySelector("[data-explainer-corner-surface]");
  const padding = surface ? getComputedStyle(surface) : style;
  const gap = Number.parseFloat(style.insetInlineEnd) || 0;
  const details = card.querySelector<HTMLElement>("[data-explainer-corner-details]");
  const preview = card.querySelector<HTMLElement>("[data-explainer-corner-preview]");
  if (!details || !preview) return undefined;
  const compact =
    details.offsetHeight +
    Number.parseFloat(padding.paddingTop) +
    Number.parseFloat(padding.paddingBottom);
  const full = compact + preview.offsetHeight + (Number.parseFloat(padding.rowGap) || 0);
  const above = Math.min(bounds.bottom, input.top) - shell.top - gap * 2;
  const below = shell.bottom - Math.max(bounds.top, input.bottom) - gap * 2;
  if (below >= full) return { compact: false, bottom: gap };
  if (above >= full) return { compact: false, bottom: Math.ceil(shell.bottom - input.top + gap) };
  if (below >= compact) return { compact: true, bottom: gap };
  if (above >= compact) return { compact: true, bottom: Math.ceil(shell.bottom - input.top + gap) };
  return undefined;
}

export function useExplainerCornerPlacement(
  viewport: RefObject<HTMLElement | null>,
  card: RefObject<HTMLElement | null>,
) {
  const [placement, setPlacement] = useState<Placement>();
  useLayoutEffect(() => {
    const element = viewport.current;
    const overlay = card.current;
    if (!element || !overlay) return;
    function measure() {
      if (!element || !overlay) return;
      const next = safePlacement(element, overlay);
      setPlacement((last) =>
        last?.compact === next?.compact && last?.bottom === next?.bottom ? last : next,
      );
    }
    const resize = new ResizeObserver(measure);
    resize.observe(element);
    resize.observe(overlay);
    const mutation = new MutationObserver(measure);
    mutation.observe(element, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style"],
    });
    element.addEventListener("scroll", measure);
    measure();
    return () => {
      resize.disconnect();
      mutation.disconnect();
      element.removeEventListener("scroll", measure);
    };
  }, [viewport, card]);
  return placement;
}
