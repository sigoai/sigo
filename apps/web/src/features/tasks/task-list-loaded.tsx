import {
  ALL_TASKS_VIEW,
  assigneeAccountId,
  hasActiveTaskFilters,
  type TaskBoardPosition,
  type TaskListFilters,
  type TaskRow,
} from "@sigo/tasks/contract";
import { useTaskUpdates } from "@sigo/tasks/headless";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";

import { moveWorkspaceBoardTasks } from "./task-board-move-actions.ts";
import { projectBulkTaskLabels, TaskBulkBar } from "./task-bulk-bar.tsx";
import {
  taskGroupingPreferences,
  useCollapsedTasks,
  useShowLastChange,
} from "./task-display-preferences.ts";
import { useWorkspaceTaskLabels } from "./task-label-controls.tsx";
import type { TaskListCanvasHandle } from "./task-list-canvas.tsx";
import { TaskListEmptyState, WorkspaceTaskListEmptyView } from "./task-list-first-load.tsx";
import { TaskListKanban } from "./task-list-kanban.tsx";
import { taskListRowActions } from "./task-list-row-actions.ts";
import { useTaskListRowState } from "./task-list-row-state.ts";
import { TaskListToolbar } from "./task-list-toolbar.tsx";
import type { TaskListViewProps } from "./task-list-view.tsx";
import { TaskListVirtualRows } from "./task-list-virtual-rows.tsx";
import { taskManualOrderActions } from "./task-manual-order.ts";
import { widestTaskNumber } from "./task-row-number.tsx";
import { keepTaskSourceList } from "./task-source-list.ts";
import { TaskUndoToast } from "./task-undo-toast.tsx";
import { taskViewActions } from "./task-view-actions.ts";
import { useTaskWorkConfirmation } from "./task-work-confirmation.tsx";
import { useTaskBulkActions } from "./use-task-bulk-actions.ts";
import { useTaskListClock } from "./use-task-list-clock.ts";
import { handleTaskSelectionShortcut, useTaskListKeyboard } from "./use-task-list-keyboard.ts";
import { closedTaskFilterMessage, useTaskListLabelFilter } from "./use-task-list-label-filter.ts";
import { useTaskListProjection } from "./use-task-list-projection.ts";
import { useTaskListProjects, useTaskListQuery } from "./use-task-list-query.ts";
import { useTaskListSelection } from "./use-task-list-selection.ts";
import type { OpenTaskView } from "./use-task-view.ts";
import { useWorkspaceSyncProblem, WorkspaceSyncProblem } from "./workspace-sync-problem.tsx";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

