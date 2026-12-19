import {
  EMPTY_TASK_LABEL_FILTER,
  type TaskListFilters,
  type TaskListScope,
} from "@sigo/tasks/contract";
import { useEffect, useMemo, useState } from "react";

import { moveWorkspaceBoardTasks } from "./task-board-move-actions.ts";
import { projectBulkTaskLabels, TaskBulkBar } from "./task-bulk-bar.tsx";
import {
  useTaskGrouping,
  useTaskDisplayPreferences,
  useTaskOrdering,
} from "./task-display-preferences.ts";
import { useWorkspaceTaskLabels } from "./task-label-controls.tsx";
import { useTaskLabelSections } from "./task-label-grouping.ts";
import { TaskListEmptyState, WorkspaceTaskListEmptyState } from "./task-list-first-load.tsx";
import { TaskListKanban } from "./task-list-kanban.tsx";
import { taskListRowActions } from "./task-list-row-actions.ts";
import type { ActiveRowPickerKind } from "./task-list-row.tsx";
import { hasActiveTaskFilters, TaskListToolbar } from "./task-list-toolbar.tsx";
import type { TaskListViewProps } from "./task-list-view.tsx";
import { TaskListVirtualRows } from "./task-list-virtual-rows.tsx";
import { taskManualOrderActions } from "./task-manual-order.ts";
import { TaskUndoToast } from "./task-undo-toast.tsx";
import { useTaskBulkActions } from "./use-task-bulk-actions.ts";
import { useTaskListKeyboard } from "./use-task-list-keyboard.ts";
import { closedTaskFilterMessage, useTaskListLabelFilter } from "./use-task-list-label-filter.ts";
import { useTaskListProjects, useTaskListQuery } from "./use-task-list-query.ts";
import { useTaskListRows } from "./use-task-list-rows.ts";
import { useTaskListSelection } from "./use-task-list-selection.ts";
import { useTaskListState } from "./use-task-list-state.ts";
import { useTaskListVirtualizer } from "./use-task-list-virtualizer.ts";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

