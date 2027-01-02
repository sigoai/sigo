import {
  hasActiveTaskFilters,
  taskStatusFilterFrom,
  taskStatusFilterIds,
  type TaskListFilters,
  type TaskStatusRow,
  type TaskViewLayout,
} from "@sigo/tasks/contract";
import type { WorkspaceMember, WorkspaceProject } from "@sigo/workspaces/contract";
import { Columns3, List, ListFilter } from "lucide-react";
import { useRef, useState } from "react";

import { cn, DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../../ui/index.ts";
import { TaskDisplayMenu } from "./task-display-menu.tsx";
import { useShowLastChange, type TaskGroupingPreferences } from "./task-display-preferences.ts";
import { FilterChip, FilterMenuItem } from "./task-filter-choice.tsx";
import { taskFilterChoices } from "./task-filter-choices.tsx";
import { TaskFindCount, TaskFindField, type TaskFindFieldProps } from "./task-find-field.tsx";
import type { TaskLabelFilterOptions } from "./task-label-filter.tsx";
import { FILTER_CHIP_CLASS } from "./task-list-filters.ts";
import type { TaskStatusFilterOptions } from "./task-status-filter.tsx";
import type { TaskViewActions } from "./task-view-actions.ts";
import type { TaskViewFormTarget } from "./task-view-form.tsx";
import { TaskViewSaveControls } from "./task-view-save.tsx";
import { TaskViewTabs } from "./task-view-tabs.tsx";
import type { OpenTaskView } from "./use-task-view.ts";

export interface TaskListToolbarProps {
  readonly view: OpenTaskView;
  /** Absent for someone who may look at Views but not change them. */
  readonly viewActions: TaskViewActions | undefined;
  readonly onFiltersChange: (filters: TaskListFilters) => void;
  readonly onLayoutChange: (layout: TaskViewLayout) => void;
  readonly workspaceName: string;
  readonly currentAccountId: string | null;
  readonly statuses: readonly TaskStatusRow[];
  readonly statusCounts?: ReadonlyMap<string, number> | undefined;
  readonly members: readonly WorkspaceMember[];
  readonly openCount: number;
  readonly projects: readonly WorkspaceProject[];
  readonly groupingPreferences: TaskGroupingPreferences;
  readonly isProjectList: boolean;
  readonly labelFilter: TaskLabelFilterOptions;
  readonly find: TaskFindFieldProps;
  /** Set while `Find in view` has a text. */
  readonly found: { readonly count: number; readonly viewCount: number } | undefined;
}

export function TaskListToolbar({
  view,
  viewActions,
  onFiltersChange,
  onLayoutChange,
  workspaceName,
  currentAccountId,
  statuses,
  statusCounts,
  members,
  openCount,
  projects,
  groupingPreferences,
  isProjectList,
  labelFilter,
  find,
  found,
}: TaskListToolbarProps) {
  const { filters, layout, ordering, subTasks } = view.definition;
  const {
    grouping,
    swimlanes,
    groupByLabel,
    availableLabelGroups,
    showCompleted,
    showEmptyColumns,
  } = groupingPreferences;
  const { showLastChange, setShowLastChange } = useShowLastChange();
  const openedFromMenu = useRef(false);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const [assigneeOpen, setAssigneeOpen] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);
  const [viewForm, setViewForm] = useState<TaskViewFormTarget | null>(null);
  // A picker opened from the Filter menu hangs on a chip that may be gone when it closes.
  const restoreMenuFocus = () => {
    if (!openedFromMenu.current) return false;
    openedFromMenu.current = false;
    menuTrigger.current?.focus();
    return true;
  };
  const statusFilter: TaskStatusFilterOptions = {
    statuses,
    counts: statusCounts ?? new Map<string, number>(),
    value: taskStatusFilterIds(filters, statuses),
    open: statusOpen,
    onOpenChange: setStatusOpen,
    onChange: (statusIds: readonly string[] | undefined) =>
      onFiltersChange({ ...filters, ...taskStatusFilterFrom(statusIds, statuses) }),
    onClear: () => onFiltersChange({ ...filters, statusIds: undefined, categories: undefined }),
  };
  const choices = taskFilterChoices({
    filters,
    onFiltersChange,
    members,
    projects: isProjectList ? undefined : projects,
    assigneePicker: { open: assigneeOpen, onOpenChange: setAssigneeOpen },
    statusFilter,
    labelFilter,
  });
  // A built-in View says what it shows by its name. Any other filter stands in a second row.
  const secondRow =
    view.changed ||
    assigneeOpen ||
    statusOpen ||
    labelFilter.open ||
    ((isProjectList || view.open.saved !== undefined) && hasActiveTaskFilters(filters));

  return (
    <div data-slot="task-list-toolbar" className="@container flex-none">
      <header
        data-slot="task-list-header"
        className="flex h-12 min-w-0 items-center gap-1.5 pr-3 pl-3"
      >
        {isProjectList ? (
          <span className="flex-1" />
        ) : (
          <TaskViewTabs
            view={view}
            actions={viewActions}
            workspaceName={workspaceName}
            currentAccountId={currentAccountId}
            form={viewForm}
            onFormChange={setViewForm}
          />
        )}
        <TaskFindField {...find} />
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
            align="end"
            aria-label="Filter Tasks"
            onCloseAutoFocus={(event) => {
              if (openedFromMenu.current) event.preventDefault();
            }}
          >
            {choices.map((choice) => (
              <FilterMenuItem
                key={choice.name}
                choice={choice}
                onOpenPicker={() => {
                  openedFromMenu.current = true;
                }}
              />
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        {found ? (
          <TaskFindCount found={found.count} viewCount={found.viewCount} />
        ) : (
          <span className="hidden flex-none px-1.5 text-label text-fg-subtle tabular-nums @min-[38rem]:inline">
            {String(openCount)} open
          </span>
        )}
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
          onOrderingChange={(next) => view.change({ ordering: next })}
          grouping={grouping}
          swimlanes={swimlanes}
          onSwimlanesChange={(next) => view.change({ swimlanes: next })}
          layout={layout}
          showEmptyColumns={showEmptyColumns}
          onShowEmptyColumnsChange={(next) => view.change({ showEmptyColumns: next })}
          groups={availableLabelGroups}
          showProject={!isProjectList || layout === "kanban"}
          showCompleted={
            groupByLabel || (layout === "kanban" && swimlanes === "label")
              ? showCompleted
              : undefined
          }
          onShowCompletedChange={(next) => view.change({ showCompleted: next })}
          onGroupingChange={(next) => view.change({ grouping: next })}
          subTasks={subTasks}
          onSubTasksChange={(next) => view.change({ subTasks: next })}
          showLastChange={showLastChange}
          onShowLastChangeChange={setShowLastChange}
        />
      </header>
      {secondRow && (
        <div
          role="toolbar"
          aria-label="Filters"
          className="flex min-h-9 flex-wrap items-center gap-1.5 px-4 pb-2"
        >
          {choices.map((choice) => (
            <FilterChip key={choice.name} choice={choice} restoreFocus={restoreMenuFocus} />
          ))}
          <span className="flex-1" />
          {view.changed && !isProjectList && (
            <TaskViewSaveControls
              view={view}
              actions={viewActions}
              onSaveAs={() => setViewForm({ kind: "create" })}
            />
          )}
        </div>
      )}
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
