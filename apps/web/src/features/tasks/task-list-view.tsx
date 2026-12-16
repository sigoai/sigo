import {
  selectSubTaskProgress,
  TASK_PRIORITY_LABELS,
  type TaskListFilters,
  type TaskListScope,
  type TaskPriority,
  type TaskRow,
  type TaskStatusCategory,
} from "@sigo/tasks/contract";
import { useFilteredWorkspaceTasks } from "@sigo/tasks/headless";
import { sortWorkspaceProjects, type WorkspaceProject } from "@sigo/workspaces/contract";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useRef, useState } from "react";

import {
  isActiveProject,
  useWorkspaceProjects,
} from "../workspaces/projects/workspace-projects.ts";
import { ProjectTaskKanban } from "./project-task-kanban.tsx";
import { useTaskDisplayPreferences } from "./task-display-preferences.ts";
import { formatShortDueDate } from "./task-glyphs.tsx";
import { useWorkspaceTaskLabels } from "./task-label-controls.tsx";
import {
  TaskListEmptyState,
  TaskListFirstLoad,
  WorkspaceTaskListEmptyState,
} from "./task-list-first-load.tsx";
import { TaskListGroupHeader } from "./task-list-group-header.tsx";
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

  const labels = useWorkspaceTaskLabels();
  const [scope, setScope] = useState<TaskListScope>(canMutate ? (initialScope ?? "all") : "all");
  const [filters, setFilters] = useState<TaskListFilters>({});
  const [grouping, setGrouping] = useState<TaskGrouping>("status");
  const [layout, setLayout] = useState<TaskLayout>("list");
  const display = useTaskDisplayPreferences();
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
    setClosedOverrides(new Map());
    setFilters(next);
    if (!isProjectList) setTaskProjectFilterId(projectIds?.[0]);
  }
  const [closedOverrides, setClosedOverrides] = useState<ReadonlyMap<TaskStatusCategory, boolean>>(
    () => new Map(),
  );
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [activePicker, setActivePicker] = useState<{
    readonly taskId: string;
    readonly kind: ActiveRowPickerKind;
  } | null>(null);

  const effectiveScope: TaskListScope = canMutate && !isProjectList ? scope : "all";

  const [clockNow, setClockNow] = useState(() => Date.now());
  useEffect(() => {
    if (fixedNow !== undefined) return;
    const timer = setInterval(() => setClockNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [fixedNow]);
  const now = fixedNow ?? clockNow;
  const filtered = useFilteredWorkspaceTasks(session, {
    scope: effectiveScope,
    list: {
      subTasks: layout === "kanban" && display.subTasks === "nested" ? "flat" : display.subTasks,
      collapsedTaskIds: display.collapsedTaskIds,
    },
    currentAccountId,
    filters: { ...filters, projectIds: projectId ? [projectId] : undefined },
    now,
  });

  const tasksById = new Map<string, TaskRow>();
  for (const task of filtered.tasks) {
    if (task.deletedAt === null) tasksById.set(task.id, task);
  }
  const hasFilters = hasActiveTaskFilters(displayFilters);
  const onlyClosed =
    hasFilters && filtered.totalCount > 0 && filtered.groups.every((group) => group.isClosed);
  const expandedClosed = new Set(
    filtered.groups
      .filter((group) => group.isClosed && (closedOverrides.get(group.category) ?? onlyClosed))
      .map((group) => group.category),
  );
  const progressByParent = selectSubTaskProgress(filtered.tasks, filtered.statuses);
  const statusById = new Map(filtered.statuses.map((status) => [status.id, status]));
  const { flatItems, visibleTaskIds, activeTaskId, memberNameById, openTaskCount } =
    useTaskListRows({
      groups: filtered.groups,
      grouping,
      isProjectList,
      hasFilters,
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
    setClosedOverrides((current) =>
      new Map(current).set(category, !(current.get(category) ?? onlyClosed)),
    );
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
  if (tasksById.size === 0 && !isProjectList) {
    return (
      <div className="relative flex min-h-0 w-full flex-1 flex-col">
        <WorkspaceTaskListEmptyState
          workspaceName={workspace.name}
          solo={workspace.memberCount === 1}
          onNewTask={canMutate ? () => openNewTask(undefined, projectId) : undefined}
        />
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

  return (
    <div className="relative flex min-h-0 w-full flex-1 flex-col">
      <TaskListToolbar
        scope={effectiveScope}
        onScopeChange={(next) => {
          setClosedOverrides(new Map());
          setScope(next);
        }}
        showViewSwitch={canMutate && !isProjectList}
        filters={displayFilters}
        onFiltersChange={changeFilters}
        projects={projects}
        grouping={grouping}
        onGroupingChange={setGrouping}
        isProjectList={isProjectList}
        layout={layout}
        subTasks={display.subTasks}
        onSubTasksChange={display.setSubTasks}
        onLayoutChange={setLayout}
        statuses={filtered.statuses}
        members={members}
        openCount={openTaskCount}
      />

      {onlyClosed && (
        <p className="m-0 px-6 py-1.5 text-body text-fg-muted">
          No open Tasks match these filters. These are completed or canceled.
        </p>
      )}
      {layout === "kanban" && filtered.totalCount > 0 ? (
        <ProjectTaskKanban
          key={JSON.stringify([effectiveScope, projectId, filters])}
          groups={filtered.groups}
          tasksById={tasksById}
          progressByParent={progressByParent}
          statuses={filtered.statuses}
          memberNameById={memberNameById}
          now={now}
          hasFilters={hasFilters}
          onlyClosed={onlyClosed}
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
                  {item.kind !== "task" ? (
                    <TaskListGroupHeader item={item} onToggleClosed={toggleClosedGroup} />
                  ) : (
                    <TaskListRow
                      task={item.task}
                      hierarchy={{
                        depth: item.depth,
                        parent:
                          item.depth === 0 && item.task.parentTaskId !== null
                            ? tasksById.get(item.task.parentTaskId)
                            : undefined,
                        expanded: item.expanded,
                        onToggle: () => {
                          setSelectedTaskId(item.task.id);
                          display.toggleTask(item.task.id);
                        },
                        progress: progressByParent.get(item.task.id),
                      }}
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
                      labels={labels}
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
