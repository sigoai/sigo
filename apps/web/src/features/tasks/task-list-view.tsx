import {
  TASK_PRIORITY_LABELS,
  type TaskListFilters,
  type TaskListScope,
  type TaskPriority,
  type TaskRow,
  type TaskStatusCategory,
} from "@sigo/tasks/contract";
import { useFilteredWorkspaceTasks, useWorkspaceTasks } from "@sigo/tasks/headless";
import { sortWorkspaceProjects, type WorkspaceProject } from "@sigo/workspaces/contract";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  isActiveProject,
  useWorkspaceProjects,
} from "../workspaces/projects/workspace-projects.ts";
import { ProjectTaskKanban } from "./project-task-kanban.tsx";
import { formatShortDueDate, TaskStatusGlyph } from "./task-glyphs.tsx";
import { TaskListEmptyState, TaskListFirstLoad } from "./task-list-first-load.tsx";
import {
  buildFallbackVirtualRows,
  formatTaskRefForToast,
  itemRowHeight,
} from "./task-list-items.ts";
import { TaskListRow, type ActiveRowPickerKind } from "./task-list-row.tsx";
import {
  hasActiveTaskFilters,
  TaskListToolbar,
  type TaskGrouping,
  type TaskLayout,
} from "./task-list-toolbar.tsx";
import { TaskProjectLabel } from "./task-project-picker.tsx";
import { TaskUndoToast } from "./task-undo-toast.tsx";
import { useTaskListKeyboard } from "./use-task-list-keyboard.ts";
import { useTaskListRows } from "./use-task-list-rows.ts";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

// Virtualized Workspace Task list matching DeskTaskList (Decisions 0071, 0072, 0073, 0124; SIGO-653).
// Renders category groups (Started -> Unstarted -> Backlog) and folded Completed / Canceled rows,
// My tasks / All tasks switch, 4 filters, keyboard navigation + S/P/A/Shift+D/C/Cmd+Z shortcuts,
// first-load progress bar (zero spinners), empty state, and floating Undo / rejection toast.

export interface TaskListViewProps {
  readonly onOpenTask: (task: TaskRow) => void;
  readonly onOpenProject?: ((project: WorkspaceProject) => void) | undefined;
  readonly fixedProjectId?: string | undefined;
  /** Optional deterministic clock override for tests and Gallery fixtures. */
  readonly now?: number | undefined;
  readonly initialScope?: TaskListScope | undefined;
}

export function TaskListView(props: TaskListViewProps) {
  const { workspace, isHydrating, isFirstLoad, loadProgress } = useWorkspaceTasksSession();

  // While hydrating an existing local IndexedDB replica (typically < 25 ms), render an empty canvas
  // without any skeleton or empty-state flash (Decision 0124).
  if (isHydrating) {
    return <div className="relative flex min-h-0 w-full flex-1 flex-col" />;
  }

  // First-load progress state: shown ONLY on first open of a Workspace on this device with an empty replica.
  // Returned BEFORE subscribing to `useFilteredWorkspaceTasks` so 10,000-Task snapshot streaming never sorts on progress ticks.
  if (isFirstLoad) {
    return <TaskListFirstLoad workspaceName={workspace.name} loadProgress={loadProgress} />;
  }

  return <TaskListLoaded {...props} />;
}

