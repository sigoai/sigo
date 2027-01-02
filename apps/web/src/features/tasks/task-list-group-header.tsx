import { taskPrioritySchema, type TaskStatusRow } from "@sigo/tasks/contract";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "../../ui/index.ts";
import { TaskAssigneeAvatar, TaskPriorityIcon, TaskStatusGlyph } from "./task-glyphs.tsx";
import { TaskLabelDot } from "./task-label-chip.tsx";
import type { VirtualListItem } from "./task-list-items.ts";
import { TaskProjectLabel } from "./task-project-picker.tsx";
import { TaskSelectionCheckbox } from "./task-selection-checkbox.tsx";
import type { TaskSelectionToggle } from "./use-task-list-selection.ts";

type HeaderItem = Exclude<VirtualListItem, { kind: "task" | "document" }>;
type HeaderSelection = TaskSelectionToggle & { readonly visible: boolean };

export function TaskListGroupHeader({
  item,
  statuses,
  onToggleClosed,
  selection,
}: {
  readonly item: HeaderItem;
  readonly statuses?: readonly TaskStatusRow[] | undefined;
  readonly selection?: HeaderSelection | undefined;
  readonly onToggleClosed: (statusId: string) => void;
}) {
  switch (item.kind) {
    case "updates-header":
      return <GroupHeading name={item.name} count={item.count} />;
    case "property-header": {
      const { group, name, tasks, viewCount } = item.column;
      const priority = taskPrioritySchema.safeParse(group.value ?? "none");
      return (
        <GroupHeading
          name={name}
          count={tasks.length}
          viewCount={viewCount}
          selection={selection}
          mark={
            group.dimension === "priority" && priority.success ? (
              <TaskPriorityIcon priority={priority.data} size="sm" />
            ) : group.dimension === "assignee" ? (
              <TaskAssigneeAvatar name={group.value === null ? null : name} size="sm" />
            ) : undefined
          }
        />
      );
    }
    case "label-header": {
      const { label, name, note, tasks, viewCount } = item.section;
      return (
        <GroupHeading
          name={name}
          count={tasks.length}
          viewCount={viewCount}
          note={note}
          selection={selection}
          mark={
            <span className="grid size-3.5 flex-none place-items-center">
              {label ? (
                <TaskLabelDot color={label.color} archived={label.archivedAt !== null} />
              ) : (
                <span
                  aria-hidden="true"
                  className="size-2.5 rounded-capsule border border-dashed border-fg-subtle"
                />
              )}
            </span>
          }
        />
      );
    }
    case "project-header":
      return (
        <GroupHeading
          data-slot="task-project-group"
          name={item.project?.name ?? "No Project"}
          title={<TaskProjectLabel project={item.project} />}
          count={item.count}
          viewCount={item.viewCount}
          selection={selection}
        />
      );
    case "open-header":
      return (
        <GroupHeading
          data-slot="task-group-header"
          data-status-id={item.group.statusId}
          data-category={item.group.category}
          name={item.group.name}
          count={item.group.count}
          viewCount={item.viewCount}
          selection={selection}
          mark={<TaskStatusGlyph status={item.group.status} statuses={statuses} />}
        />
      );
    case "closed-header":
      return (
        <div className="group relative flex items-center pt-1 pb-0.5">
          <GroupCheckbox name={item.group.name} selection={selection} />
          <button
            type="button"
            data-slot="task-folded-group"
            data-status-id={item.group.statusId}
            data-category={item.group.category}
            aria-expanded={item.expanded}
            onClick={() => onToggleClosed(item.group.statusId)}
            className={cn(
              "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-row border-0 bg-transparent pr-3 text-left text-body text-fg-muted outline-none hover:bg-fill-faint focus-visible:ring-2 focus-visible:ring-line-focus",
              selection ? "pl-13" : "pl-7",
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
}

/** Words and space, no bar (Design Decision 0264). The space is above, so a heading belongs to the rows below it. */
function GroupHeading({
  name,
  title,
  count,
  viewCount,
  note,
  mark,
  selection,
  ...slot
}: Omit<ComponentProps<"h2">, "title" | "className" | "children"> & {
  readonly name: string;
  /** Shown in place of the name. */
  readonly title?: ReactNode;
  readonly count: number;
  readonly viewCount?: number | undefined;
  readonly note?: string | undefined;
  readonly mark?: ReactNode;
  readonly selection?: HeaderSelection | undefined;
}) {
  return (
    <div className="pt-2.5">
      <h2
        {...slot}
        className={cn(
          "group relative m-0 flex h-8 items-center gap-2.5 pr-3 text-body font-semibold text-fg",
          selection ? "pl-13" : "pl-7",
        )}
      >
        <GroupCheckbox name={name} selection={selection} />
        {mark}
        {title ?? <span className="truncate">{name}</span>}
        <GroupCount count={count} viewCount={viewCount} />
        {note && <span className="ml-auto shrink-0 font-normal text-fg-subtle">{note}</span>}
      </h2>
    </div>
  );
}

/** How many Tasks a group or column has, or how many of them `Find in view` shows. */
export function GroupCount({
  count,
  viewCount,
}: {
  readonly count: number;
  readonly viewCount?: number | undefined;
}) {
  return (
    <span className="flex-none font-normal text-fg-subtle tabular-nums">
      {viewCount === undefined ? (
        String(count)
      ) : (
        <>
          <span aria-hidden="true">{`${String(count)} / ${String(viewCount)}`}</span>
          <span className="sr-only">{`${String(count)} of ${String(viewCount)}`}</span>
        </>
      )}
    </span>
  );
}

function GroupCheckbox({
  name,
  selection,
}: {
  readonly name: string;
  readonly selection: HeaderSelection | undefined;
}) {
  return (
    selection && (
      <TaskSelectionCheckbox
        label={`Select all in ${name}`}
        selection={selection}
        visible={selection.visible}
      />
    )
  );
}
