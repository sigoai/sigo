import type { TaskLabelGroupFilterOption, TaskLabelRow } from "@sigo/tasks/contract";
import { Check } from "lucide-react";
import { memo } from "react";

import { cn } from "../../ui/index.ts";
import { TaskLabelDot } from "./task-label-chip.tsx";

export type LabelOption =
  | TaskLabelRow
  | { readonly name: string; readonly id: null }
  | { readonly name: string; readonly id: TaskLabelGroupFilterOption };

export const FilterOptionRow = memo(function FilterOptionRow({
  label,
  id,
  index,
  optionCount,
  count,
  active,
  checked,
  heldElsewhere,
  groupName,
}: {
  readonly label: LabelOption;
  readonly id: string;
  readonly index: number;
  readonly optionCount: number | undefined;
  readonly count: number;
  readonly active: boolean;
  readonly checked: boolean;
  readonly heldElsewhere: string | undefined;
  readonly groupName: string | undefined;
}) {
  const isArchived = "archivedAt" in label && label.archivedAt !== null;
  return (
    <button
      id={id}
      data-label-filter-option={index}
      type="button"
      role="option"
      tabIndex={-1}
      aria-selected={checked}
      aria-posinset={optionCount === undefined ? undefined : index + 1}
      aria-setsize={optionCount}
      aria-label={
        label.name +
        (groupName ? ", " + groupName : "") +
        (heldElsewhere ? ", " + heldElsewhere : "") +
        ", " +
        count +
        (count === 1 ? " open Task" : " open Tasks") +
        (isArchived ? ", archived" : "")
      }
      className={cn(
        "flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-row border-0 bg-transparent px-2.5 text-left text-body text-fg-on-popover hover:bg-fill-hover",
        active && "bg-fill-hover",
      )}
      onMouseDown={(event) => event.preventDefault()}
    >
      <span
        aria-hidden="true"
        className={cn(
          "grid size-4 flex-none place-items-center rounded-inner",
          checked ? "bg-fill-primary text-fg-on-primary" : "border border-line-control",
        )}
      >
        {checked && <Check className="size-2.5" />}
      </span>
      {"color" in label && <TaskLabelDot color={label.color} archived={isArchived} />}
      <span className="min-w-0 flex-1 truncate" title={label.name}>
        {label.name}
      </span>{" "}
      {groupName && <span className="min-w-0 truncate text-label text-fg-subtle">{groupName}</span>}{" "}
      {heldElsewhere && <span className="flex-none text-label text-fg-muted">{heldElsewhere}</span>}{" "}
      <span className="min-w-4 flex-none text-right text-label text-fg-subtle tabular-nums">
        {count}
      </span>
    </button>
  );
});
