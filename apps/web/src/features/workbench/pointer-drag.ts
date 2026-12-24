import type { PointerEvent } from "react";

// A press that turns into a drag. Below the threshold it stays a click (decision 0082).

/** `sigo_layout_machine::PANE_DRAG_START_THRESHOLD`. */
const START_AFTER_PX = 4;

export interface DragPoint {
  readonly x: number;
  readonly y: number;
}

export interface DragHandlers {
  /** The pointer moved far enough, and on each move after that. */
  readonly onMove: (at: DragPoint) => void;
  readonly onDrop: () => void;
  /** Escape, or the browser took the pointer away. */
  readonly onCancel: () => void;
  /** It was let go before it moved. */
  readonly onClick?: () => void;
}

/** Follows the pointer of a press on an element. The result ends the drag without a drop. */
export function followDrag(
  { currentTarget, pointerId, clientX, clientY }: PointerEvent<HTMLElement>,
  { onMove, onDrop, onCancel, onClick }: DragHandlers,
): () => void {
  const element: HTMLElement = currentTarget;
  const ending = new AbortController();
  const { signal } = ending;
  const root = document.documentElement;
  let dragging = false;

  function end(then?: () => void) {
    if (signal.aborted) return;
    ending.abort();
    delete root.dataset["paneDragging"];
    if (element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId);
    then?.();
  }
  const cancel = () => end(dragging ? onCancel : undefined);

  // On the window: a quick move or release may already be outside a small element.
  window.addEventListener(
    "pointermove",
    (event) => {
      if (event.pointerId !== pointerId) return;
      if (!dragging) {
        if (Math.hypot(event.clientX - clientX, event.clientY - clientY) < START_AFTER_PX) return;
        dragging = true;
        // From here on no terminal under the pointer hears it, and letting go is not a click.
        element.setPointerCapture(pointerId);
        root.dataset["paneDragging"] = "";
      }
      onMove({ x: event.clientX, y: event.clientY });
    },
    { signal },
  );
  window.addEventListener(
    "pointerup",
    (event) => {
      if (event.pointerId === pointerId) end(dragging ? onDrop : onClick);
    },
    { signal },
  );
  window.addEventListener("pointercancel", cancel, { signal });
  element.addEventListener("lostpointercapture", cancel, { signal });
  window.addEventListener("blur", cancel, { signal });
  window.addEventListener(
    "keydown",
    (event) => {
      if (!dragging || event.key !== "Escape") return;
      // The terminal that has the keyboard must not get it.
      event.preventDefault();
      event.stopPropagation();
      cancel();
    },
    { signal, capture: true },
  );
  return () => end();
}
