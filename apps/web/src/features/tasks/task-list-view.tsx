import {
  EMPTY_TASK_LABEL_FILTER,
  selectSubTaskProgress,
  type TaskListFilters,
  type TaskListScope,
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
import { projectBulkTaskLabels, TaskBulkBar } from "./task-bulk-bar.tsx";
import { useTaskDisplayPreferences } from "./task-display-preferences.ts";
import { useWorkspaceTaskLabels } from "./task-label-controls.tsx";
import {
  TaskListEmptyState,
  TaskListFirstLoad,
  WorkspaceTaskListEmptyState,
} from "./task-list-first-load.tsx";
import { buildFallbackVirtualRows, itemRowHeight } from "./task-list-items.ts";
import { taskListRowActions } from "./task-list-row-actions.ts";
import type { ActiveRowPickerKind } from "./task-list-row.tsx";
import {
  hasActiveTaskFilters,
  TaskListToolbar,
  type TaskGrouping,
  type TaskLayout,
} from "./task-list-toolbar.tsx";
import { TaskListVirtualRows } from "./task-list-virtual-rows.tsx";
import { TaskUndoToast } from "./task-undo-toast.tsx";
import { useTaskBulkActions } from "./use-task-bulk-actions.ts";
import { useTaskListKeyboard } from "./use-task-list-keyboard.ts";
import { closedTaskFilterMessage, useTaskListLabelFilter } from "./use-task-list-label-filter.ts";
import { useTaskListRows } from "./use-task-list-rows.ts";
import { useTaskListSelection } from "./use-task-list-selection.ts";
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
  readonly linkedLabelId?: string | undefined;
  readonly onClearLinkedLabel?: (() => void) | undefined;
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
  linkedLabelId,
  onClearLinkedLabel,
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
    recordWorkspaceUndo,
    dismissToast,
  } = useWorkspaceTasksSession();

  const labels = useWorkspaceTaskLabels();
  const [scope, setScope] = useState<TaskListScope>(canMutate ? (initialScope ?? "all") : "all");
  const [filters, setFilters] = useState<TaskListFilters>({});
  const [closedOverrides, setClosedOverrides] = useState<ReadonlyMap<TaskStatusCategory, boolean>>(
    () => new Map(),
  );
  const [layout, setLayout] = useState<TaskLayout>("list");
  const [lastLinkedLabelId, setLastLinkedLabelId] = useState(linkedLabelId);
  if (lastLinkedLabelId !== linkedLabelId) {
    setLastLinkedLabelId(linkedLabelId);
    if (linkedLabelId !== undefined) {
      setScope("all");
      setLayout("list");
      setFilters({});
      setClosedOverrides(new Map());
    }
  }
  const labelState = useTaskListLabelFilter({
    accountId: currentAccountId,
    workspaceId: workspace.id,
    projectId: fixedProjectId,
    linkedLabelId,
    labels,
  });
  useEffect(() => {
    if (linkedLabelId !== undefined) setTaskProjectFilterId(undefined);
  }, [linkedLabelId, setTaskProjectFilterId]);
  const [grouping, setGrouping] = useState<TaskGrouping>("status");
  const display = useTaskDisplayPreferences();
  const { items: projectRows } = useWorkspaceProjects(session);
  const projects = sortWorkspaceProjects(projectRows.filter(isActiveProject));
  const projectsById = new Map(projects.map((project) => [project.id, project]));
  const filterId =
    linkedLabelId === undefined && taskProjectFilterId && projectsById.has(taskProjectFilterId)
      ? taskProjectFilterId
      : undefined;
  const projectId = fixedProjectId ?? filterId;
  const projectFilters = filterId && !fixedProjectId ? [filterId] : undefined;
  const isProjectList = fixedProjectId !== undefined;
  const displayFilters = { ...filters, labels: labelState.filter, projectIds: projectFilters };

  function changeFilters({ projectIds, labels: nextLabels, ...next }: TaskListFilters) {
    setClosedOverrides(new Map());
    setFilters(next);
    labelState.save(nextLabels ?? EMPTY_TASK_LABEL_FILTER);
    onClearLinkedLabel?.();
    if (!isProjectList) setTaskProjectFilterId(projectIds?.[0]);
  }
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [activePicker, setActivePicker] = useState<{
    readonly taskId: string;
    readonly kind: ActiveRowPickerKind;
  } | null>(null);

  const effectiveScope: TaskListScope =
    canMutate && !isProjectList && linkedLabelId === undefined ? scope : "all";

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
    labelIndex: labelState.index,
    countLabelOptions: labelState.open,
    filters: { ...displayFilters, projectIds: projectId ? [projectId] : undefined },
    now,
  });

  const tasksById = new Map<string, TaskRow>();
  for (const task of filtered.tasks) {
    if (task.deletedAt === null) tasksById.set(task.id, task);
  }
  const hasFilters = hasActiveTaskFilters(displayFilters);
  const onlyClosed = hasFilters && filtered.totalCount > 0 && filtered.openCount === 0;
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

  const rowActions = taskListRowActions({
    updateTask,
    closePicker: () => setActivePicker(null),
    workspaceKey,
    statusById,
    memberNameById,
  });

  const selection = useTaskListSelection(
    canMutate && layout === "list",
    filtered.groups,
    visibleTaskIds,
  );
  const bulk = useTaskBulkActions(
    selection.selected,
    session,
    recordWorkspaceUndo,
    selection.clear,
  );
  const hasSelection = selection.selected.length > 0;
  const preview = projectBulkTaskLabels(flatItems, selection.selected, labels, bulk.labelDraft);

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
    onSelectionShortcut(event, id) {
      if (
        id &&
        event.key.toLowerCase() === "x" &&
        !event.shiftKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey
      ) {
        if (!event.repeat) selection.toggleRow(id, false);
        return true;
      }
      const handled = bulk.handleShortcut(event);
      if (handled) setActivePicker(null);
      return handled;
    },
  });

  function toggleClosedGroup(category: TaskStatusCategory) {
    setClosedOverrides((current) =>
      new Map(current).set(category, !(current.get(category) ?? onlyClosed)),
    );
  }

  // Empty Workspace (no non-deleted Tasks at all).
  if (tasksById.size === 0 && !isProjectList && !hasFilters) {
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
          if (linkedLabelId !== undefined) changeFilters(displayFilters);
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
        onLayoutChange={(next) => {
          bulk.clearSelection();
          setLayout(next);
        }}
        statuses={filtered.statuses}
        members={members}
        openCount={openTaskCount}
        labelFilter={{
          value: labelState.filter,
          open: labelState.open,
          onOpenChange: labelState.setOpen,
          labels: labels.vocabulary,
          groups: labels.groups,
          groupOptions: labelState.index?.groupOptions,
          counts: filtered.labelCounts,
          onChange: (value) => changeFilters({ ...displayFilters, labels: value }),
          onClear: () => changeFilters({ ...displayFilters, labels: undefined }),
        }}
      />

      {onlyClosed && (
        <p className="m-0 px-6 py-1.5 text-body text-fg-muted">
          {closedTaskFilterMessage(labelState.filter, labels.byId, labels.groups)}
        </p>
      )}
      {layout === "kanban" && filtered.totalCount > 0 ? (
        <ProjectTaskKanban
          key={JSON.stringify([effectiveScope, projectId, displayFilters])}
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
          onChangeStatus={rowActions.handleChangeStatus}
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
        <TaskListVirtualRows
          canvas={{ scrollRef, totalCanvasHeight, virtualRows, flatItems: preview.items }}
          selection={selection}
          display={{
            tasksById,
            projectsById,
            progressByParent,
            statusById,
            isProjectList,
            activeTaskId,
            activePicker,
          }}
          shared={{
            workspaceKey,
            statuses: filtered.statuses,
            members,
            onOpenProject,
            memberNameById,
            canMutate,
            labels: preview.bar.labels,
            now,
          }}
          actions={{
            toggleClosedGroup,
            setSelectedTaskId,
            setActivePicker,
            onOpenTask,
            deleteTask,
            toggleTask: display.toggleTask,
            ...rowActions,
          }}
        />
      )}

      {hasSelection && (
        <TaskBulkBar
          tasks={selection.selected}
          {...preview.bar}
          currentAccountId={currentAccountId}
          statuses={filtered.statuses}
          members={members}
          bulk={bulk}
        />
      )}
      {toastNotice && (
        <TaskUndoToast
          notice={toastNotice}
          onUndo={undoLast}
          onDismiss={dismissToast}
          aboveSelection={hasSelection}
        />
      )}
    </div>
  );
}
