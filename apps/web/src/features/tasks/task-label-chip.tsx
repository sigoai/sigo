import type { TaskLabelColor, TaskLabelRow, TextRange } from "@sigo/tasks/contract";

import { cn } from "../../ui/index.ts";
import { FoundText } from "./task-find-mark.tsx";

export function TaskLabelDot({
  color,
  archived = false,
}: {
  readonly color: TaskLabelColor;
  readonly archived?: boolean;
}) {
  return (
    <span
      data-slot="task-label-dot"
      aria-hidden="true"
      className={cn(
        "size-2 flex-none rounded-capsule",
        archived ? "border border-current" : "bg-current",
      )}
      style={{ color: "var(--" + color + ")" }}
    />
  );
}

export const TASK_LABEL_CHIP_CLASS =
  "inline-flex min-w-0 max-w-36 shrink items-center gap-1.5 rounded-capsule border border-line-control bg-transparent px-2 text-label text-fg-muted";

/** In a row a label is a dot and a word. Its hover surface reaches into the gaps beside it. */
export const TASK_LABEL_PLAIN_CLASS =
  "-mx-1 inline-flex h-5 min-w-0 max-w-35 shrink items-center gap-1.5 rounded-inner border-0 bg-transparent px-1 text-label text-fg-muted";

export function TaskLabelChip({
  label,
  ranges,
  narrow = false,
  plain = false,
  open,
  onClick,
  showTooltip = true,
  className: placeClass,
}: {
  readonly label: TaskLabelRow;
  /** What `Find in view` matched in its name. */
  readonly ranges?: readonly TextRange[] | undefined;
  readonly narrow?: boolean;
  readonly plain?: boolean;
  readonly showTooltip?: boolean;
  readonly className?: string | undefined;
  readonly open?: boolean;
  readonly onClick?: (button: HTMLButtonElement) => void;
}) {
  const archived = label.archivedAt !== null;
  const className = cn(
    plain ? TASK_LABEL_PLAIN_CLASS : cn(TASK_LABEL_CHIP_CLASS, narrow ? "h-6.5" : "h-5"),
    archived && "text-fg-subtle",
    placeClass,
  );
  const content = (
    <>
      <TaskLabelDot color={label.color} archived={archived} />
      <span className="truncate">
        <FoundText text={label.name} ranges={ranges} />
      </span>
    </>
  );
  if (!onClick)
    return (
      <span className={className} title={showTooltip ? label.name : undefined}>
        {content}
        {archived && <span className="sr-only">, archived</span>}
      </span>
    );
  return (
    <button
      type="button"
      className={cn(
        className,
        "cursor-pointer outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus",
      )}
      title={label.name}
      aria-label={archived ? label.name + " (archived)" : label.name}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={(event) => onClick(event.currentTarget)}
    >
      {content}
    </button>
  );
}
