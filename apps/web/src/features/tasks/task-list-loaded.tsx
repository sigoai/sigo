import {
  ALL_TASKS_VIEW,
  hasActiveTaskFilters,
  type TaskListFilters,
  type TaskRow,
} from "@sigo/tasks/contract";
import { useTaskUpdates } from "@sigo/tasks/headless";
import { useRef } from "react";

import { projectBulkTaskLabels, TaskBulkBar } from "./task-bulk-bar.tsx";
import {
  taskGroupingPreferences,
  useCollapsedTasks,
  useShowLastChange,
} from "./task-display-preferences.ts";
import { FIND_RESULTS_ID, TaskFindLine } from "./task-find-line.tsx";
import { useWorkspaceTaskLabels } from "./task-label-controls.tsx";
import type { TaskListCanvasHandle } from "./task-list-canvas.tsx";
import {
  emptyTaskListReason,
  TaskListEmptyState,
  WorkspaceTaskListEmptyView,
} from "./task-list-first-load.tsx";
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
import { useTaskBoardMove } from "./use-task-board-move.ts";
import { useTaskBulkActions } from "./use-task-bulk-actions.ts";
import { useTaskFindQuery } from "./use-task-find-query.ts";
import { useTaskFindResults } from "./use-task-find-results.ts";
import { useTaskFind } from "./use-task-find.ts";
import { useTaskListClock } from "./use-task-list-clock.ts";
import { useTaskListFolds } from "./use-task-list-folds.ts";
import { handleTaskSelectionShortcut, useTaskListKeyboard } from "./use-task-list-keyboard.ts";
import { closedTaskFilterMessage, useTaskListLabelFilter } from "./use-task-list-label-filter.ts";
import { useTaskListProjection } from "./use-task-list-projection.ts";
import { useListFilters, useTaskListProjects, useTaskListQuery } from "./use-task-list-query.ts";
import { useTaskListSelection, useVisibleSelectionAfterFind } from "./use-task-list-selection.ts";
import { useLeaveMissingTaskView, type OpenTaskView } from "./use-task-view.ts";
import { useWorkspaceSyncProblem, WorkspaceSyncProblem } from "./workspace-sync-problem.tsx";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

export function TaskListLoaded({
  onOpenTask,
  onOpenProject,
  fixedProjectId,
  now: fixedNow,
  view,
}: Omit<TaskListViewProps, "onOpenTask"> & {
  readonly view: OpenTaskView;
  /** With the result that `Find in view` was on. */
  readonly onOpenTask: (task: TaskRow, result?: string) => void;
}) {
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
  const folds = useTaskListFolds(view.open.id);
  const labelState = useTaskListLabelFilter(definition.filters.labels, labels);
  const groupingPreferences = taskGroupingPreferences(definition, labels.groups);
  const { grouping, swimlanes, groupByLabel, showCompleted } = groupingPreferences;
  const { collapsedTaskIds, toggleTask } = useCollapsedTasks();
  const { showLastChange } = useShowLastChange();
  const { projects, projectsById } = useTaskListProjects(session);
  const isProjectList = fixedProjectId !== undefined;
  const filters = useListFilters(definition.filters, fixedProjectId);
  const [projectFilterId] = filters.projectIds ?? [];
  const projectId =
    projectFilterId && projectsById.has(projectFilterId) ? projectFilterId : undefined;

  function changeFilters(next: TaskListFilters) {
    folds.reset();
    view.change({ filters: next });
  }
  useLeaveMissingTaskView(view, ctx.showInfoToast);
  const rowState = useTaskListRowState(view.link?.position?.result);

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
  const find = useTaskFind(view);
  const found = useTaskFindQuery(find, {
    tasks: filtered.tasks,
    statuses: filtered.statuses,
    ordering,
    currentAccountId,
    filters,
    labelIndex: labelState.index,
    now,
    labels: labels.byId,
    subTasks,
    flat: layout === "kanban",
  });
  const { dialog, onBoardMove } = useTaskBoardMove(ctx, tasksById);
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
    closedOverrides: folds.closedOverrides,
    onlyClosed,
    isProjectList,
    hasFilters,
    found,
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
    found?.groups ?? filtered.groups,
    rows.getRowOrder,
    layout === "kanban"
      ? new Set(columns.flatMap(({ tasks }) => tasks.map(({ id }) => id)))
      : undefined,
  );
  useVisibleSelectionAfterFind(selection, found !== undefined, layout, rows.getRowOrder);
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
    onOpenTask(task, (found && rowState.selected()) ?? undefined);
  }

  // The canvas owns the virtualizer, so scrolling renders the canvas and nothing above it.
  const canvasHandle = useRef<TaskListCanvasHandle>(null);
  const scrollToTask = (occurrence: string) => canvasHandle.current?.scrollToTask(occurrence);
  const findResults = useTaskFindResults({
    find,
    found,
    rows,
    rowState,
    canvas: canvasHandle,
    isBoard: layout === "kanban",
    view,
    keepOpen: (taskId) => folds.openGroupOf(filtered.groups, taskId),
    onOpenTask: openTask,
  });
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
    closeFind: find.open && selection.selected.length === 0 ? findResults.field.close : undefined,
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
        find={findResults.field}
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

      <TaskFindLine found={found} {...findResults.line} />
      {onlyClosed && !found && !groupByLabel && (
        <p className="m-0 px-6 py-1.5 text-body text-fg-muted">
          {closedTaskFilterMessage(labelState.filter, labels.byId, labels.groups)}
        </p>
      )}
      <div id={FIND_RESULTS_ID} className="contents">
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
            find={findResults.board}
          />
        ) : !found && flatItems.length === 0 && !(groupByLabel && closedCount > 0) ? (
          <TaskListEmptyState
            reason={emptyTaskListReason({
              labelMissing: labelState.missing,
              hasFilters,
              isProjectList,
              viewId: view.open.id,
            })}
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
              expandClosed: (id) => folds.set(id, true),
              onSwitchToManual: () => view.change({ ordering: "manual" }),
            }}
            selection={selection}
            completedFooter={
              groupByLabel && closedCount > 0 && !found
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
              matchOf: found?.matchOf,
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
              toggleClosedGroup: (id) => folds.toggle(id, onlyClosed),
              onOpenTask: openTask,
              deleteTask,
              moveToEdge: manualOrder.moveListSelection,
              toggleTask,
              ...rowActions,
            }}
          />
        )}
      </div>

      {dialog}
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
