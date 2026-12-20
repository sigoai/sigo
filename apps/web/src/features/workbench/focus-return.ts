import { useRef } from "react";

// Focus destination after closing a dialog. Radix modal Dialog returns focus to DialogTrigger on close; workbench dialogs are opened by shortcuts,
// Cmd+K, or buttons elsewhere without a Trigger, so focus would fall back to body. The opener records focus on open and restores it on cancel.

/** Focus before opening the dialog; body does not count. */
export function captureFocus(): HTMLElement | null {
  const active = document.activeElement;
  return active instanceof HTMLElement && active !== document.body ? active : null;
}

const CLOSING_OVERLAY =
  ':is([role="dialog"], [role="alertdialog"], [role="menu"])[data-state="closed"]';

/**
 * Return focus to `target` after the dialog closes; if it was unmounted by navigation or panel closure or cannot receive focus, call `fallback` (e.g. return to the focused pane's terminal).
 * Waits one frame so the dialog's focus trap has been torn down.
 */
export function returnFocus(target: HTMLElement | null, fallback?: () => void): void {
  requestAnimationFrame(() => {
    // Fall back if unmounted, inside a closing overlay still animating out (e.g. Cmd+K stays mounted briefly after closing), or unable to focus.
    // Only overlay surfaces count: menu triggers (a sidebar row with a right-click menu) also carry `data-state="closed"`.
    if (target?.isConnected && !target.closest(CLOSING_OVERLAY))
      target.focus({ preventScroll: true });
    if (!target || document.activeElement !== target) fallback?.();
  });
}

/** For DialogContent's onCloseAutoFocus: prevent Radix from throwing focus onto a nonexistent Trigger (falling back to body); let the opener handle it. */
export function keepCloseFocus(event: Event): void {
  event.preventDefault();
}

/**
 * Paired entrypoints for the opener to capture/restore focus (SIGO-195 review A3): `capture` before opening, `restore` on cancel.
 * Call `forget` when navigating to a new page after success so focus is not returned to a button that was left behind.
 */
export function useFocusReturn(): {
  capture: () => void;
  restore: (fallback?: () => void) => void;
  forget: () => void;
} {
  const opener = useRef<HTMLElement | null>(null);
  return {
    capture: () => {
      opener.current = captureFocus();
    },
    restore: (fallback?: () => void) => {
      const target = opener.current;
      opener.current = null;
      returnFocus(target, fallback);
    },
    forget: () => {
      opener.current = null;
    },
  };
}
