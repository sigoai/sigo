import type { CSSProperties, ReactNode } from "react";

export function BoardGap({ height }: { height: number }) {
  return (
    <div
      aria-hidden="true"
      data-active-board-gap
      className="h-(--drag-gap-height) shrink-0 rounded-inner border border-dashed border-accent transition-[height] duration-150 motion-reduce:transition-none starting:h-0"
      style={{ "--drag-gap-height": String(height) + "px" } as CSSProperties}
    />
  );
}

export function TaskBoardDragOverlay({ count, children }: { count: number; children: ReactNode }) {
  return (
    <div
      inert
      data-slot="task-board-drag-overlay"
      className="pointer-events-none relative isolate scale-[1.03] rounded-inner shadow-lift motion-reduce:scale-100 [&>article]:bg-surface-popover"
    >
      {count > 1 && (
        <>
          <div
            aria-hidden="true"
            className="ring-hairline absolute inset-x-2 top-0 -bottom-5 -z-10 rounded-inner bg-surface-popover ring-line-control"
          />
          <div
            aria-hidden="true"
            className="ring-hairline absolute inset-x-1 top-0 -bottom-2.5 -z-10 rounded-inner bg-surface-popover ring-line-control"
          />
          <span
            aria-label={String(count) + " Tasks"}
            data-slot="task-board-drag-count"
            className="absolute -top-2 -right-2 z-10 grid h-5 min-w-5 place-items-center rounded-capsule bg-accent px-1.5 text-label font-semibold text-fg-on-accent tabular-nums ring-2 ring-surface-card"
          >
            {count}
          </span>
        </>
      )}
      {children}
    </div>
  );
}