export function TaskListLoaded({
  onOpenTask,
  onOpenProject,
  fixedProjectId,
  now: fixedNow,
  initialScope,
  linkedLabelId,
  linkedStatusId,
  onClearLinkedLabel,
  onClearLinkedStatus,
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
  const {
    scope,
    setScope,
    filters,
    setFilters,
    closedOverrides,
    setClosedOverrides,
    layout,
    setLayout,
  } = useTaskListState({ linkedLabelId, linkedStatusId, initialScope, canMutate });
  const labelState = useTaskListLabelFilter({
    accountId: currentAccountId,
    workspaceId: workspace.id,
    projectId: fixedProjectId,
    linkedLabelId,
    labels,
  });
  const { grouping, labelGroup, groupByLabel, availableLabelGroups, showCompleted, saveGrouping } =
    useTaskGrouping(currentAccountId, workspace.id, fixedProjectId, labels.groups);
  const display = useTaskDisplayPreferences();
  const { ordering, setOrdering } = useTaskOrdering(currentAccountId, workspace.id);
  const { projects, projectsById, filterId } = useTaskListProjects(
    session,
    linkedLabelId === undefined && linkedStatusId === undefined ? taskProjectFilterId : undefined,
  );
  const projectId = fixedProjectId ?? filterId;
  const isProjectList = fixedProjectId !== undefined;
  // The filtered collection reads filter identity to retain its projection on row focus.
  const displayFilters = useMemo(
    () => ({
      ...filters,
      labels: labelState.filter,
      projectIds: filterId && !fixedProjectId ? [filterId] : undefined,
    }),
    [filters, labelState.filter, filterId, fixedProjectId],
  );

  function changeFilters({ projectIds, labels: nextLabels, ...next }: TaskListFilters) {
    setClosedOverrides(new Map());
    setFilters(next);
    labelState.save(nextLabels ?? EMPTY_TASK_LABEL_FILTER);
    onClearLinkedLabel?.();
    onClearLinkedStatus?.();
    if (!isProjectList) setTaskProjectFilterId(projectIds?.[0]);
  }
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [activePicker, setActivePicker] = useState<{
    readonly taskId: string;
    readonly kind: ActiveRowPickerKind;
  } | null>(null);

  const effectiveScope: TaskListScope =
    canMutate && !isProjectList && linkedLabelId === undefined && linkedStatusId === undefined
      ? scope
      : "all";

  const [clockNow, setClockNow] = useState(() => Date.now());
  useEffect(() => {
    if (fixedNow !== undefined) return;
    const timer = setInterval(() => setClockNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [fixedNow]);
  const now = fixedNow ?? clockNow;
  const filtered = useTaskListQuery(session, {
    scope: effectiveScope,
    ordering,
    groupByLabel,
    layout,
    display,
    currentAccountId,
    labelState,
    filters: displayFilters,
    projectId,
    now,
  });
  const { tasksById, progressByParent, statusById } = filtered;
  const hasFilters = hasActiveTaskFilters(displayFilters);
  const onlyClosed = hasFilters && filtered.totalCount > 0 && filtered.openCount === 0;
  // Keep the virtual row projection stable across selection and picker state changes.
  const expandedClosed = useMemo(
    () =>
      new Set(
        filtered.groups
          .filter((group) => group.isClosed && (closedOverrides.get(group.statusId) ?? onlyClosed))
          .map((group) => group.statusId),
      ),
    [filtered.groups, closedOverrides, onlyClosed],
  );
  const labelSections = useTaskLabelSections(
    filtered.groups,
    labels,
    labelGroup,
    groupByLabel,
    showCompleted,
    layout === "kanban",
    ordering,
  );
  const closedCount = filtered.totalCount - filtered.openCount;
  const rows = useTaskListRows({
    groups: filtered.groups,
    grouping,
    ordering,
    labelSections: layout === "list" ? labelSections : undefined,
    isProjectList,
    hasFilters,
    expandedClosed,
    projectsById,
    selectedTaskId,
    members,
  });
  const { flatItems, activeTaskId, memberNameById } = rows;

  const rowActions = taskListRowActions({
    updateTask,
    closePicker: () => setActivePicker(null),
    workspaceKey,
    statusById,
    memberNameById,
  });

  const selection = useTaskListSelection(canMutate, filtered.groups, rows.getRowOrder);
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
  );
  const preview = projectBulkTaskLabels(flatItems, selection.selected, labels, bulk.labelDraft);

  const { canvas, scrollToTask } = useTaskListVirtualizer(flatItems, groupByLabel);
  useTaskListKeyboard({
    canMutate,
    newTaskOpen,
    layout,
    projectId,
    flatItems,
    getRowOrder: rows.getRowOrder,
    activeTaskId,
    activeRowId: rows.activeRowId,
    onOpenTask,
    openNewTask,
    deleteTask,
    setSelectedTaskId,
    setActivePicker,
    scrollToTask,
    onSelectionShortcut(event, id) {
      if (manualOrder.handleShortcut(event, id, activeTaskId ?? undefined)) return true;
      if (
        id &&
        event.key.toLowerCase() === "x" &&
        !event.shiftKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey
      ) {
        if (!event.repeat) selection.toggleRow(id, false, activeTaskId ?? id);
        return true;
      }
      const handled = bulk.handleShortcut(event);
      if (handled) setActivePicker(null);
      return handled;
    },
  });

  function toggleClosedGroup(statusId: string) {
    setClosedOverrides((current) =>
      new Map(current).set(statusId, !(current.get(statusId) ?? onlyClosed)),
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

  return (
    <div className="relative flex min-h-0 w-full flex-1 flex-col [&:has([data-task-board-dragging])_[data-slot=task-bulk-bar]]:invisible">
      <TaskListToolbar
        scope={effectiveScope}
        onScopeChange={(next) => {
          setClosedOverrides(new Map());
          setScope(next);
          if (linkedLabelId !== undefined || linkedStatusId !== undefined)
            changeFilters(displayFilters);
        }}
        showViewSwitch={canMutate && !isProjectList}
        filters={displayFilters}
        onFiltersChange={changeFilters}
        projects={projects}
        grouping={grouping}
        ordering={ordering}
        onOrderingChange={setOrdering}
        onGroupingChange={(next) => saveGrouping({ grouping: next })}
        labelGroups={availableLabelGroups}
        showCompleted={groupByLabel ? showCompleted : undefined}
        onShowCompletedChange={(next) => saveGrouping({ showCompleted: next })}
        isProjectList={isProjectList}
        layout={layout}
        subTasks={display.subTasks}
        onSubTasksChange={display.setSubTasks}
        onLayoutChange={(next) => {
          bulk.clearSelection();
          setLayout(next);
        }}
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
          onChange: (value) => changeFilters({ ...displayFilters, labels: value }),
          onClear: () => changeFilters({ ...displayFilters, labels: undefined }),
        }}
      />

      {onlyClosed && !groupByLabel && (
        <p className="m-0 px-6 py-1.5 text-body text-fg-muted">
          {closedTaskFilterMessage(labelState.filter, labels.byId, labels.groups)}
        </p>
      )}
      {layout === "kanban" && filtered.totalCount > 0 ? (
        <TaskListKanban
          viewKey={JSON.stringify([effectiveScope, projectId, displayFilters])}
          groupKey={grouping}
          groups={filtered.groups}
          labelSections={labelSections}
          scopeId={labelGroup?.id}
          tasksById={tasksById}
          progressByParent={progressByParent}
          statuses={filtered.statuses}
          memberNameById={memberNameById}
          now={now}
          hasFilters={hasFilters}
          onlyClosed={onlyClosed}
          canMutate={canMutate}
          selection={selection}
          labels={labels}
          onOpenTask={onOpenTask}
          onChangeStatus={rowActions.handleChangeStatus}
          onMoveToEdge={manualOrder.moveToEdge}
          ordering={ordering}
          onSwitchToManual={() => setOrdering("manual")}
          onBoardMove={(positions) =>
            moveWorkspaceBoardTasks(session, positions, recordWorkspaceUndo)
          }
        />
      ) : flatItems.length === 0 && !(groupByLabel && closedCount > 0) ? (
        <TaskListEmptyState
          isProjectList={isProjectList}
          hasFilters={hasFilters}
          scope={effectiveScope}
          onClearFilters={() => changeFilters({})}
          onShowAll={() => setScope("all")}
        />
      ) : (
        <TaskListVirtualRows
          canvas={{ ...canvas, flatItems: preview.items }}
          selection={selection}
          completedFooter={
            groupByLabel && closedCount > 0
              ? {
                  count: closedCount,
                  shown: showCompleted,
                  toggle: () => saveGrouping({ showCompleted: !showCompleted }),
                }
              : undefined
          }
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
            moveToEdge: manualOrder.moveListSelection,
            toggleTask: display.toggleTask,
            ...rowActions,
          }}
        />
      )}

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
