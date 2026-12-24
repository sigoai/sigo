import { useRef, type KeyboardEvent, type PointerEvent } from "react";

import { heightLimits, sheetHeight } from "./scratch-height.ts";

const STEP = 24;
const LARGE_STEP = 64;

/** The upper edge of the sheet, to drag or to move with the arrow keys. */
export function ScratchGrip({
  height,
  panes,
  onPreview,
  onDone,
}: {
  height: number;
  /** Height of the panes under it. */
  panes: number;
  onPreview: (height: number) => void;
  /** It stopped. Without a height it is back where it was. */
  onDone: (height: number | undefined) => void;
}) {
  const drag = useRef<{ readonly from: number; readonly height: number } | undefined>(undefined);
  const { min, max } = heightLimits(panes);
  const at = ({ clientY }: PointerEvent) =>
    drag.current && sheetHeight(drag.current.height + drag.current.from - clientY, panes);
  function stop(result: number | undefined) {
    if (!drag.current) return;
    drag.current = undefined;
    onDone(result);
  }
  function keyDown(event: KeyboardEvent) {
    if (event.key === "Escape" && drag.current) {
      event.preventDefault();
      event.stopPropagation();
      stop(undefined);
      return;
    }
    const step = event.shiftKey ? LARGE_STEP : STEP;
    const to = { ArrowUp: height + step, ArrowDown: height - step, Home: max, End: min }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    onDone(sheetHeight(to, panes));
  }
  return (
    <div
      role="separator"
      aria-label="Scratch height"
      aria-orientation="horizontal"
      aria-valuenow={height}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      data-slot="scratch-grip"
      className="group absolute inset-x-0 top-0 z-1 grid h-2 cursor-row-resize touch-none place-items-center outline-none"
      // The terminal keeps the keyboard while the edge is dragged.
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { from: event.clientY, height };
      }}
      onPointerMove={(event) => {
        const next = at(event);
        if (next !== undefined) onPreview(next);
      }}
      onPointerUp={(event) => stop(at(event))}
      onPointerCancel={() => stop(undefined)}
      onKeyDown={keyDown}
    >
      <span
        aria-hidden="true"
        className="h-1 w-9 rounded-capsule bg-fill-strong group-focus-visible:bg-line-focus"
      />
    </div>
  );
}
