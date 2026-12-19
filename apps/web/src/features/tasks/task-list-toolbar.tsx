import {
  canBeTaskOwner,
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  type SubTaskDisplayMode,
  type TaskListFilters,
  type TaskListScope,
  type TaskOrdering,
  type TaskPriority,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { WorkspaceMember, WorkspaceProject } from "@sigo/workspaces/contract";
import { Check, Columns3, List, ListFilter } from "lucide-react";
import { Fragment, useRef, useState } from "react";

import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuPortal,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "../../ui/index.ts";
import { TaskDisplayMenu } from "./task-display-menu.tsx";
import type { useTaskGrouping } from "./task-display-preferences.ts";
import { TaskFilterButton, type FilterChoice } from "./task-filter-button.tsx";
import { TaskOwnerAvatar, TaskPriorityIcon } from "./task-glyphs.tsx";
import { TaskLabelFilterButton, type TaskLabelFilterOptions } from "./task-label-filter.tsx";
import { DUE_DATE_OPTIONS, FILTER_CHIP_CLASS, toggleInArray } from "./task-list-filters.ts";
import { TaskProjectOptions } from "./task-project-picker.tsx";
import { TaskStatusFilterButton } from "./task-status-filter.tsx";

export { hasActiveTaskFilters } from "./task-list-filters.ts";

export type TaskLayout = "list" | "kanban";

export interface TaskListToolbarProps {
  readonly scope: TaskListScope;
  readonly onScopeChange: (scope: TaskListScope) => void;
  readonly showViewSwitch: boolean;
  readonly filters: TaskListFilters;
  readonly onFiltersChange: (filters: TaskListFilters) => void;
  readonly statuses: readonly TaskStatusRow[];
  readonly statusCounts?: ReadonlyMap<string, number> | undefined;
  readonly members: readonly WorkspaceMember[];
  readonly openCount: number;
  readonly projects: readonly WorkspaceProject[];
  readonly groupingPreferences: ReturnType<typeof useTaskGrouping>;
  readonly ordering: TaskOrdering;
  readonly onOrderingChange: (ordering: TaskOrdering) => void;
  readonly isProjectList: boolean;
  readonly layout: TaskLayout;
  readonly subTasks: SubTaskDisplayMode;
  readonly onSubTasksChange: (mode: SubTaskDisplayMode) => void;
  readonly onLayoutChange: (layout: TaskLayout) => void;
  readonly labelFilter?: TaskLabelFilterOptions | undefined;
}

export function TaskListToolbar({
  scope,
  onScopeChange,
  showViewSwitch,
  filters,
  onFiltersChange,
  statuses,
  statusCounts,
  members,
  openCount,
  projects,
  groupingPreferences,
  ordering,
  onOrderingChange,
  isProjectList,
  layout,
  subTasks,
  onSubTasksChange,
  onLayoutChange,
  labelFilter,
}: TaskListToolbarProps) {
  const {
    grouping,
    swimlanes,
    groupByLabel,
    availableLabelGroups,
    showCompleted,
    showEmptyColumns,
    saveGrouping,
  } = groupingPreferences;
  const openedFromMenu = useRef(false);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const [statusOpen, setStatusOpen] = useState(false);
  const ownerNames = (filters.ownerIds ?? []).map((id) =>
    id === null
      ? "Unassigned"
      : (members.find((member) => member.accountId === id)?.name ?? "Former member"),
  );
  const priorityNames = (filters.priorities ?? []).map(
    (priority) => TASK_PRIORITY_LABELS[priority],
  );
  const activeDueOption = DUE_DATE_OPTIONS.find((item) => item.value === filters.dueDate);
  const projectName = projects.find((project) => project.id === filters.projectIds?.[0])?.name;
  const eligibleOwners = members.filter((member) => canBeTaskOwner(member.role));

  const choices: FilterChoice[] = [
    {
      name: "Owner",
      summary: ownerNames.join(", "),
      clear: () => onFiltersChange({ ...filters, ownerIds: undefined }),
      items: (
        <>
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
        </>
      ),
    },
    {
      name: "Priority",
      summary: priorityNames.join(", "),
      clear: () => onFiltersChange({ ...filters, priorities: undefined }),
      items: (
        <>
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
        </>
      ),
    },
    {
      name: "Due date",
      summary: activeDueOption?.label,
      clear: () => onFiltersChange({ ...filters, dueDate: undefined }),
      items: (
        <>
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
        </>
      ),
    },
  ];
  if (!isProjectList && projects.length > 0) {
    choices.push({
      name: "Project",
      summary: projectName,
      clear: () => onFiltersChange({ ...filters, projectIds: undefined }),
      items: (
        <TaskProjectOptions
          projects={projects}
          projectId={filters.projectIds?.[0] ?? null}
          onChange={(id) => onFiltersChange({ ...filters, projectIds: id ? [id] : undefined })}
          emptyLabel="Any Project"
          keepOpenOnSelect
        />
      ),
    });
  }
  const statusFilter = {
    statuses,
    counts: statusCounts ?? new Map<string, number>(),
    value: filters.statusIds,
    open: statusOpen,
    onOpenChange: setStatusOpen,
    onChange: (statusIds: readonly string[] | undefined) =>
      onFiltersChange({ ...filters, statusIds }),
    onClear: () => onFiltersChange({ ...filters, statusIds: undefined }),
  };

  return (
    <div className="@container">
      <header
        data-slot="task-list-header"
        role="toolbar"
        aria-label="Filters"
        className="flex h-12 min-w-0 flex-none items-center gap-1.5 pr-3 pl-4"
      >
        {showViewSwitch && (
          <div role="radiogroup" aria-label="View" className={cn(SEGMENT_GROUP_CLASS, "mr-1.5")}>
            {(["mine", "all"] as const).map((option) => (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={scope === option}
                onClick={() => onScopeChange(option)}
                className={segmentClass(scope === option, "px-3")}
              >
                {option === "mine" ? "My tasks" : "All tasks"}
              </button>
            ))}
          </div>
        )}
        <div className="flex min-w-0 items-center gap-1.5">
          {choices.map((choice) => (
            <Fragment key={choice.name}>
              <TaskFilterButton choice={choice} />
              {choice.name === "Owner" && <TaskStatusFilterButton options={statusFilter} />}
            </Fragment>
          ))}
          {labelFilter && (
            <TaskLabelFilterButton
              options={labelFilter}
              restoreFocus={() => {
                if (!openedFromMenu.current) return false;
                openedFromMenu.current = false;
                menuTrigger.current?.focus();
                return true;
              }}
            />
          )}
        </div>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              ref={menuTrigger}
              className={cn(
                FILTER_CHIP_CLASS,
                "flex-none bg-transparent text-fg-muted hover:bg-fill-hover",
              )}
            >
              <ListFilter aria-hidden="true" className="size-3.5" />
              Filter
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            aria-label="Filter Tasks"
            onCloseAutoFocus={(event) => {
              if (openedFromMenu.current) event.preventDefault();
            }}
          >
            {choices.map((choice) => (
              <Fragment key={choice.name}>
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>{choice.name}</DropdownMenuSubTrigger>
                  <DropdownMenuPortal>
                    <DropdownMenuSubContent aria-label={`Filter by ${choice.name.toLowerCase()}`}>
                      {choice.items}
                    </DropdownMenuSubContent>
                  </DropdownMenuPortal>
                </DropdownMenuSub>
                {choice.name === "Owner" && (
                  <DropdownMenuItem onSelect={() => setStatusOpen(true)}>Status</DropdownMenuItem>
                )}
              </Fragment>
            ))}
            {labelFilter && (
              <DropdownMenuItem
                onSelect={() => {
                  openedFromMenu.current = true;
                  labelFilter.onOpenChange(true);
                }}
              >
                Labels
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        <span className="flex-1" />
        <span className="hidden flex-none px-1.5 text-label text-fg-subtle tabular-nums @min-[38rem]:inline">
          {String(openCount)} open
        </span>
        <div role="radiogroup" aria-label="Layout" className={SEGMENT_GROUP_CLASS}>
          {(
            [
              { id: "list", name: "List", Icon: List },
              { id: "kanban", name: "Kanban", Icon: Columns3 },
            ] as const
          ).map(({ id, name, Icon }) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={layout === id}
              aria-label={name}
              title={name}
              onClick={() => onLayoutChange(id)}
              className={segmentClass(layout === id, "grid w-7 place-items-center p-0")}
            >
              <Icon aria-hidden="true" className="size-3.5" />
            </button>
          ))}
        </div>
        <TaskDisplayMenu
          ordering={ordering}
          onOrderingChange={onOrderingChange}
          grouping={grouping}
          swimlanes={swimlanes}
          onSwimlanesChange={(next) => saveGrouping({ swimlanes: next })}
          layout={layout}
          showEmptyColumns={showEmptyColumns}
          onShowEmptyColumnsChange={(next) => saveGrouping({ showEmptyColumns: next })}
          groups={availableLabelGroups}
          showProject={!isProjectList || layout === "kanban"}
          showCompleted={
            groupByLabel || (layout === "kanban" && swimlanes === "label")
              ? showCompleted
              : undefined
          }
          onShowCompletedChange={(next) => saveGrouping({ showCompleted: next })}
          onGroupingChange={(next) => saveGrouping({ grouping: next })}
          subTasks={subTasks}
          onSubTasksChange={onSubTasksChange}
        />
      </header>
    </div>
  );
}

const SEGMENT_GROUP_CLASS =
  "flex h-7 flex-none items-center gap-0.5 rounded-capsule bg-fill-segment p-0.5";

function segmentClass(active: boolean, className: string) {
  return cn(
    "h-6 cursor-pointer rounded-capsule border-0 text-label outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
    active
      ? "bg-fill-segment-on font-semibold text-fg"
      : "bg-transparent text-fg-muted hover:text-fg",
    className,
  );
}
