/**
 * Interaction contract between toasts and modals.
 *
 * `<Toaster />` mounts at the app root outside all dialog portals. When a modal is open, Radix DismissableLayer:
 * 1. Sets `pointer-events: none` on `body`, which the toaster inherits unless `sonner.tsx` restores `auto`;
 * 2. Treats pointerdown / focus outside the modal as an outside interaction and closes the modal; clicking a toast
 *    should not close it, so this helper intercepts it.
 *
 * Both pieces are required: restoring pointer events alone would still close the modal when clicking a toast close button.
 */

/** Selector for the sonner toaster root (both `<section>` and `<ol>` rendered by sonner carry this attribute). */
export const TOASTER_SELECTOR = "[data-sonner-toaster]";

interface OutsideEvent {
  target: EventTarget | null;
  preventDefault: () => void;
}

/**
 * Wraps `onInteractOutside`: calls `preventDefault` when the target is inside the toaster, otherwise forwards to the caller.
 */
export function keepOpenOnToastInteraction<E extends OutsideEvent>(
  handler?: (event: E) => void,
): (event: E) => void {
  return (event) => {
    handler?.(event);
    if (event.target instanceof Element && event.target.closest(TOASTER_SELECTOR) !== null) {
      event.preventDefault();
    }
  };
}
