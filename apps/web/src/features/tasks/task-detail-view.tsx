import { assigneeAccountId, memberAssignee } from "@sigo/tasks/contract";
import {
  findTaskStatusByRole,
  indexLiveTaskChildren,
  resolveTaskStatus,
  TASK_PRIORITY_LABELS,
  selectSubTaskProgress,
  type TaskPriority,
  type TaskRow,
} from "@sigo/tasks/contract";
import { useTaskUpdates, useWorkspaceTaskStatuses, useWorkspaceTasks } from "@sigo/tasks/headless";
import { useEffect, useRef, useState } from "react";

import {
  isActiveProject,
  useWorkspaceProjects,
} from "../workspaces/projects/workspace-projects.ts";
import { SubTasksSection } from "./sub-tasks-section.tsx";
import { TaskActivityTimeline } from "./task-activity-timeline.tsx";
import { TaskAncestorBreadcrumbs, TaskParentLine } from "./task-ancestor-navigation.tsx";
import { TaskDescriptionSection } from "./task-description-section.tsx";
import { TaskDetailHeader } from "./task-detail-header.tsx";
import {
  TaskDetailPropertiesSidebar,
  TaskDetailPropertyChips,
  type DetailPickerKind,
} from "./task-detail-properties.tsx";
import type { TaskDetailViewProps } from "./task-detail-view-types.ts";
export type {
  TaskDetailDescriptionSlotProps,
  TaskDetailViewProps,
} from "./task-detail-view-types.ts";
import { TaskDetailTitle } from "./task-detail-title.tsx";
import { taskAncestors } from "./task-detail-tree.ts";
import { formatShortDueDate } from "./task-glyphs.tsx";
import { TaskLabelControls, useWorkspaceTaskLabels } from "./task-label-controls.tsx";
import { TaskPageScroll } from "./task-page-scroll.tsx";
import { TaskParentPicker } from "./task-parent-picker.tsx";
import { resolvedTaskStatusChange } from "./task-status-resolution.ts";
import { TaskUndoToast } from "./task-undo-toast.tsx";
import { useTaskWorkConfirmation } from "./task-work-confirmation.tsx";
import { useTaskDetailActions } from "./use-task-detail-actions.ts";
import { formatTaskRef, useIsNarrowDetail } from "./use-task-detail-layout.ts";
import { useTaskParentPicker } from "./use-task-parent-picker.ts";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

// Workspace Task detail view matching DeskTaskDetail (`planned`, `menu`, `former-member`, `guest`,
// `width=narrow`; Decisions 0066, 0072, 0075, 0124; SIGO-654).
// Exposes `renderDescription` and `renderHistoryPanel` slots so SIGO-655 swaps in Tiptap 3 + Yjs
// collaborative editing and Description history with minimal diff.

