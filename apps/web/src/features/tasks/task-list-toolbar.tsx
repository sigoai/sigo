import {
  canBeTaskOwner,
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  type TaskDueDateFilter,
  type TaskListFilters,
  type TaskListScope,
  type TaskPriority,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { WorkspaceMember, WorkspaceProject } from "@sigo/workspaces/contract";
import { Check, ChevronDown, ListFilter, SlidersHorizontal, X } from "lucide-react";
import { useState } from "react";

import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import { TaskOwnerAvatar, TaskPriorityIcon, TaskStatusGlyph } from "./task-glyphs.tsx";
import { TaskProjectPicker } from "./task-project-picker.tsx";

// Task list header (`My tasks` / `All tasks`) and filter bar (`Owner`, `Status`, `Priority`, `Due date`)
// matching DeskTaskList and Decision 0124 v1 scope.

const DUE_DATE_OPTIONS: readonly { readonly value: TaskDueDateFilter; readonly label: string }[] = [
  { value: "overdue", label: "Overdue" },
  { value: "due_soon", label: "Due within 7 days" },
  { value: "has_due_date", label: "Has due date" },
  { value: "no_due_date", label: "No due date" },
] as const;

const FILTER_CHIP_CLASS =
  "inline-flex h-6.5 cursor-pointer items-center gap-1.5 rounded-capsule border-0 pr-2.5 pl-2.75 text-label outline-none focus-visible:ring-2 focus-visible:ring-line-focus";

function toggleInArray<T>(list: readonly T[] | undefined, value: T): readonly T[] | undefined {
  const current = list ?? [];
  const next = current.includes(value)
    ? current.filter((item) => item !== value)
    : [...current, value];
  return next.length > 0 ? next : undefined;
}

export function hasActiveTaskFilters(filters: TaskListFilters): boolean {
  return (
    (filters.statusIds !== undefined && filters.statusIds.length > 0) ||
    (filters.priorities !== undefined && filters.priorities.length > 0) ||
    (filters.ownerIds !== undefined && filters.ownerIds.length > 0) ||
    filters.dueDate !== undefined ||
    Boolean(filters.projectIds?.length)
  );
}

export type TaskGrouping = "status" | "project";
export type TaskLayout = "list" | "kanban";

export interface TaskListToolbarProps {
  readonly scope: TaskListScope;
  readonly onScopeChange: (scope: TaskListScope) => void;
  readonly showViewSwitch: boolean;
  readonly filters: TaskListFilters;
  readonly onFiltersChange: (filters: TaskListFilters) => void;
  readonly statuses: readonly TaskStatusRow[];
  readonly members: readonly WorkspaceMember[];
  readonly openCount: number;
  readonly projects: readonly WorkspaceProject[];
  readonly grouping: TaskGrouping;
  readonly onGroupingChange: (grouping: TaskGrouping) => void;
  readonly projectLayout?: TaskLayout | undefined;
  readonly onLayoutChange: (layout: TaskLayout) => void;
}

export function TaskListToolbar({
  scope,
  onScopeChange,
  showViewSwitch,
  filters,
  onFiltersChange,
  statuses,
  members,
  openCount,
  projects,
  grouping,
  onGroupingChange,
  projectLayout,
  onLayoutChange,
}: TaskListToolbarProps) {
  const [projectFiltersOpen, setProjectFiltersOpen] = useState(false);
  const eligibleOwners = members.filter((member) => canBeTaskOwner(member.role));
  const ownerCount = filters.ownerIds?.length ?? 0;
  const statusCount = filters.statusIds?.length ?? 0;
  const priorityCount = filters.priorities?.length ?? 0;
  const activeDueOption = DUE_DATE_OPTIONS.find((item) => item.value === filters.dueDate);
  const filtersActive = hasActiveTaskFilters(filters);

  return (
    <>
      {showViewSwitch && (
        <header className="flex h-11 flex-none items-center gap-3 pr-3 pl-4">
          <div
            role="radiogroup"
            aria-label="View"
            className="flex h-7 items-center gap-0.5 rounded-capsule bg-fill-regular p-0.5"
          >
            <button
              type="button"
              role="radio"
              aria-checked={scope === "mine"}
              onClick={() => onScopeChange("mine")}
              className={cn(
                "h-6 cursor-pointer rounded-capsule border-0 px-3 text-label outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
                scope === "mine"
                  ? "bg-fill-segment-on font-semibold text-fg"
                  : "bg-transparent text-fg-muted hover:text-fg",
              )}
            >
              My tasks
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={scope === "all"}
              onClick={() => onScopeChange("all")}
              className={cn(
                "h-6 cursor-pointer rounded-capsule border-0 px-3 text-label outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
                scope === "all"
                  ? "bg-fill-segment-on font-semibold text-fg"
                  : "bg-transparent text-fg-muted hover:text-fg",
              )}
            >
              All tasks
            </button>
          </div>
        </header>
      )}

      {projectLayout && (
        <div className="flex h-11 flex-none items-center gap-1.5 px-1">
          <div
            role="radiogroup"
            aria-label="Layout"
            className="flex h-7 items-center gap-0.5 rounded-capsule bg-fill-regular p-0.5"
          >
            {(["list", "kanban"] as const).map((layout) => (
              <button
                key={layout}
                type="button"
                role="radio"
                aria-checked={projectLayout === layout}
                className={cn(
                  "h-6 cursor-pointer rounded-capsule border-0 px-2.5 text-label outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
                  projectLayout === layout
                    ? "bg-fill-segment-on font-semibold text-fg"
                    : "bg-transparent text-fg-muted hover:text-fg",
                )}
                onClick={() => onLayoutChange(layout)}
              >
                {layout === "list" ? "List" : "Kanban"}
              </button>
            ))}
          </div>
          <button
            type="button"
            aria-expanded={projectFiltersOpen}
            className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-inner border-0 bg-transparent px-2.5 text-label text-fg-muted hover:bg-fill-regular focus-visible:ring-2 focus-visible:ring-line-focus"
            onClick={() => setProjectFiltersOpen(!projectFiltersOpen)}
          >
            <ListFilter aria-hidden="true" className="size-3.5" />
            Filter
          </button>
        </div>
      )}
      <div
        role="toolbar"
        aria-label="Filters"
        className={cn(
          "flex h-10 flex-none items-center gap-1.5 pr-3 pl-4",
          projectLayout && !projectFiltersOpen && "hidden",
        )}
      >
        {/* Owner filter */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className={cn(
                FILTER_CHIP_CLASS,
                ownerCount > 0
                  ? "bg-fill-selected font-medium text-fg"
                  : "bg-fill-regular text-fg-subtle hover:bg-fill-strong hover:text-fg",
              )}
            >
              <span>{ownerCount > 0 ? `Owner (${String(ownerCount)})` : "Owner"}</span>
              <ChevronDown aria-hidden="true" className="size-2.5 text-fg-subtle" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" aria-label="Filter by owner" className="w-56">
            <DropdownMenuItem
              onSelect={(event) => {
                event.preventDefault();
                onFiltersChange({
                  ...filters,
                  ownerIds: toggleInArray<string | null>(filters.ownerIds, null),
                });
              }}
              className="flex items-center gap-2"
            >
              <TaskOwnerAvatar name={null} size="xs" withRole={false} />
              <span className="flex-1 text-fg-muted">Unassigned</span>
              {filters.ownerIds?.includes(null) && (
                <Check aria-hidden="true" className="size-3.5 text-accent" />
              )}
            </DropdownMenuItem>
            {eligibleOwners.map((member) => {
              const selected = filters.ownerIds?.includes(member.accountId) ?? false;
              return (
                <DropdownMenuItem
                  key={member.accountId}
                  onSelect={(event) => {
                    event.preventDefault();
                    onFiltersChange({
                      ...filters,
                      ownerIds: toggleInArray<string | null>(filters.ownerIds, member.accountId),
                    });
                  }}
                  className="flex items-center gap-2"
                >
                  <TaskOwnerAvatar name={member.name} size="xs" withRole={false} />
                  <span className="flex-1 truncate">
                    {member.name}
                    {member.you ? " (you)" : ""}
                  </span>
                  {selected && <Check aria-hidden="true" className="size-3.5 text-accent" />}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>

        {/* Status filter */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className={cn(
                FILTER_CHIP_CLASS,
                statusCount > 0
                  ? "bg-fill-selected font-medium text-fg"
                  : "bg-fill-regular text-fg-subtle hover:bg-fill-strong hover:text-fg",
              )}
            >
              <span>{statusCount > 0 ? `Status (${String(statusCount)})` : "Status"}</span>
              <ChevronDown aria-hidden="true" className="size-2.5 text-fg-subtle" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" aria-label="Filter by status" className="w-52">
            {statuses.map((status) => {
              const selected = filters.statusIds?.includes(status.id) ?? false;
              return (
                <DropdownMenuItem
                  key={status.id}
                  onSelect={(event) => {
                    event.preventDefault();
                    onFiltersChange({
                      ...filters,
                      statusIds: toggleInArray(filters.statusIds, status.id),
                    });
                  }}
                  className="flex items-center gap-2"
                >
                  <TaskStatusGlyph status={status} size="sm" />
                  <span className="flex-1 truncate">{status.name}</span>
                  {selected && <Check aria-hidden="true" className="size-3.5 text-accent" />}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>

        {/* Priority filter */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className={cn(
                FILTER_CHIP_CLASS,
                priorityCount > 0
                  ? "bg-fill-selected font-medium text-fg"
                  : "bg-fill-regular text-fg-subtle hover:bg-fill-strong hover:text-fg",
              )}
            >
              <span>{priorityCount > 0 ? `Priority (${String(priorityCount)})` : "Priority"}</span>
              <ChevronDown aria-hidden="true" className="size-2.5 text-fg-subtle" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" aria-label="Filter by priority" className="w-44">
            {TASK_PRIORITIES.map((priority: TaskPriority) => {
              const selected = filters.priorities?.includes(priority) ?? false;
              return (
                <DropdownMenuItem
                  key={priority}
                  onSelect={(event) => {
                    event.preventDefault();
                    onFiltersChange({
                      ...filters,
                      priorities: toggleInArray(filters.priorities, priority),
                    });
                  }}
                  className="flex items-center gap-2"
                >
                  <TaskPriorityIcon priority={priority} size="sm" withRole={false} />
                  <span className="flex-1">{TASK_PRIORITY_LABELS[priority]}</span>
                  {selected && <Check aria-hidden="true" className="size-3.5 text-accent" />}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>

        {/* Due date filter */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className={cn(
                FILTER_CHIP_CLASS,
                activeDueOption
                  ? "bg-fill-selected font-medium text-fg"
                  : "bg-fill-regular text-fg-subtle hover:bg-fill-strong hover:text-fg",
              )}
            >
              <span>{activeDueOption ? activeDueOption.label : "Due date"}</span>
              <ChevronDown aria-hidden="true" className="size-2.5 text-fg-subtle" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" aria-label="Filter by due date" className="w-48">
            {DUE_DATE_OPTIONS.map((option) => {
              const selected = filters.dueDate === option.value;
              return (
                <DropdownMenuItem
                  key={option.value}
                  onSelect={() => {
                    onFiltersChange({
                      ...filters,
                      dueDate: selected ? undefined : option.value,
                    });
                  }}
                  className="flex items-center gap-2"
                >
                  <span className="flex-1">{option.label}</span>
                  {selected && <Check aria-hidden="true" className="size-3.5 text-accent" />}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>

        {!projectLayout && projects.length > 0 && (
          <TaskProjectPicker
            projects={projects}
            projectId={filters.projectIds?.[0] ?? null}
            onChange={(id) => onFiltersChange({ ...filters, projectIds: id ? [id] : undefined })}
            emptyLabel="Any Project"
            keepOpenOnSelect
          />
        )}

        {filtersActive && (
          <button
            type="button"
            onClick={() => onFiltersChange({})}
            className="inline-flex h-6.5 cursor-pointer items-center gap-1 rounded-capsule border-0 bg-transparent px-2 text-label text-fg-muted outline-none hover:bg-fill-regular hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            <X aria-hidden="true" className="size-3" />
            <span>Clear</span>
          </button>
        )}

        <span className="flex-1" />
        <span className="pr-1 text-label text-fg-subtle tabular-nums">
          {String(openCount)} open
        </span>
        {!projectLayout && (projects.length > 0 || grouping === "project") && (
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="Display"
                className={cn(
                  FILTER_CHIP_CLASS,
                  "bg-fill-regular text-fg-muted hover:bg-fill-hover",
                )}
              >
                <SlidersHorizontal aria-hidden="true" className="size-3.5" />
                Display
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" aria-label="Display">
              <DropdownMenuLabel>Group by</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={grouping}
                onValueChange={(value) =>
                  onGroupingChange(value === "project" ? "project" : "status")
                }
              >
                <DropdownMenuRadioItem value="status" onSelect={(event) => event.preventDefault()}>
                  Status
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="project" onSelect={(event) => event.preventDefault()}>
                  Project
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </>
  );
}