function TaskListLoaded({
  onOpenTask,
  onOpenProject,
  fixedProjectId,
  now: fixedNow,
  initialScope,
}: TaskListViewProps) {
  const {
    workspace,
    session,
    members,
    currentAccountId,
    canMutate,
    workspaceKey,
    toastNotice,
    newTaskOpen,
    openNewTask,
    taskProjectFilterId,
    setTaskProjectFilterId,
    updateTask,
    deleteTask,
    undoLast,
    dismissToast,
  } = useWorkspaceTasksSession();

  const [scope, setScope] = useState<TaskListScope>(canMutate ? (initialScope ?? "all") : "all");
  const [filters, setFilters] = useState<TaskListFilters>({});
  const [grouping, setGrouping] = useState<TaskGrouping>("status");
  const [layout, setLayout] = useState<TaskLayout>("list");
  const { items: projectRows } = useWorkspaceProjects(session);
  const projects = sortWorkspaceProjects(projectRows.filter(isActiveProject));
  const projectsById = new Map(projects.map((project) => [project.id, project]));
  const filterId =
    taskProjectFilterId && projectsById.has(taskProjectFilterId) ? taskProjectFilterId : undefined;
  const projectId = fixedProjectId ?? filterId;
  const projectFilters = filterId && !fixedProjectId ? [filterId] : undefined;
  const isProjectList = fixedProjectId !== undefined;
  const displayFilters = { ...filters, projectIds: projectFilters };

  function changeFilters({ projectIds, ...next }: TaskListFilters) {
    setFilters(next);
    if (!isProjectList) setTaskProjectFilterId(projectIds?.[0]);
  }
  const [expandedClosed, setExpandedClosed] = useState<ReadonlySet<TaskStatusCategory>>(
    () => new Set(),
  );
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [activePicker, setActivePicker] = useState<{
    readonly taskId: string;
    readonly kind: ActiveRowPickerKind;
  } | null>(null);

  const effectiveScope: TaskListScope = canMutate && !isProjectList ? scope : "all";
  const allTasksResult = useWorkspaceTasks(session);
  const hasAnyNonDeletedTask = allTasksResult.items.some((task) => task.deletedAt === null);

  const [clockNow, setClockNow] = useState(() => Date.now());
  useEffect(() => {
    if (fixedNow !== undefined) return;
    const timer = setInterval(() => setClockNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [fixedNow]);
  const now = fixedNow ?? clockNow;
  const filtered = useFilteredWorkspaceTasks(session, {
    scope: effectiveScope,
    currentAccountId,
    filters: { ...filters, projectIds: projectId ? [projectId] : undefined },
    now,
  });

  const statusById = new Map(filtered.statuses.map((status) => [status.id, status]));
  const { flatItems, visibleTaskIds, activeTaskId, memberNameById, openTaskCount } =
    useTaskListRows({
      groups: filtered.groups,
      statuses: filtered.statuses,
      grouping,
      isProjectList,
      expandedClosed,
      projectsById,
      selectedTaskId,
      members,
    });

  const scrollRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line react-hooks-js/incompatible-library, react/incompatible-library -- TanStack Virtual useVirtualizer returns non-memoizable helpers and is not passed to memoized children
  const virtualizer = useVirtualizer({
    count: flatItems.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => itemRowHeight(flatItems[index]),
    overscan: 12,
    initialRect: { width: 960, height: 640 },
  });

  function scrollToTask(taskId: string) {
    const flatIndex = flatItems.findIndex(
      (item) => item.kind === "task" && item.task.id === taskId,
    );
    if (flatIndex >= 0) {
      virtualizer.scrollToIndex(flatIndex, { align: "auto" });
    }
  }

  useTaskListKeyboard({
    canMutate,
    newTaskOpen,
    isProjectList,
    layout,
    projectId,
    flatItems,
    visibleTaskIds,
    activeTaskId,
    onOpenTask,
    openNewTask,
    deleteTask,
    setSelectedTaskId,
    setActivePicker,
    scrollToTask,
  });

  function toggleClosedGroup(category: TaskStatusCategory) {
    setExpandedClosed((current) => {
      const next = new Set(current);
      if (next.has(category)) next.delete(category);
      else next.add(category);
      return next;
    });
  }

  function handleChangeStatus(task: TaskRow, statusId: string) {
    setActivePicker(null);
    if (task.statusId === statusId) return;
    const statusName = statusById.get(statusId)?.name ?? "Updated";
    const ref = formatTaskRefForToast(task, workspaceKey);
    updateTask(task, { statusId }, `${ref} moved to ${statusName}`);
  }

  function handleChangePriority(task: TaskRow, priority: TaskPriority) {
    setActivePicker(null);
    if (task.priority === priority) return;
    const ref = formatTaskRefForToast(task, workspaceKey);
    updateTask(task, { priority }, `${ref} priority set to ${TASK_PRIORITY_LABELS[priority]}`);
  }

  function handleChangeOwner(task: TaskRow, ownerId: string | null) {
    setActivePicker(null);
    if (task.ownerId === ownerId) return;
    const ref = formatTaskRefForToast(task, workspaceKey);
    const ownerName = ownerId ? (memberNameById.get(ownerId) ?? "member") : null;
    updateTask(
      task,
      { ownerId },
      ownerName ? `${ref} assigned to ${ownerName}` : `${ref} unassigned`,
    );
  }

  function handleChangeDueDate(task: TaskRow, dueDate: string | null) {
    setActivePicker(null);
    if (task.dueDate === dueDate) return;
    const ref = formatTaskRefForToast(task, workspaceKey);
    updateTask(
      task,
      { dueDate },
      dueDate ? `${ref} due ${formatShortDueDate(dueDate)}` : `${ref} due date cleared`,
    );
  }

  // Empty Workspace (no non-deleted Tasks at all).
  if (!hasAnyNonDeletedTask && !isProjectList) {
    const emptyHint =
      workspace.memberCount === 1
        ? "Only you can see this Workspace. Capture the work and delegate it to your Bots. Invite people when you want to share it."
        : "Capture the work for this Workspace and assign Task owners to track progress.";

    return (
      <div className="relative flex min-h-0 w-full flex-1 flex-col">
        <section
          aria-label="No Tasks"
          className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3.5 px-10 pb-24 text-center"
        >
          <svg viewBox="0 0 16 16" aria-hidden="true" className="size-10 text-fg-subtle">
            <circle
              cx="8"
              cy="8"
              r="6.5"
              fill="none"
              stroke="currentColor"
              strokeWidth="0.6"
              strokeDasharray="1.4 1.1"
            />
          </svg>
          <div className="flex max-w-100 flex-col gap-1.5">
            <h2 className="m-0 text-title-lg font-semibold text-fg">
              No Tasks in {workspace.name} yet
            </h2>
            <p className="m-0 text-body text-fg-muted">{emptyHint}</p>
          </div>
          {canMutate && (
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => openNewTask(undefined, projectId)}
                className="h-8.5 cursor-pointer rounded-capsule border-0 bg-accent px-4 text-body font-semibold text-fg-on-accent outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-line-focus"
              >
                New Task
              </button>
            </div>
          )}
        </section>
        {toastNotice && (
          <TaskUndoToast notice={toastNotice} onUndo={undoLast} onDismiss={dismissToast} />
        )}
      </div>
    );
  }

  const measuredRows = virtualizer.getVirtualItems();
  const fallback =
    measuredRows.length === 0 && flatItems.length > 0
      ? buildFallbackVirtualRows(flatItems, 40)
      : null;
  const virtualRows = fallback ? fallback.rows : measuredRows;
  const totalCanvasHeight = fallback ? fallback.totalHeight : virtualizer.getTotalSize();
  const hasFilters = hasActiveTaskFilters(displayFilters);

  return (
    <div className="relative flex min-h-0 w-full flex-1 flex-col">
      <TaskListToolbar
        scope={effectiveScope}
        onScopeChange={setScope}
        showViewSwitch={canMutate && !isProjectList}
        filters={displayFilters}
        onFiltersChange={changeFilters}
        projects={projects}
        grouping={grouping}
        onGroupingChange={setGrouping}
        projectLayout={isProjectList ? layout : undefined}
        onLayoutChange={setLayout}
        statuses={filtered.statuses}
        members={members}
        openCount={openTaskCount}
      />

      {isProjectList && layout === "kanban" ? (
        <ProjectTaskKanban
          groups={filtered.groups}
          statuses={filtered.statuses}
          canMutate={canMutate}
          onOpenTask={onOpenTask}
          onChangeStatus={handleChangeStatus}
        />
      ) : flatItems.length === 0 ? (
        <TaskListEmptyState
          isProjectList={isProjectList}
          hasFilters={hasFilters}
          scope={effectiveScope}
          onClearFilters={() => changeFilters({})}
          onShowAll={() => setScope("all")}
        />
      ) : (
        <section
          ref={scrollRef}
          aria-label="Task groups"
          className="min-h-0 flex-1 overflow-y-auto px-3 pt-0.5 pb-6"
        >
          <div className="relative w-full" style={{ height: totalCanvasHeight }}>
            {virtualRows.map((virtualRow) => {
              const item = flatItems[virtualRow.index];
              if (!item) return null;

              return (
                <div
                  key={virtualRow.key}
                  data-index={virtualRow.index}
                  className="absolute left-0 w-full"
                  style={{ top: virtualRow.start }}
                >
                  {item.kind === "project-header" ? (
                    <h2
                      data-slot="task-project-group"
                      className="m-0 flex h-8 items-center gap-2.5 rounded-row bg-fill-faint px-3 text-body font-semibold text-fg"
                    >
                      <TaskProjectLabel project={item.project} />
                      <span className="font-normal text-fg-subtle tabular-nums">
                        {String(item.count)}
                      </span>
                    </h2>
                  ) : item.kind === "open-header" ? (
                    <div className="pt-2 pb-0.5 first:pt-0">
                      <h2
                        data-slot="task-group-header"
                        data-category={item.group.category}
                        className="m-0 flex h-8 items-center gap-2.5 rounded-row bg-fill-faint px-3 text-body font-semibold text-fg"
                      >
                        <TaskStatusGlyph status={item.status} category={item.group.category} />
                        <span>{item.group.label}</span>
                        <span className="font-normal text-fg-subtle tabular-nums">
                          {String(item.group.count)}
                        </span>
                      </h2>
                    </div>
                  ) : item.kind === "closed-header" ? (
                    <div className="pt-1 pb-0.5">
                      <button
                        type="button"
                        data-slot="task-folded-group"
                        data-category={item.group.category}
                        aria-expanded={item.expanded}
                        onClick={() => toggleClosedGroup(item.group.category)}
                        className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-row border-0 bg-transparent px-3 text-left text-body text-fg-muted outline-none hover:bg-fill-faint focus-visible:ring-2 focus-visible:ring-line-focus"
                      >
                        <TaskStatusGlyph category={item.group.category} />
                        <span className="font-semibold">{item.group.label}</span>
                        <span className="text-fg-subtle tabular-nums">
                          {String(item.group.count)}
                        </span>
                        {item.expanded ? (
                          <ChevronDown aria-hidden="true" className="size-3 text-fg-subtle" />
                        ) : (
                          <ChevronRight aria-hidden="true" className="size-3 text-fg-subtle" />
                        )}
                      </button>
                    </div>
                  ) : (
                    <TaskListRow
                      task={item.task}
                      workspaceKey={workspaceKey}
                      status={statusById.get(item.task.statusId)}
                      statuses={filtered.statuses}
                      members={members}
                      project={
                        isProjectList || item.task.projectId === null
                          ? undefined
                          : projectsById.get(item.task.projectId)
                      }
                      onOpenProject={onOpenProject}
                      memberNameById={memberNameById}
                      selected={activeTaskId === item.task.id}
                      canMutate={canMutate}
                      activePicker={
                        activePicker?.taskId === item.task.id ? activePicker.kind : null
                      }
                      onActivePickerChange={(kind) =>
                        setActivePicker(kind ? { taskId: item.task.id, kind } : null)
                      }
                      onSelectRow={() => setSelectedTaskId(item.task.id)}
                      onOpenTask={() => onOpenTask(item.task)}
                      onChangeStatus={(statusId) => handleChangeStatus(item.task, statusId)}
                      onChangePriority={(priority) => handleChangePriority(item.task, priority)}
                      onChangeOwner={(ownerId) => handleChangeOwner(item.task, ownerId)}
                      onChangeDueDate={(dueDate) => handleChangeDueDate(item.task, dueDate)}
                      onDeleteTask={() => deleteTask(item.task)}
                      now={now}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {!isProjectList && toastNotice && (
        <TaskUndoToast notice={toastNotice} onUndo={undoLast} onDismiss={dismissToast} />
      )}
    </div>
  );
}