export function TaskDetailView({
  task,
  linkedCommentId,
  onCloseTask,
  onOpenTask,
  onOpenProject,
  now: fixedNow,
  eventsOverride,
  forceNarrow,
  initialMenuOpen = false,
  renderDescription,
  renderHistoryPanel,
  onHistoryOpenChange,
}: TaskDetailViewProps) {
  const {
    workspace,
    serviceOrigin,
    session,
    members,
    currentAccountId,
    getAuthToken,
    createTask,
    createTaskBatch,
    queueNewTaskCollabSync,
    canMutate,
    workspaceKey,
    toastNotice,
    newTaskOpen,
    openNewTask,
    updateTask,
    deleteTask,
    moveTask,
    undoLast,
    showInfoToast,
    dismissToast,
  } = useWorkspaceTasksSession();

  const labels = useWorkspaceTaskLabels();
  const statusesQuery = useWorkspaceTaskStatuses(session);
  const { items: projectRows } = useWorkspaceProjects(session);
  const { items: taskRows } = useWorkspaceTasks(session);
  const updates = useTaskUpdates(session);
  const projects = projectRows.filter(isActiveProject);
  const project = projects.find(({ id }) => id === task.projectId);
  const statuses = statusesQuery.items;
  const ancestors = taskAncestors(task, taskRows);
  const parent = ancestors.at(-1);
  const childrenByParent = indexLiveTaskChildren(taskRows);
  const parentPicker = useTaskParentPicker({
    task,
    ancestors,
    childrenByParent,
    canMutate,
    moveTask,
  });
  const progressByParent = selectSubTaskProgress(taskRows, statuses);
  const containerRef = useRef<HTMLDivElement>(null);

  const isNarrow = useIsNarrowDetail(containerRef, forceNarrow);
  const [activePicker, setActivePicker] = useState<DetailPickerKind | null>(null);
  const confirmation = useTaskWorkConfirmation(members, (id) =>
    id === task.id ? task : undefined,
  );
  const [menuOpen, setMenuOpen] = useState(initialMenuOpen);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [subTaskComposerOpen, setSubTaskComposerOpen] = useState(false);
  const [revealedSubTasks, setRevealedSubTasks] = useState<readonly string[]>();
  const [trackedTaskId, setTrackedTaskId] = useState(task.id);
  const [clockNow, setClockNow] = useState(() => Date.now());

  if (task.id !== trackedTaskId) {
    setTrackedTaskId(task.id);
    setActivePicker(null);
    setHistoryOpen(false);
    setSubTaskComposerOpen(false);
    setRevealedSubTasks(undefined);
  }

  useEffect(() => {
    if (fixedNow !== undefined) return;
    const timer = setInterval(() => setClockNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [fixedNow]);

  function updateHistoryOpen(nextOpen: boolean) {
    setHistoryOpen(nextOpen);
    onHistoryOpenChange?.(nextOpen);
  }

  const now = fixedNow ?? clockNow;
  const statusById = new Map(statuses.map((status) => [status.id, status]));
  const memberNameById = new Map(members.map((member) => [member.accountId, member.name]));

  const refLabel = formatTaskRef(task, workspaceKey);
  const pendingNumber = task.number === null;
  const displayIdentifier = pendingNumber
    ? `${workspaceKey}-\u2026`
    : workspaceKey
      ? `${workspaceKey}-${String(task.number)}`
      : (task.identifier ?? `${workspaceKey}-${String(task.number)}`);

  const currentStatus = resolveTaskStatus(task.statusId, statusById);
  const canceledStatus = findTaskStatusByRole(statuses, "canceled");
  const canCancelTask =
    canMutate && canceledStatus !== undefined && currentStatus?.category !== "canceled";

  function handleChangeStatus(statusId: string) {
    setActivePicker(null);
    const target = resolvedTaskStatusChange(statusId, statusById);
    if (!canMutate || target.id === (currentStatus?.id ?? task.statusId)) return;
    updateTask(task, { statusId: target.id }, `${refLabel} moved to ${target.name}`);
  }

  function handleChangePriority(priority: TaskPriority) {
    setActivePicker(null);
    if (!canMutate || priority === task.priority) return;
    updateTask(task, { priority }, `${refLabel} priority set to ${TASK_PRIORITY_LABELS[priority]}`);
  }

  function handleChangeAssignee(accountId: string | null) {
    setActivePicker(null);
    if (!canMutate || accountId === assigneeAccountId(task.assignee)) return;
    const message =
      accountId === null
        ? `${refLabel} unassigned`
        : `${refLabel} assigned to ${memberNameById.get(accountId) ?? "member"}`;
    confirmation.request([task], accountId, () =>
      updateTask(task, { assignee: memberAssignee(accountId) }, message),
    );
  }

  function handleChangeDueDate(dueDate: string | null) {
    setActivePicker(null);
    if (!canMutate || dueDate === task.dueDate) return;
    const message =
      dueDate === null
        ? `${refLabel} due date cleared`
        : `${refLabel} due ${formatShortDueDate(dueDate)}`;
    updateTask(task, { dueDate }, message);
  }

  function handleChangeProject(projectId: string | null) {
    if (!canMutate || task.parentTaskId !== null || task.projectId === projectId) return;
    const name = projects.find(({ id }) => id === projectId)?.name;
    updateTask(
      task,
      { projectId },
      name ? `Moved ${displayIdentifier} to ${name}` : `Removed Project from ${displayIdentifier}`,
    );
  }

  function handleDeleteTask() {
    if (!canMutate) return;
    deleteTask(task);
    if (parent) onOpenTask(parent.identifier ?? parent.id);
    else onCloseTask();
  }

  function handleCancelTask() {
    if (!canCancelTask || !canceledStatus) return;
    handleChangeStatus(canceledStatus.id);
  }

  const { copyWithConfirmedNumber, copyLinkHint, copyIdHint, deleteHint } = useTaskDetailActions({
    task,
    session,
    workspace,
    serviceOrigin,
    showInfoToast,
    canMutate,
    newTaskOpen,
    menuOpen,
    activePicker,
    setActivePicker,
    openNewTask,
    onOpenSubTasks: () => setSubTaskComposerOpen(true),
    onDeleteTask: handleDeleteTask,
    onSetParent: () => parentPicker.run("set-task-parent"),
  });

  function openRelatedTask(related: TaskRow) {
    if (related.id !== task.id) onOpenTask(related.identifier ?? related.id);
  }

  const createdEventActorName = eventsOverride?.find((ev) => ev.kind === "created")?.actorName;

  const labelControls = (
    <TaskLabelControls
      task={task}
      labels={labels}
      canMutate={canMutate}
      mode={isNarrow ? "narrow" : "wide"}
      open={activePicker === "labels"}
      onOpenChange={(open) => setActivePicker(open ? "labels" : null)}
    />
  );
  const propertiesProps = {
    labelControls,
    task,
    statuses,
    members,
    canMutate,
    now,
    activePicker,
    onActivePickerChange: setActivePicker,
    onChangeStatus: handleChangeStatus,
    onChangePriority: handleChangePriority,
    onChangeAssignee: handleChangeAssignee,
    onChangeDueDate: handleChangeDueDate,
    projects,
    project,
    parentIdentifier: parent?.identifier ?? null,
    onChangeProject: handleChangeProject,
    ...(createdEventActorName ? { creatorFallbackName: createdEventActorName } : {}),
  };

  return (
    <div
      ref={containerRef}
      data-slot="task-detail-view"
      aria-label={`Task ${displayIdentifier} ${task.title}`}
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-card text-body text-fg"
    >
      {parentPicker.mode && (
        <TaskParentPicker
          mode={parentPicker.mode}
          task={task}
          rows={taskRows}
          excluded={parentPicker.excluded}
          statuses={statuses}
          onSelect={parentPicker.select}
          onClose={parentPicker.close}
        />
      )}
      <TaskDetailHeader
        workspaceName={workspace.name}
        project={project}
        displayIdentifier={displayIdentifier}
        pendingNumber={pendingNumber}
        ancestors={
          <TaskAncestorBreadcrumbs
            ancestors={ancestors}
            foldMiddle={isNarrow || ancestors.length > 4}
            onOpenTask={openRelatedTask}
          />
        }
        menuOpen={menuOpen}
        onMenuOpenChange={setMenuOpen}
        onTaskParentCommand={parentPicker.run}
        copyLinkHint={copyLinkHint}
        copyIdHint={copyIdHint}
        deleteHint={deleteHint}
        onCopyLink={() => copyWithConfirmedNumber("link")}
        onCopyId={() => copyWithConfirmedNumber("id")}
        canMutate={canMutate}
        parentTaskId={task.parentTaskId}
        canCancelTask={canCancelTask}
        projects={projects}
        historyPanelAvailable={renderHistoryPanel !== undefined}
        historyOpen={historyOpen}
        onToggleHistory={() => updateHistoryOpen(!historyOpen)}
        onCancelTask={handleCancelTask}
        onDeleteTask={handleDeleteTask}
        onCloseTask={onCloseTask}
        onOpenProject={onOpenProject}
        onChangeProject={handleChangeProject}
      />

      {/* Main split body: left column (Title + narrow chips + Description + Activity), right Properties/History column */}
      <div className={isNarrow ? "flex min-h-0 flex-1 flex-col" : "flex min-h-0 flex-1"}>
        {isNarrow &&
          historyOpen &&
          renderHistoryPanel?.({
            task,
            isNarrow: true,
            onClose: () => updateHistoryOpen(false),
          })}

        <TaskPageScroll hasNotice={toastNotice !== null}>
          <div className="flex w-full max-w-170 flex-none flex-col gap-5">
            <div>
              <TaskDetailTitle
                key={task.id}
                title={task.title}
                canMutate={canMutate}
                onRename={(title) => updateTask(task, { title }, `${refLabel} renamed`)}
              />

              {parent && (
                <TaskParentLine
                  parent={parent}
                  taskId={task.id}
                  siblings={childrenByParent.get(parent.id) ?? []}
                  statuses={statuses}
                  progress={progressByParent.get(parent.id)}
                  onOpenTask={openRelatedTask}
                />
              )}
            </div>

            {/* Folded property chips on narrow viewports */}
            {isNarrow && <TaskDetailPropertyChips {...propertiesProps} />}

            {/* Description section (clean seam for SIGO-655 Tiptap 3 + Yjs) */}
            {renderDescription ? (
              renderDescription({
                task,
                readOnly: !canMutate,
                historyOpen,
                onCloseHistory: () => updateHistoryOpen(false),
                onShowSubTasks: (ids) => setRevealedSubTasks([...ids]),
              })
            ) : (
              <TaskDescriptionSection task={task} readOnly={!canMutate} />
            )}

            <SubTasksSection
              key={task.id}
              parent={task}
              childrenByParent={childrenByParent}
              progressByParent={progressByParent}
              statuses={statuses}
              updates={updates}
              projects={projects}
              members={members}
              workspace={workspace}
              serviceOrigin={serviceOrigin}
              currentAccountId={currentAccountId}
              canMutate={canMutate}
              now={now}
              revealedTaskIds={revealedSubTasks}
              composerOpen={subTaskComposerOpen}
              onComposerOpenChange={setSubTaskComposerOpen}
              onOpenTask={openRelatedTask}
              onUpdate={updateTask}
              onMove={moveTask}
              onCreate={({ description, ...input }) => {
                const handle = createTask(input);
                if (description.trim().length > 0) {
                  void queueNewTaskCollabSync(handle.id, description, handle.confirmed);
                }
              }}
              labels={labels}
              onCreateBatch={createTaskBatch}
              getToken={getAuthToken}
            />

            <TaskActivityTimeline
              key={`activity:${task.id}`}
              task={task}
              // Without the ones that have no number yet: the Service does not know them, nor their event.
              subTaskIds={(childrenByParent.get(task.id) ?? [])
                .flatMap(({ id, number }) => (number === null ? [] : [id]))
                .join(" ")}
              statuses={statuses}
              now={now}
              eventsOverride={eventsOverride}
              linkedCommentId={linkedCommentId}
            />
          </div>
        </TaskPageScroll>
        {/* Right-hand Properties column or SIGO-655 Description history panel on wide viewports */}
        {!isNarrow &&
          (historyOpen && renderHistoryPanel ? (
            renderHistoryPanel({
              task,
              isNarrow: false,
              onClose: () => updateHistoryOpen(false),
            })
          ) : (
            <TaskDetailPropertiesSidebar {...propertiesProps} />
          ))}
      </div>

      {confirmation.dialog}
      {toastNotice && toastNotice.aboutTaskId !== task.id && (
        <TaskUndoToast notice={toastNotice} onUndo={undoLast} onDismiss={dismissToast} />
      )}
    </div>
  );
}
