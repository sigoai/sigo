import { useRef, useState, type PointerEvent } from "react";

export function useTaskBoardPan() {
  const start = useRef<{ pointerId: number; x: number; scrollLeft: number } | null>(null);
  const [panning, setPanning] = useState(false);

  function end(event: PointerEvent<HTMLDivElement>) {
    if (start.current?.pointerId !== event.pointerId) return;
    start.current = null;
    setPanning(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  return {
    panning,
    onPointerDown(event: PointerEvent<HTMLDivElement>) {
      if (
        event.button !== 0 ||
        event.pointerType === "touch" ||
        !(event.target instanceof Element) ||
        event.target.closest(
          "[data-task-board-card],a,button,input,textarea,select,[contenteditable=true],[data-no-drag]",
        )
      )
        return;
      const element = event.currentTarget;
      if (element.scrollWidth <= element.clientWidth) return;
      start.current = {
        pointerId: event.pointerId,
        x: event.clientX,
        scrollLeft: element.scrollLeft,
      };
    },
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      const origin = start.current;
      if (!origin || origin.pointerId !== event.pointerId) return;
      if (event.buttons !== 1) return end(event);
      const delta = event.clientX - origin.x;
      if (!panning && Math.abs(delta) < 4) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      setPanning(true);
      event.currentTarget.scrollLeft = origin.scrollLeft - delta;
      event.preventDefault();
    },
    onPointerUp: end,
    onPointerCancel: end,
    onLostPointerCapture: end,
    onPointerLeave(event: PointerEvent<HTMLDivElement>) {
      if (!panning) end(event);
    },
  };
}