export function TaskListLoaded({
  onOpenTask,
  onOpenProject,
  fixedProjectId,
  now: fixedNow,
  view,
}: TaskListViewProps & { readonly view: OpenTaskView }) {
  const ctx = useWorkspaceTasksSession();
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
    updateTask,
    deleteTask,
    undoLast,
    recordWorkspaceUndo,
    dismissToast,
  } = ctx;
  const syncProblem = useWorkspaceSyncProblem();

  const labels = useWorkspaceTaskLabels();
  const { definition } = view;
  const { layout, ordering, subTasks } = definition;
  const [closedOverrides, setClosedOverrides] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(),
  );
  const labelState = useTaskListLabelFilter(definition.filters.labels, labels);
  const groupingPreferences = taskGroupingPreferences(definition, labels.groups);
  const { grouping, swimlanes, groupByLabel, showCompleted } = groupingPreferences;
  const { collapsedTaskIds, toggleTask } = useCollapsedTasks();
  const { showLastChange } = useShowLastChange();
  const { projects, projectsById } = useTaskListProjects(session);
  const isProjectList = fixedProjectId !== undefined;
  // The filtered collection reads filter identity to retain its projection on row focus.
  const filters = useMemo(
    () =>
      fixedProjectId === undefined
        ? definition.filters
        : { ...definition.filters, projectIds: [fixedProjectId] },
    [definition.filters, fixedProjectId],
  );
  const [projectFilterId] = filters.projectIds ?? [];
  const projectId =
    projectFilterId && projectsById.has(projectFilterId) ? projectFilterId : undefined;

  // A View brings its own folds: what was opened by hand in another one does not carry over.
  const [foldsOf, setFoldsOf] = useState(view.open.id);
  if (foldsOf !== view.open.id) {
    setFoldsOf(view.open.id);
    setClosedOverrides(new Map());
  }
  function changeFilters(next: TaskListFilters) {
    setClosedOverrides(new Map());
    view.change({ filters: next });
  }
  const leaveMissingView = useEffectEvent(() => {
    ctx.showInfoToast(
      "That View is not available",
      "It was deleted, or only its creator can see it.",
    );
    void view.select(ALL_TASKS_VIEW.id);
  });
  // Another member can delete or hide the open View at any time, also while it is on the screen.
  useEffect(() => {
    if (view.missing) leaveMissingView();
  }, [view.missing]);
  const rowState = useTaskListRowState();

  const now = useTaskListClock(fixedNow);
  const updates = useTaskUpdates(session);
  const filtered = useTaskListQuery(session, {
    ordering,
    groupByLabel,
    layout,
    subTasks,
    collapsedTaskIds,
    currentAccountId,
    labelState,
    filters,
    now,
  });
  const { tasksById, progressByParent, waitingByTask, statusById } = filtered;
  const confirmation = useTaskWorkConfirmation(members, (id) => tasksById.get(id));
  function onBoardMove(positions: readonly TaskBoardPosition[], message?: string) {
    const changes = positions.filter((position) => position.assignee !== undefined);
    const assignee = changes[0]?.assignee;
    const tasks: TaskRow[] = [];
    for (const { id } of changes) {
      const task = tasksById.get(id);
      if (task) tasks.push(task);
    }
    function move() {
      moveWorkspaceBoardTasks(session, positions, recordWorkspaceUndo, message);
    }
    if (assignee !== undefined) confirmation.request(tasks, assigneeAccountId(assignee), move);
    else move();
  }
  // A built-in View is named after what it shows; only what someone added to it counts as a filter.
  const hasFilters =
    (view.changed || view.open.saved !== undefined) && hasActiveTaskFilters(definition.filters);
  const onlyClosed = hasFilters && filtered.totalCount > 0 && filtered.openCount === 0;
  const closedCount = filtered.totalCount - filtered.openCount;
  const { columns, menuColumns, lanes, rows } = useTaskListProjection({
    filtered,
    preferences: groupingPreferences,
    filters,
    ordering,
    presentation: { subTasks, collapsedTaskIds },
    layout,
    labels,
    members,
    currentAccountId,
    projectsById,
    closedOverrides,
    onlyClosed,
    isProjectList,
    hasFilters,
  });
  const { flatItems, memberNameById } = rows;

  const rowActions = taskListRowActions({
    updateTask,
    closePicker: rowState.closePicker,
    workspaceKey,
    statusById,
    memberNameById,
  });

  const selection = useTaskListSelection(
    canMutate,
    filtered.groups,
    rows.getRowOrder,
    layout === "kanban"
      ? new Set(columns.flatMap(({ tasks }) => tasks.map(({ id }) => id)))
      : undefined,
  );
  const manualOrder = taskManualOrderActions({
    session,
    enabled: canMutate && ordering === "manual",
    selectedIds: selection.ids,
    flatItems,
    recordUndo: recordWorkspaceUndo,
  });
  const bulk = useTaskBulkActions(
    selection.selected,
    session,
    recordWorkspaceUndo,
    selection.clear,
    filtered.statuses,
    members,
    onBoardMove,
  );
  const preview = projectBulkTaskLabels(flatItems, selection.selected, labels, bulk.labelDraft);

  /** The Task keeps the order that is on the screen, for `J`, `K` and its place in the list. */
  function openTask(task: TaskRow) {
    keepTaskSourceList(workspace.id, layout === "kanban" ? columns : rows.getRowOrder());
    onOpenTask(task);
  }

  // The canvas owns the virtualizer, so scrolling renders the canvas and nothing above it.
  const canvasHandle = useRef<TaskListCanvasHandle>(null);
  const scrollToTask = (occurrence: string) => canvasHandle.current?.scrollToTask(occurrence);
  useTaskListKeyboard({
    canMutate,
    newTaskOpen,
    layout,
    projectId,
    flatItems,
    getRowOrder: rows.getRowOrder,
    rowState,
    resolveActive: rows.resolveActive,
    onOpenTask: openTask,
    openNewTask,
    deleteTask,
    scrollToTask,
    onSelectionShortcut(event, active) {
      return handleTaskSelectionShortcut(
        event,
        active,
        manualOrder,
        selection,
        bulk,
        rowState.closePicker,
      );
    },
  });

  if (tasksById.size === 0 && syncProblem) return <WorkspaceSyncProblem kind={syncProblem} />;

  // Empty Workspace (no non-deleted Tasks at all).
  if (tasksById.size === 0 && !isProjectList) {
    return (
      <WorkspaceTaskListEmptyView
        onNewTask={canMutate ? () => openNewTask(undefined, projectId) : undefined}
        notice={toastNotice}
        onUndo={undoLast}
        onDismiss={dismissToast}
      />
    );
  }

  return (
    <div className="relative flex min-h-0 w-full flex-1 flex-col [&:has([data-task-board-dragging])_[data-slot=task-bulk-bar]]:invisible">
      <TaskListToolbar
        view={view}
        viewActions={canMutate ? taskViewActions(ctx, view) : undefined}
        onFiltersChange={changeFilters}
        onLayoutChange={(next) => {
          bulk.clearSelection();
          view.change({ layout: next });
        }}
        workspaceName={workspace.name}
        currentAccountId={currentAccountId}
        projects={projects}
        groupingPreferences={groupingPreferences}
        isProjectList={isProjectList}
        statuses={filtered.statuses}
        statusCounts={filtered.statusCounts}
        members={members}
        openCount={filtered.openCount}
        labelFilter={{
          value: labelState.filter,
          open: labelState.open,
          onOpenChange: labelState.setOpen,
          labels: labels.vocabulary,
          groups: labels.groups,
          groupOptions: labelState.index?.groupOptions,
          counts: filtered.labelCounts,
          onChange: (value) => changeFilters({ ...definition.filters, labels: value }),
          onClear: () => changeFilters({ ...definition.filters, labels: undefined }),
        }}
      />

      {onlyClosed && !groupByLabel && (
        <p className="m-0 px-6 py-1.5 text-body text-fg-muted">
          {closedTaskFilterMessage(labelState.filter, labels.byId, labels.groups)}
        </p>
      )}
      {layout === "kanban" && filtered.totalCount > 0 ? (
        <TaskListKanban
          viewKey={JSON.stringify([view.open.id, filters])}
          groupKey={JSON.stringify([grouping, swimlanes])}
          groups={filtered.groups}
          columns={columns}
          menuColumns={menuColumns}
          lanes={lanes}
          grouping={grouping}
          members={members}
          projects={projectsById}
          tasksById={tasksById}
          updates={updates}
          progressByParent={progressByParent}
          waitingByTask={waitingByTask}
          statuses={filtered.statuses}
          memberNameById={memberNameById}
          now={now}
          hasFilters={hasFilters}
          onlyClosed={onlyClosed}
          canMutate={canMutate}
          selection={selection}
          labels={labels}
          onOpenTask={openTask}
          onChangeStatus={rowActions.handleChangeStatus}
          onMoveToEdge={manualOrder.moveToEdge}
          ordering={ordering}
          onSwitchToManual={() => view.change({ ordering: "manual" })}
          onBoardMove={onBoardMove}
        />
      ) : flatItems.length === 0 && !(groupByLabel && closedCount > 0) ? (
        <TaskListEmptyState
          reason={
            labelState.missing
              ? "deleted-label"
              : hasFilters
                ? "filters"
                : isProjectList
                  ? "project"
                  : view.open.id === "mine"
                    ? "mine"
                    : "view"
          }
          onClearFilters={() => changeFilters({})}
          onShowAll={() => void view.select(ALL_TASKS_VIEW.id)}
        />
      ) : (
        <TaskListVirtualRows
          canvas={{
            handle: canvasHandle,
            layout: flatItems,
            items: preview.items,
            name: [workspace.id, fixedProjectId, view.open.id].join(),
            spareRows: groupByLabel ? 3 : 12,
          }}
          rowState={rowState}
          move={{
            columns: menuColumns,
            ordering,
            scrollToTask,
            onBoardMove,
            expandClosed: (id) => setClosedOverrides((current) => new Map(current).set(id, true)),
            onSwitchToManual: () => view.change({ ordering: "manual" }),
          }}
          selection={selection}
          completedFooter={
            groupByLabel && closedCount > 0
              ? {
                  count: closedCount,
                  shown: showCompleted,
                  toggle: () => view.change({ showCompleted: !showCompleted }),
                }
              : undefined
          }
          display={{
            tasksById,
            projectsById,
            progressByParent,
            waitingByTask,
            statusById,
            isProjectList,
            updates,
            resolveActive: rows.resolveActive,
          }}
          shared={{
            workspaceKey,
            widestNumber: widestTaskNumber(workspaceKey, tasksById.values()),
            showLastChange,
            statuses: filtered.statuses,
            members,
            onOpenProject,
            memberNameById,
            canMutate,
            labels: preview.bar.labels,
            now,
          }}
          actions={{
            toggleClosedGroup: (statusId) =>
              setClosedOverrides((current) =>
                new Map(current).set(statusId, !(current.get(statusId) ?? onlyClosed)),
              ),
            onOpenTask: openTask,
            deleteTask,
            moveToEdge: manualOrder.moveListSelection,
            toggleTask,
            ...rowActions,
          }}
        />
      )}

      {confirmation.dialog}
      {selection.selected.length > 0 && (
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
          aboveSelection={selection.selected.length > 0}
        />
      )}
    </div>
  );
}
