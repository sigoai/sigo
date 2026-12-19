import type { SubTaskDisplayMode, TaskLabelGroupRow, TaskOrdering } from "@sigo/tasks/contract";
import { SlidersHorizontal } from "lucide-react";

import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuCheckboxItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import { labelGroupingValue, type TaskGrouping } from "./task-label-grouping.ts";
import { FILTER_CHIP_CLASS } from "./task-list-filters.ts";

const SUB_TASK_OPTIONS = [
  { value: "nested", label: "Nested", description: "Indented under their parent" },
  { value: "flat", label: "Flat", description: "One row each, with the parent's title" },
  { value: "hidden", label: "Hidden", description: "Only top-level Tasks" },
] as const;

const ORDERING_OPTIONS = [
  { value: "manual", label: "Manual", description: "Drag to arrange. Shared with everyone" },
  { value: "priority", label: "Priority", description: undefined },
  { value: "dueDate", label: "Due date", description: undefined },
  { value: "updated", label: "Last updated", description: undefined },
  { value: "created", label: "Created", description: undefined },
] as const;

export function TaskDisplayMenu({
  grouping,
  ordering,
  onOrderingChange,
  groups,
  showProject,
  layout,
  showEmptyColumns,
  onShowEmptyColumnsChange,
  showCompleted,
  onShowCompletedChange,
  onGroupingChange,
  subTasks,
  onSubTasksChange,
}: {
  readonly grouping?: TaskGrouping | undefined;
  readonly ordering: TaskOrdering;
  readonly onOrderingChange: (ordering: TaskOrdering) => void;
  readonly groups?: readonly TaskLabelGroupRow[] | undefined;
  readonly showProject?: boolean | undefined;
  readonly layout?: "list" | "kanban" | undefined;
  readonly showEmptyColumns?: boolean | undefined;
  readonly onShowEmptyColumnsChange?: ((next: boolean) => void) | undefined;
  readonly showCompleted?: boolean | undefined;
  readonly onShowCompletedChange?: ((next: boolean) => void) | undefined;
  readonly onGroupingChange: (grouping: TaskGrouping) => void;
  readonly subTasks: SubTaskDisplayMode;
  readonly onSubTasksChange: (mode: SubTaskDisplayMode) => void;
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(FILTER_CHIP_CLASS, "bg-fill-regular text-fg-muted hover:bg-fill-hover")}
        >
          <SlidersHorizontal aria-hidden="true" className="size-3.5" />
          Display
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" aria-label="Display">
        {grouping && (
          <>
            <DropdownMenuLabel>{layout === "kanban" ? "Columns" : "Grouping"}</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={grouping}>
              <DropdownMenuRadioItem value="status" onSelect={() => onGroupingChange("status")}>
                Status
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="priority" onSelect={() => onGroupingChange("priority")}>
                Priority
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="owner" onSelect={() => onGroupingChange("owner")}>
                Owner
              </DropdownMenuRadioItem>
              {showProject && (
                <DropdownMenuRadioItem value="project" onSelect={() => onGroupingChange("project")}>
                  Project
                </DropdownMenuRadioItem>
              )}
              <DropdownMenuRadioItem value="label" onSelect={() => onGroupingChange("label")}>
                Label
              </DropdownMenuRadioItem>
              {!!groups?.length && <DropdownMenuLabel>One label group</DropdownMenuLabel>}
              {groups?.map((group) => (
                <DropdownMenuRadioItem
                  key={group.id}
                  value={labelGroupingValue(group)}
                  onSelect={() => onGroupingChange(labelGroupingValue(group))}
                >
                  {group.name}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </>
        )}
        {layout === "kanban" && showEmptyColumns !== undefined && (
          <DropdownMenuCheckboxItem
            checked={showEmptyColumns}
            onCheckedChange={onShowEmptyColumnsChange}
          >
            Show empty columns
          </DropdownMenuCheckboxItem>
        )}
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <span>Ordering</span>
            <span className="ml-auto text-fg-subtle">
              {ORDERING_OPTIONS.find(({ value }) => value === ordering)?.label}
            </span>
          </DropdownMenuSubTrigger>
          <DropdownMenuPortal>
            <DropdownMenuSubContent aria-label="Ordering">
              <DropdownMenuRadioGroup value={ordering}>
                {ORDERING_OPTIONS.map(({ value, label, description }) => (
                  <DropdownMenuRadioItem
                    key={value}
                    value={value}
                    aria-label={label}
                    onSelect={() => onOrderingChange(value)}
                  >
                    <span className="flex flex-col">
                      <span>{label}</span>
                      {description && (
                        <span className="text-label text-fg-subtle">{description}</span>
                      )}
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuPortal>
        </DropdownMenuSub>
        {showCompleted === undefined ? (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <span>Sub-tasks</span>
              <span className="ml-auto text-fg-subtle">
                {SUB_TASK_OPTIONS.find(({ value }) => value === subTasks)?.label}
              </span>
            </DropdownMenuSubTrigger>
            <DropdownMenuPortal>
              <DropdownMenuSubContent aria-label="Sub-tasks">
                <DropdownMenuRadioGroup value={subTasks}>
                  {SUB_TASK_OPTIONS.map(({ value, label, description }) => (
                    <DropdownMenuRadioItem
                      key={value}
                      value={value}
                      aria-label={label}
                      onSelect={() => onSubTasksChange(value)}
                    >
                      <span className="flex flex-col">
                        <span>{label}</span>
                        <span className="text-label text-fg-subtle">{description}</span>
                      </span>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuPortal>
          </DropdownMenuSub>
        ) : (
          <DropdownMenuCheckboxItem checked={showCompleted} onCheckedChange={onShowCompletedChange}>
            Show completed
          </DropdownMenuCheckboxItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
