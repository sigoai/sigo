import {
  canBeTaskOwner,
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  type SubTaskDisplayMode,
  type TaskListFilters,
  type TaskListScope,
  type TaskPriority,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { WorkspaceMember, WorkspaceProject } from "@sigo/workspaces/contract";
import { Check, ChevronDown, Columns3, List, ListFilter, X } from "lucide-react";
import type { ReactNode } from "react";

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
import { TaskOwnerAvatar, TaskPriorityIcon, TaskStatusGlyph } from "./task-glyphs.tsx";
import { DUE_DATE_OPTIONS, FILTER_CHIP_CLASS, toggleInArray } from "./task-list-filters.ts";
import { TaskProjectOptions } from "./task-project-picker.tsx";

export { hasActiveTaskFilters } from "./task-list-filters.ts";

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
  readonly isProjectList: boolean;
  readonly layout: TaskLayout;
  readonly subTasks: SubTaskDisplayMode;
  readonly onSubTasksChange: (mode: SubTaskDisplayMode) => void;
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
  isProjectList,
  layout,
  subTasks,
  onSubTasksChange,
  onLayoutChange,
}: TaskListToolbarProps) {
  const ownerNames = (filters.ownerIds ?? []).map((id) =>
    id === null
      ? "Unassigned"
      : (members.find((member) => member.accountId === id)?.name ?? "Former member"),
  );
  const statusNames = (filters.statusIds ?? []).map(
    (id) => statuses.find((status) => status.id === id)?.name ?? id,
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
      name: "Status",
      summary: statusNames.join(", "),
      clear: () => onFiltersChange({ ...filters, statusIds: undefined }),
      items: (
        <>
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
            <TaskFilterButton key={choice.name} choice={choice} />
          ))}
        </div>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className={cn(
                FILTER_CHIP_CLASS,
                "flex-none bg-transparent text-fg-muted hover:bg-fill-hover",
              )}
            >
              <ListFilter aria-hidden="true" className="size-3.5" />
              Filter
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" aria-label="Filter Tasks">
            {choices.map((choice) => (
              <DropdownMenuSub key={choice.name}>
                <DropdownMenuSubTrigger>{choice.name}</DropdownMenuSubTrigger>
                <DropdownMenuPortal>
                  <DropdownMenuSubContent aria-label={`Filter by ${choice.name.toLowerCase()}`}>
                    {choice.items}
                  </DropdownMenuSubContent>
                </DropdownMenuPortal>
              </DropdownMenuSub>
            ))}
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
          grouping={
            !isProjectList && layout === "list" && (projects.length > 0 || grouping === "project")
              ? grouping
              : undefined
          }
          onGroupingChange={onGroupingChange}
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

interface FilterChoice {
  readonly name: string;
  readonly summary: string | undefined;
  readonly clear: () => void;
  readonly items: ReactNode;
}

function TaskFilterButton({ choice }: { readonly choice: FilterChoice }) {
  const { name, summary, clear, items } = choice;
  const label = summary ? `${name} ${summary}` : name;
  return (
    <div
      className={cn(
        "min-w-0 items-center",
        summary ? "flex rounded-capsule bg-fill-selected" : "hidden flex-none @min-[56rem]:flex",
      )}
    >
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={label}
            title={label}
            className={cn(
              FILTER_CHIP_CLASS,
              "min-w-0 whitespace-nowrap",
              summary
                ? "gap-1 bg-transparent pr-1 text-fg"
                : "bg-fill-regular text-fg-muted hover:bg-fill-hover",
            )}
          >
            <span className={summary ? "text-fg-muted" : undefined}>{name}</span>
            {summary ? (
              <span className="truncate font-medium">{summary}</span>
            ) : (
              <ChevronDown aria-hidden="true" className="size-2.5 flex-none text-fg-subtle" />
            )}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          aria-label={`Filter by ${name.toLowerCase()}`}
          className="w-56"
        >
          {items}
        </DropdownMenuContent>
      </DropdownMenu>
      {summary && (
        <button
          type="button"
          aria-label={`Clear the ${name} filter`}
          onClick={clear}
          className="mr-0.5 grid size-5.5 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent p-0 text-fg-muted outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <X aria-hidden="true" className="size-2.5" />
        </button>
      )}
    </div>
  );
}
