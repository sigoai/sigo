import { useCallback, useRef } from "react";

const INTERACTIVE_SELECTOR = [
  "button",
  "input",
  "textarea",
  "select",
  "a[href]",
  "label",
  "[role='button']",
  "[role='checkbox']",
  "[role='switch']",
  "[role='radio']",
  "[role='tab']",
  "[role='menuitem']",
  "[role='option']",
  "[role='slider']",
  "[role='spinbutton']",
  "[role='textbox']",
  "[contenteditable='true']",
  "[data-no-drag]",
].join(",");

/**
 * Makes overlay content draggable using `data-slot="dialog-header"` or `[data-drag-trigger]` as the handle,
 * constrained within its parent container (flex wrapper) and positioned via `transform`.
 *
 * Listeners attach inside a callback ref because overlay content often mounts lazily in a portal
 * and does not exist yet when `useEffect` runs. The callback ref must remain stable to avoid rebinding every frame.
 */
export function useDraggable(enabled: boolean) {
  const offsetRef = useRef({ x: 0, y: 0 });
  const cleanupRef = useRef<(() => void) | null>(null);

  const contentRef = useCallback(
    (content: HTMLDivElement | null) => {
      cleanupRef.current?.();
      cleanupRef.current = null;

      if (!enabled || !content) return;

      const handle =
        content.querySelector<HTMLElement>('[data-slot="dialog-header"]') ??
        content.querySelector<HTMLElement>("[data-drag-trigger]");
      if (!handle) return;

      offsetRef.current = { x: 0, y: 0 };

      const onPointerDown = (e: PointerEvent) => {
        if (e.button !== 0) return;
        // Interactive element hit: allow native event through without starting drag (avoids swallowing checkbox/button/input clicks).
        const target = e.target as Element | null;
        if (target?.closest(INTERACTIVE_SELECTOR)) {
          return;
        }
        e.preventDefault();

        const startX = e.clientX;
        const startY = e.clientY;
        const { x: startOffsetX, y: startOffsetY } = offsetRef.current;

        content.style.transition = "none";
        handle.setPointerCapture(e.pointerId);

        const onPointerMove = (ev: PointerEvent) => {
          let newX = startOffsetX + ev.clientX - startX;
          let newY = startOffsetY + ev.clientY - startY;

          // Constrain within parent container using content's untransformed layout position (offsetLeft/Top exclude transform),
          // which works for both centered and top-anchored layouts.
          const parent = content.parentElement;
          if (parent) {
            const minX = Math.min(0, -content.offsetLeft);
            const maxX = Math.max(0, parent.clientWidth - content.offsetWidth - content.offsetLeft);
            const minY = Math.min(0, -content.offsetTop);
            const maxY = Math.max(
              0,
              parent.clientHeight - content.offsetHeight - content.offsetTop,
            );
            newX = Math.max(minX, Math.min(maxX, newX));
            newY = Math.max(minY, Math.min(maxY, newY));
          }

          offsetRef.current = { x: newX, y: newY };
          content.style.transform = `translate(${newX}px, ${newY}px)`;
        };

        const onPointerUp = () => {
          content.style.transition = "";
          handle.removeEventListener("pointermove", onPointerMove);
          handle.removeEventListener("pointerup", onPointerUp);
        };

        handle.addEventListener("pointermove", onPointerMove);
        handle.addEventListener("pointerup", onPointerUp);
      };

      handle.addEventListener("pointerdown", onPointerDown);
      cleanupRef.current = () => {
        handle.removeEventListener("pointerdown", onPointerDown);
      };
    },
    [enabled],
  );

  return { contentRef };
}
