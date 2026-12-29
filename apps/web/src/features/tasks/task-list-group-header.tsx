import { taskPrioritySchema, type TaskStatusRow } from "@sigo/tasks/contract";
import { ChevronDown, ChevronRight } from "lucide-react";

import { cn } from "../../ui/index.ts";
import { TaskAssigneeAvatar, TaskPriorityIcon, TaskStatusGlyph } from "./task-glyphs.tsx";
import { TaskLabelDot } from "./task-label-chip.tsx";
import type { VirtualListItem } from "./task-list-items.ts";
import { TaskProjectLabel } from "./task-project-picker.tsx";
import { TaskSelectionCheckbox } from "./task-selection-checkbox.tsx";
import type { TaskSelectionToggle } from "./use-task-list-selection.ts";

export function TaskListGroupHeader({
  item,
  statuses,
  onToggleClosed,
  selection,
}: {
  readonly item: Exclude<VirtualListItem, { kind: "task" | "document" }>;
  readonly statuses?: readonly TaskStatusRow[] | undefined;
  readonly selection?: TaskSelectionToggle | undefined;
  readonly onToggleClosed: (statusId: string) => void;
}) {
  const label =
    item.kind === "label-header"
      ? item.section.name
      : item.kind === "project-header"
        ? (item.project?.name ?? "No Project")
        : item.kind === "property-header"
          ? item.column.name
          : item.kind === "updates-header"
            ? item.name
            : item.group.label;
  const checkbox = selection && (
    <TaskSelectionCheckbox label={`Select all in ${label}`} selection={selection} visible />
  );
  if (item.kind === "updates-header")
    return (
      <h2 className="m-0 mt-2 flex h-8 items-center gap-2.5 px-8.5 text-body font-semibold text-fg">
        {label}
        <span className="font-normal text-fg-subtle tabular-nums">{item.count}</span>
      </h2>
    );
  if (item.kind === "property-header") {
    const { column } = item;
    const priority = taskPrioritySchema.safeParse(column.group.value ?? "none");
    return (
      <h2
        className={cn(
          "relative m-0 flex h-8 items-center gap-2.5 rounded-row bg-fill-faint px-3 text-body font-semibold text-fg",
          selection && "pl-10",
        )}
      >
        {checkbox}
        {column.group.dimension === "priority" && priority.success && (
          <TaskPriorityIcon priority={priority.data} size="sm" />
        )}
        {column.group.dimension === "assignee" && (
          <TaskAssigneeAvatar name={column.group.value === null ? null : label} size="sm" />
        )}
        <span className="truncate">{label}</span>
        <span className="font-normal text-fg-subtle tabular-nums">
          {String(column.tasks.length)}
        </span>
      </h2>
    );
  }
  if (item.kind === "label-header") {
    const { section } = item;
    return (
      <h2
        className={cn(
          "relative m-0 flex h-8 items-center gap-2.5 rounded-row bg-fill-faint px-3 text-body font-semibold text-fg",
          selection && "pl-10",
        )}
      >
        {checkbox}
        {section.label ? (
          <TaskLabelDot color={section.label.color} archived={section.label.archivedAt !== null} />
        ) : (
          <span
            aria-hidden="true"
            className="size-2.5 rounded-capsule border border-dashed border-fg-subtle"
          />
        )}
        <span className="truncate">{label}</span>
        <span className="font-normal text-fg-subtle tabular-nums">{section.tasks.length}</span>
        {section.note && (
          <span className="ml-auto shrink-0 font-normal text-fg-subtle">{section.note}</span>
        )}
      </h2>
    );
  }
  if (item.kind === "project-header")
    return (
      <h2
        data-slot="task-project-group"
        className={cn(
          "relative m-0 flex h-8 items-center gap-2.5 rounded-row bg-fill-faint px-3 text-body font-semibold text-fg",
          selection && "pl-10",
        )}
      >
        {checkbox}
        <TaskProjectLabel project={item.project} />
        <span className="font-normal text-fg-subtle tabular-nums">{String(item.count)}</span>
      </h2>
    );
  if (item.kind === "open-header")
    return (
      <div className="pt-2 pb-0.5 first:pt-0">
        <h2
          data-slot="task-group-header"
          data-status-id={item.group.statusId}
          data-category={item.group.category}
          className={cn(
            "relative m-0 flex h-8 items-center gap-2.5 rounded-row bg-fill-faint px-3 text-body font-semibold text-fg",
            selection && "pl-10",
          )}
        >
          {checkbox}
          <TaskStatusGlyph status={item.group.status} statuses={statuses} />
          <span>{item.group.name}</span>
          <span className="font-normal text-fg-subtle tabular-nums">
            {String(item.group.count)}
          </span>
        </h2>
      </div>
    );
  return (
    <div className="relative flex items-center pt-1 pb-0.5">
      {checkbox}
      <button
        type="button"
        data-slot="task-folded-group"
        data-status-id={item.group.statusId}
        data-category={item.group.category}
        aria-expanded={item.expanded}
        onClick={() => onToggleClosed(item.group.statusId)}
        className={cn(
          "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-row border-0 bg-transparent px-3 text-left text-body text-fg-muted outline-none hover:bg-fill-faint focus-visible:ring-2 focus-visible:ring-line-focus",
          selection && "pl-10",
        )}
      >
        <TaskStatusGlyph status={item.group.status} statuses={statuses} />
        <span className="font-semibold">{item.group.name}</span>
        <span className="text-fg-subtle tabular-nums">{String(item.group.count)}</span>
        {item.expanded ? (
          <ChevronDown aria-hidden="true" className="size-3 text-fg-subtle" />
        ) : (
          <ChevronRight aria-hidden="true" className="size-3 text-fg-subtle" />
        )}
      </button>
    </div>
  );
}
