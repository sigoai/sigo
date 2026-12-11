import type { PointerEvent } from "react";

/**
 * Pointer handlers for a `.thin-scroll` scroller (styles.css): its terminal-style scrollbar shows while the pointer
 * is over it. Attributes, not `:hover`: Chromium repaints a styled scrollbar only on attribute changes.
 */
export const thinScrollPointer = {
  onPointerEnter: (event: PointerEvent<HTMLElement>) =>
    event.currentTarget.setAttribute("data-pointer-inside", ""),
  onPointerLeave: (event: PointerEvent<HTMLElement>) =>
    event.currentTarget.removeAttribute("data-pointer-inside"),
};
