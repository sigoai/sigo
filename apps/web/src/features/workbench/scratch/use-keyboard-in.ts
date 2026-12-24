import { useEffect, useRef, type RefObject } from "react";

/**
 * Tells whether the keyboard is in an element. A modal dialog over the page, such as the command
 * palette, does not take it away: its commands are for what had the keyboard before.
 */
export function useKeyboardIn(element: RefObject<HTMLElement | null>): () => boolean {
  const inside = useRef(false);
  useEffect(() => {
    const onFocusIn = ({ target }: FocusEvent) => {
      if (!(target instanceof Element)) return;
      if (target.closest('[role="dialog"]:not([aria-modal="false"])')) return;
      inside.current = element.current?.contains(target) ?? false;
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, [element]);
  return () => inside.current && document.activeElement !== document.body;
}
