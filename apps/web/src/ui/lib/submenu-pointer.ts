import type { PointerEvent } from "react";

/**
 * Tells the menu where the pointer goes when it leaves the trigger of a submenu.
 *
 * Radix keeps a submenu open while the pointer moves towards it. It takes the direction from the last
 * move inside the menu and assumes right before there is one, so a quick move left into a submenu that
 * opened there closed it. This reports the move that leaves, before Radix judges it.
 */
export function reportPointerExit(event: PointerEvent<HTMLElement>): void {
  if (event.pointerType !== "mouse") return;
  event.currentTarget.closest('[role="menu"]')?.dispatchEvent(
    new window.PointerEvent("pointermove", {
      bubbles: true,
      clientX: event.clientX,
      clientY: event.clientY,
      pointerType: event.pointerType,
    }),
  );
}
