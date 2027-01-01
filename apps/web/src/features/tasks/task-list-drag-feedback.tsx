import {
  TASK_ORDERING_LABELS,
  type TaskBoardMovePlan,
  type TaskOrdering,
} from "@sigo/tasks/contract";
import type { ComponentProps, ReactNode, Ref } from "react";

import { useDragItem, useDropTarget } from "../../ui/drag-and-drop.tsx";
import { cn } from "../../ui/index.ts";
import type { ListDragGap, ListDragRow as LogicalRow } from "./task-list-drag-layout.ts";

export function ListCompletedFooter({
  count,
  shown,
  toggle,
}: {
  count: number;
  shown: boolean;
  toggle: () => void;
}) {
  return (
    <div className="flex items-center gap-2 py-1 pl-10 text-label text-fg-subtle">
      {!shown && (
        <span>
          {count} completed or canceled {count === 1 ? "Task is" : "Tasks are"} hidden
        </span>
      )}
      <button
        type="button"
        className="rounded-capsule border-0 bg-transparent px-2 py-1 font-medium text-fg hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
        onClick={toggle}
      >
        {shown ? "Hide completed" : "Show completed"}
      </button>
    </div>
  );
}

type RowPlaceProps = Pick<ComponentProps<"div">, "onPointerMove" | "onMouseEnter"> & {
  readonly id: string;
  readonly enabled: boolean;
  readonly index: number;
  readonly top: number;
  readonly children: ReactNode;
  readonly dimmed: boolean;
};

export function ListDragRow(props: RowPlaceProps) {
  const { ref } = useDragItem(props.id, !props.enabled);
  return <ListRowPlace {...props} ref={ref} />;
}

/** The place of a row in a list that moves nothing. */
export function ListRowPlace({
  ref,
  id,
  enabled,
  index,
  top,
  children,
  dimmed,
  ...pointerHandlers
}: RowPlaceProps & { readonly ref?: Ref<HTMLDivElement> }) {
  return (
    <div
      ref={ref}
      {...pointerHandlers}
      data-index={index}
      data-list-drag-row={id}
      className={cn(
        "absolute left-0 w-full transition-[top] duration-150 motion-reduce:transition-none",
        enabled && "[&_[data-task-move-focus]]:cursor-grab",
        dimmed && "opacity-50",
      )}
      style={{ top }}
    >
      {children}
    </div>
  );
}

interface ListCanvasProps {
  readonly height: number;
  readonly children: ReactNode;
}

export function ListDropCanvas(props: ListCanvasProps) {
  const { ref } = useDropTarget("task-list");
  return <ListCanvas {...props} ref={ref} />;
}

export function ListCanvas({
  ref,
  height,
  children,
}: ListCanvasProps & { readonly ref?: Ref<HTMLDivElement> }) {
  return (
    <div
      ref={ref}
      data-task-list-canvas
      className="@container/task-list relative w-full"
      style={{ height }}
    >
      {children}
    </div>
  );
}

export function ListDragOverlay({ count, children }: { count: number; children: ReactNode }) {
  return (
    <div
      inert
      data-slot="task-list-drag-overlay"
      className="pointer-events-none relative rounded-row bg-surface-popover shadow-lift"
    >
      {children}
      {count > 1 && (
        <span className="absolute -top-2 right-2 rounded-capsule bg-accent px-2 py-0.5 text-label font-semibold text-fg-on-accent">
          {count} Tasks
        </span>
      )}
    </div>
  );
}

export function ListDragFeedback({
  first,
  last,
  gap,
  allowed,
}: {
  first: LogicalRow | undefined;
  last: LogicalRow | undefined;
  gap: ListDragGap | null;
  allowed: boolean;
}) {
  return (
    <>
      {first && last && allowed && (
        <div
          aria-hidden="true"
          data-slot="task-list-drag-target"
          className="pointer-events-none absolute inset-x-0 rounded-row ring-1 ring-accent"
          style={{
            top: first.start,
            height: last.start + last.size - first.start + (gap?.size ?? 0),
          }}
        />
      )}
      {gap && (
        <div
          aria-hidden="true"
          data-active-list-gap
          className="pointer-events-none absolute inset-x-0 rounded-row border border-dashed border-accent"
          style={{ top: gap.start, height: gap.size }}
        />
      )}
    </>
  );
}

export function ListGroupDragNote({
  folded,
  target,
  result,
  sortedSource,
  ordering,
  onSwitchToManual,
}: {
  /** A folded group has less space above its heading. */
  folded: boolean;
  target: boolean;
  result: TaskBoardMovePlan | undefined;
  sortedSource: boolean;
  ordering: TaskOrdering;
  onSwitchToManual: (() => void) | undefined;
}) {
  const place = cn("absolute right-3 text-label", folded ? "top-3" : "top-4.5");
  if (target && result?.allowed)
    return (
      <span
        role="status"
        className={cn(place, "pointer-events-none flex gap-2 font-medium text-accent")}
      >
        {result.lines.map((line) => (
          <span key={line}>{line}</span>
        ))}
      </span>
    );
  if (sortedSource)
    return (
      <span className={cn(place, "flex gap-2 text-fg-muted")}>
        Sorted by {TASK_ORDERING_LABELS[ordering]}
        <button
          type="button"
          className="cursor-pointer border-0 bg-transparent p-0 text-accent underline underline-offset-2"
          onClick={onSwitchToManual}
        >
          Switch to Manual
        </button>
      </span>
    );
  if (result && !result.allowed)
    return <span className={cn(place, "pointer-events-none text-fg-muted")}>{result.reason}</span>;
  return null;
}
