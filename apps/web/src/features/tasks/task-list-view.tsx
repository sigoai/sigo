import {
  EMPTY_TASK_LABEL_FILTER,
  type TaskListFilters,
  type TaskListScope,
  type TaskRow,
  type TaskStatusCategory,
} from "@sigo/tasks/contract";
import type { WorkspaceProject } from "@sigo/workspaces/contract";
import { useEffect, useMemo, useState } from "react";

import { projectBulkTaskLabels, TaskBulkBar } from "./task-bulk-bar.tsx";
import { useTaskGrouping, useTaskDisplayPreferences } from "./task-display-preferences.ts";
import { useWorkspaceTaskLabels } from "./task-label-controls.tsx";
import { useTaskLabelSections } from "./task-label-grouping.ts";
import {
  TaskListEmptyState,
  TaskListFirstLoad,
  WorkspaceTaskListEmptyState,
} from "./task-list-first-load.tsx";
import { TaskListKanban } from "./task-list-kanban.tsx";
import { taskListRowActions } from "./task-list-row-actions.ts";
import type { ActiveRowPickerKind } from "./task-list-row.tsx";
import { hasActiveTaskFilters, TaskListToolbar, type TaskLayout } from "./task-list-toolbar.tsx";
import { TaskListVirtualRows } from "./task-list-virtual-rows.tsx";
import { TaskUndoToast } from "./task-undo-toast.tsx";
import { useTaskBulkActions } from "./use-task-bulk-actions.ts";
import { useTaskListKeyboard } from "./use-task-list-keyboard.ts";
import { closedTaskFilterMessage, useTaskListLabelFilter } from "./use-task-list-label-filter.ts";
import { useTaskListProjects, useTaskListQuery } from "./use-task-list-query.ts";
import { useTaskListRows } from "./use-task-list-rows.ts";
import { useTaskListSelection } from "./use-task-list-selection.ts";
import { useTaskListVirtualizer } from "./use-task-list-virtualizer.ts";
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
  const { grouping, labelGroup, groupByLabel, availableLabelGroups, showCompleted, saveGrouping } =
    useTaskGrouping(currentAccountId, workspace.id, fixedProjectId, labels.groups);
  const display = useTaskDisplayPreferences();
  const { projects, projectsById, filterId } = useTaskListProjects(
    session,
    linkedLabelId === undefined ? taskProjectFilterId : undefined,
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
  const filtered = useTaskListQuery(session, {
    scope: effectiveScope,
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
          .filter((group) => group.isClosed && (closedOverrides.get(group.category) ?? onlyClosed))
          .map((group) => group.category),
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
  );
  const closedCount = filtered.totalCount - filtered.openCount;
  const rows = useTaskListRows({
    groups: filtered.groups,
    grouping,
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

  const selection = useTaskListSelection(
    canMutate && layout === "list",
    filtered.groups,
    rows.getRowOrder,
  );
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
          labels={labels}
          onOpenTask={onOpenTask}
          onChangeStatus={rowActions.handleChangeStatus}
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
