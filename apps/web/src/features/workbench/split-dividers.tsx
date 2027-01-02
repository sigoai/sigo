import type {
  DividerMove,
  SplitDivider,
  SplitRules,
  SplitSizes,
} from "@sigo/terminal-engine/bindings";
import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";

import { cn } from "../../ui/index.ts";

interface DividerProps {
  readonly rules: SplitRules;
  readonly rootJson: string;
  /** The divider moved: the layout does not have these sizes yet. */
  readonly onPreview: (sizes: SplitSizes | undefined) => void;
  /** It stopped. Without sizes it is back where it was. */
  readonly onDone: (sizes: SplitSizes | undefined) => void;
}

const FORWARD: Readonly<Record<string, boolean>> = {
  ArrowRight: true,
  ArrowDown: true,
  ArrowLeft: false,
  ArrowUp: false,
};
const KEYS = { row: ["ArrowLeft", "ArrowRight"], column: ["ArrowUp", "ArrowDown"] } as const;

function Divider({
  divider,
  rules,
  rootJson,
  onPreview,
  onDone,
}: DividerProps & { readonly divider: SplitDivider }) {
  const { splitId, dividerIndex, axis, rect, containerExtent, share } = divider;
  const row = axis === "row";
  const moving = useRef<{ move: DividerMove; from: number } | undefined>(undefined);
  useEffect(
    () => () => {
      moving.current?.move.free();
      moving.current = undefined;
    },
    [],
  );

  function start(from: number) {
    if (moving.current) return moving.current;
    const move = rules.DividerMove.start(rootJson, splitId, dividerIndex);
    if (move) moving.current = { move, from };
    return moving.current;
  }
  function stop(keep: boolean) {
    const current = moving.current;
    if (!current) return;
    moving.current = undefined;
    const { sizes } = current.move;
    current.move.free();
    onDone(keep ? sizes : undefined);
  }
  const along = (event: PointerEvent) => (row ? event.clientX : event.clientY);

  function keyDown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      stop(false);
      return;
    }
    const forward = FORWARD[event.key];
    if (forward === undefined || !KEYS[axis].some((key) => key === event.key)) return;
    event.preventDefault();
    const current = start(0);
    if (!current) return;
    current.move.step(forward);
    onPreview(current.move.sizes);
  }

  return (
    <div
      role="separator"
      aria-label={row ? "Pane width" : "Pane height"}
      aria-orientation={row ? "vertical" : "horizontal"}
      aria-valuenow={Math.round(share * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
      tabIndex={0}
      data-slot="split-divider"
      className={cn(
        // It reaches 2px over the panes beside it, so a thin gap is easy to grab (decision 0276).
        "group absolute z-1 grid touch-none place-items-center transition-none outline-none before:absolute",
        row
          ? "cursor-col-resize before:-inset-x-0.5 before:inset-y-0"
          : "cursor-row-resize before:inset-x-0 before:-inset-y-0.5",
      )}
      style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
      // The terminal keeps the keyboard while a divider is dragged.
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        start(along(event));
      }}
      onPointerMove={(event) => {
        const current = moving.current;
        if (!current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
        current.move.moveBy((along(event) - current.from) / containerExtent);
        onPreview(current.move.sizes);
      }}
      onPointerUp={() => stop(true)}
      onPointerCancel={() => stop(false)}
      onKeyDown={keyDown}
      onKeyUp={() => stop(true)}
      onBlur={() => stop(true)}
    >
      <span
        aria-hidden="true"
        className={cn(
          "rounded-capsule bg-line-focus opacity-0 group-hover:opacity-60 group-focus-visible:opacity-100 group-active:opacity-100",
          row ? "h-full w-0.5" : "h-0.5 w-full",
        )}
      />
    </div>
  );
}

/** The gaps between the panes of a tab, to drag or to move with the arrow keys. */
export function SplitDividers({
  dividers,
  ...props
}: DividerProps & { readonly dividers: readonly SplitDivider[] }) {
  return dividers.map((divider) => (
    <Divider key={`${divider.splitId}:${divider.dividerIndex}`} divider={divider} {...props} />
  ));
}
