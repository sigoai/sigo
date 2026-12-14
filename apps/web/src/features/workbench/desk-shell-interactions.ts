import {
  useEffect,
  useEffectEvent,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

import type { RightRailProfileSpec, ShellMotionController } from "./shell-motion.ts";

// Pointer drag-resize, keyboard resize, Escape overlay dismissal, and inert/focus rescue helpers for DeskShell.

const KEYBOARD_RESIZE_STEP = 16;
const KEYBOARD_RESIZE_LARGE_STEP = 48;
export const RIGHT_RAIL_ANCHOR_SELECTOR = ".workbench-anchor-right [data-right-rail-toggle]";
const ESCAPE_TARGET_OVERLAY_SELECTOR =
  '[role="dialog"]:not([inert]), [role="alertdialog"]:not([inert]), [role="menu"]:not([inert]), [role="listbox"]:not([inert])';
const ESCAPE_DOCUMENT_OVERLAY_SELECTOR =
  '[aria-modal="true"]:not([data-state="closed"]):not([inert]):not([hidden]), [role="dialog"][data-state="open"]:not([inert]), [role="alertdialog"]:not([data-state="closed"]):not([inert]), [role="menu"]:not([data-state="closed"]):not([inert])';

export function focusRightRailAnchor(shell: HTMLElement | null): void {
  shell?.querySelector<HTMLElement>(RIGHT_RAIL_ANCHOR_SELECTOR)?.focus({ preventScroll: true });
}

function hasBlockingOverlayForEscape(target: EventTarget | null): boolean {
  if (target instanceof Element && target.closest(ESCAPE_TARGET_OVERLAY_SELECTOR)) return true;
  return document.querySelector(ESCAPE_DOCUMENT_OVERLAY_SELECTOR) !== null;
}

function isPlainEscapeKey(event: KeyboardEvent): boolean {
  return (
    event.key === "Escape" &&
    !event.defaultPrevented &&
    !event.isComposing &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.shiftKey
  );
}

/**
 * Dismiss an open right-rail overlay drawer on Escape without stealing Escape from nested dialogs, menus, or
 * inner rail controls (e.g. Files filter bar), while still intercepting Escape in capture phase when focus
 * stays behind the scrim (e.g. in a background terminal input).
 */
export function useOverlayEscapeDismiss(
  active: boolean,
  shellRef: { readonly current: HTMLDivElement | null },
  onDismiss: () => void,
): void {
  const handleDismiss = useEffectEvent(onDismiss);
  useEffect(() => {
    if (!active) return;

    function isInsideRightRail(target: EventTarget | null): boolean {
      const track = shellRef.current?.querySelector<HTMLElement>('[data-slot="right-rail-track"]');
      return Boolean(track && target instanceof Node && track.contains(target));
    }

    function onKeyDownCapture(event: KeyboardEvent): void {
      if (!isPlainEscapeKey(event) || hasBlockingOverlayForEscape(event.target)) return;
      if (isInsideRightRail(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      handleDismiss();
    }

    function onKeyDownBubble(event: KeyboardEvent): void {
      if (!isPlainEscapeKey(event) || hasBlockingOverlayForEscape(event.target)) return;
      event.preventDefault();
      handleDismiss();
    }

    window.addEventListener("keydown", onKeyDownCapture, { capture: true });
    window.addEventListener("keydown", onKeyDownBubble);
    return () => {
      window.removeEventListener("keydown", onKeyDownCapture, { capture: true });
      window.removeEventListener("keydown", onKeyDownBubble);
    };
  }, [active, shellRef]);
}

export function syncRailInertAndFocus(
  shell: HTMLElement,
  railSelector: string,
  anchorSelector: string,
  open: boolean,
  wasOpen: boolean,
  hadTrackFocus = false,
): void {
  const railEl = shell.querySelector<HTMLElement>(railSelector);
  if (!railEl) return;
  if (!open) {
    const active = document.activeElement;
    const lostToBody = active === null || active === document.body;
    if (wasOpen && (railEl.contains(active) || (hadTrackFocus && lostToBody))) {
      shell.querySelector<HTMLElement>(anchorSelector)?.focus({ preventScroll: true });
    }
    railEl.inert = true;
  } else {
    railEl.inert = false;
  }
}

/** Pointer drag and accessible keyboard resizing for the right rail left edge. */
export function useRightRailResize(
  controller: ShellMotionController,
  enabled: boolean,
  profileSpec: RightRailProfileSpec | null,
  currentWidth: number,
  onRightRailOpenChange?: (open: boolean) => void,
) {
  const dragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    },
    [],
  );

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>): void {
    if (event.button !== 0 || !enabled || !profileSpec) return;
    event.preventDefault();
    dragCleanupRef.current?.();
    if (event.currentTarget.setPointerCapture) {
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic pointer events in tests may not have an active pointer id.
      }
    }
    controller.startRightDrag(event.clientX, event.timeStamp);

    function onMove(moveEvent: PointerEvent): void {
      controller.moveRightDrag(moveEvent.clientX, moveEvent.timeStamp);
    }
    function detach(): void {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      if (dragCleanupRef.current === detach) dragCleanupRef.current = null;
    }
    function finish(cancelled: boolean): void {
      detach();
      if (controller.endRightDrag(cancelled).shouldClose) {
        onRightRailOpenChange?.(false);
      }
    }
    function onUp(): void {
      finish(false);
    }
    function onCancel(): void {
      finish(true);
    }

    dragCleanupRef.current = detach;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (!enabled || !profileSpec) return;
    const step = event.shiftKey ? KEYBOARD_RESIZE_LARGE_STEP : KEYBOARD_RESIZE_STEP;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      controller.resizeRightByKeyboard(currentWidth + step);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      controller.resizeRightByKeyboard(currentWidth - step);
    } else if (event.key === "Home") {
      event.preventDefault();
      controller.resizeRightByKeyboard(profileSpec.minWidth);
    } else if (event.key === "End") {
      event.preventDefault();
      controller.resizeRightByKeyboard(profileSpec.maxWidth);
    }
  }

  return { onPointerDown, onKeyDown };
}
