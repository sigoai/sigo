import {
  indexLiveTaskChildren,
  resolveTaskStatus,
  selectSubTaskProgress,
  type TaskRow,
} from "@sigo/tasks/contract";
import { useTaskUpdates, useWorkspaceTaskStatuses, useWorkspaceTasks } from "@sigo/tasks/headless";
import { useRef, useState } from "react";

import {
  isActiveProject,
  useWorkspaceProjects,
} from "../workspaces/projects/workspace-projects.ts";
import { useVersionsEscape } from "../workspaces/versions/use-versions-escape.ts";
import { SubTasksSection } from "./sub-tasks-section.tsx";
import { taskActivityRoster } from "./task-activity-people.tsx";
import { TaskActivityTimeline } from "./task-activity-timeline.tsx";
import { TaskParentLine } from "./task-ancestor-navigation.tsx";
import { TaskDescriptionSection } from "./task-description-section.tsx";
import { TaskDetailHeader } from "./task-detail-header.tsx";
import { TaskDetailPropertiesSidebar, type DetailPickerKind } from "./task-detail-properties.tsx";
import { TaskDetailPropertyChips } from "./task-detail-property-chips.tsx";
import type { TaskDetailViewProps } from "./task-detail-view-types.ts";
import { useTaskListClock } from "./use-task-list-clock.ts";
import { useTaskLocation } from "./use-task-location.ts";
export type * from "./task-detail-view-types.ts";
import { TaskDetailTitle } from "./task-detail-title.tsx";
import { taskAncestors } from "./task-detail-tree.ts";
import { TaskLabelControls, useWorkspaceTaskLabels } from "./task-label-controls.tsx";
import { TaskPageScroll } from "./task-page-scroll.tsx";
import { TaskParentPicker } from "./task-parent-picker.tsx";
import { TaskResult } from "./task-result.tsx";
import { TaskReviewCard } from "./task-review-card.tsx";
import { TaskUndoToast } from "./task-undo-toast.tsx";
import { useTaskWorkConfirmation } from "./task-work-confirmation.tsx";
import { useTaskDetailActions } from "./use-task-detail-actions.ts";
import { useTaskDetailChanges } from "./use-task-detail-changes.ts";
import {
  formatTaskNumber,
  formatTaskRef,
  useIsNarrowDetail,
  useScrolledAway,
} from "./use-task-detail-layout.ts";
import { useTaskOutcome } from "./use-task-outcome.ts";
import { useTaskParentPicker } from "./use-task-parent-picker.ts";
import { useTaskRelations } from "./use-task-relations.tsx";
import { useTaskSteps } from "./use-task-steps.ts";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

// Workspace Task detail view matching DeskTaskDetail (`planned`, `menu`, `former-member`, `guest`,
// `width=narrow`; Decisions 0066, 0072, 0075, 0124; SIGO-654).

export function TaskDetailView({
  task,
  embedded = false,
  linkedCommentId,
  onCloseTask,
  onOpenTask,
  onStepToTask,
  onOpenProject,
  now: fixedNow,
  eventsOverride,
  forceNarrow,
  initialMenuOpen = false,
  renderDescription,
  renderHistoryPanel,
  onHistoryOpenChange,
  onShowHistory,
}: TaskDetailViewProps) {
  const {
    workspace,
    serviceOrigin,
    session,
    members,
    currentAccountId,
    getAuthToken,
    createTaskBatch,
    createTaskFromDraft,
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
  const { items: statuses } = useWorkspaceTaskStatuses(session);
  const projects = useWorkspaceProjects(session).items.filter(isActiveProject);
  const { items: taskRows } = useWorkspaceTasks(session);
  const updates = useTaskUpdates(session);
  const { newest, answer, ...outcome } = useTaskOutcome(session, workspace.id, task);
  const project = projects.find(({ id }) => id === task.projectId);
  const ancestors = taskAncestors(task, taskRows);
  const parent = ancestors.at(-1);
  const childrenByParent = indexLiveTaskChildren(taskRows);
  const relations = useTaskRelations({
    task,
    rows: taskRows,
    statuses,
    ancestors,
    childrenByParent,
    onOpenTask: openRelatedTask,
  });
  const parentPicker = useTaskParentPicker({
    task,
    ancestors,
    childrenByParent,
    canMutate,
    moveTask,
    onRelation: relations.open,
  });
  const progressByParent = selectSubTaskProgress(taskRows, statuses);
  const containerRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const isTitleAway = useScrolledAway(titleRef);
  const steps = useTaskSteps({
    workspaceId: workspace.id,
    taskId: task.id,
    rows: taskRows,
    statuses,
    accountId: currentAccountId,
    waitingSince: (id) => updates.get(id)?.waiting?.since,
    onStepToTask: onStepToTask ?? onOpenTask,
  });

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

  if (task.id !== trackedTaskId) {
    setTrackedTaskId(task.id);
    setActivePicker(null);
    setHistoryOpen(false);
    setSubTaskComposerOpen(false);
    setRevealedSubTasks(undefined);
  }

  useVersionsEscape(historyOpen, () => {
    updateHistoryOpen(false);
    containerRef.current?.querySelector<HTMLButtonElement>('[aria-label="More actions"]')?.focus();
  });
  function updateHistoryOpen(nextOpen: boolean) {
    setHistoryOpen(nextOpen);
    onHistoryOpenChange?.(nextOpen);
  }
  const now = useTaskListClock(fixedNow);
  const statusById = new Map(statuses.map((status) => [status.id, status]));
  const memberNameById = taskActivityRoster(members);

  const refLabel = formatTaskRef(task, workspaceKey);
  const displayIdentifier = formatTaskNumber(task, workspaceKey);
  useTaskLocation(workspace, task, displayIdentifier, linkedCommentId, embedded);
  const currentStatus = resolveTaskStatus(task.statusId, statusById);

  const changes = useTaskDetailChanges({
    task,
    reference: refLabel,
    displayIdentifier,
    currentStatusId: currentStatus?.id ?? task.statusId,
    statusById,
    memberNameById,
    projects,
    requestAssign: confirmation.request,
    closePicker: () => setActivePicker(null),
  });

  function handleDeleteTask() {
    if (!canMutate) return;
    deleteTask(task);
    if (parent) onOpenTask(parent.identifier ?? parent.id);
    else onCloseTask();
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
    onTaskCommand: parentPicker.run,
    onStep: (step) => steps.header.onStep(step, false),
  });

  function openRelatedTask(related: TaskRow) {
    if (related.id !== task.id) onOpenTask(related.identifier ?? related.id);
  }

  const propertiesProps = {
    ...relations.properties,
    labelControls: (
      <TaskLabelControls
        task={task}
        labels={labels}
        canMutate={canMutate}
        mode="fact"
        open={activePicker === "labels"}
        onOpenChange={(open) => setActivePicker(open ? "labels" : null)}
      />
    ),
    task,
    statuses,
    members,
    canMutate,
    now,
    activePicker,
    onActivePickerChange: setActivePicker,
    onChangeStatus: changes.changeStatus,
    onChangePriority: changes.changePriority,
    onChangeAssignee: changes.changeAssignee,
    onChangeDueDate: changes.changeDueDate,
    projects,
    project,
    parentIdentifier: parent?.identifier ?? null,
    onChangeProject: changes.changeProject,
    creatorFallbackName:
      eventsOverride?.find(({ kind }) => kind === "created")?.actorName ?? undefined,
  };

  const history = historyOpen
    ? renderHistoryPanel?.({ task, isNarrow, onClose: () => updateHistoryOpen(false) })
    : undefined;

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
      {relations.picker}
      <TaskDetailHeader
        workspaceName={workspace.name}
        project={project}
        displayIdentifier={displayIdentifier}
        pendingNumber={task.number === null}
        ancestors={ancestors}
        isNarrow={isNarrow}
        onOpenTask={openRelatedTask}
        scrolledTitle={isTitleAway ? task.title : undefined}
        {...steps.header}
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
        canCancelTask={changes.cancelTask !== undefined}
        projects={projects}
        historyPanelAvailable={renderHistoryPanel !== undefined}
        showHistory={historyOpen && isNarrow ? onShowHistory : undefined}
        onToggleHistory={() => updateHistoryOpen(!historyOpen)}
        onCancelTask={() => changes.cancelTask?.()}
        onDeleteTask={handleDeleteTask}
        onCloseTask={onCloseTask}
        onOpenProject={onOpenProject}
        onChangeProject={changes.changeProject}
      />

      <div className="relative flex min-h-0 flex-1 flex-col">
        {isNarrow && history}

        <TaskPageScroll
          {...(linkedCommentId !== undefined && { opensAt: "comment" })}
          beside={!isNarrow && (history ?? <TaskDetailPropertiesSidebar {...propertiesProps} />)}
          notice={
            !embedded &&
            toastNotice &&
            toastNotice.aboutTaskId !== task.id && (
              <TaskUndoToast notice={toastNotice} onUndo={undoLast} onDismiss={dismissToast} />
            )
          }
          footer={
            newest && (
              <TaskReviewCard
                key={task.id}
                task={task}
                delivery={newest}
                isUnsent={outcome.isUnsent}
                reference={refLabel}
                statuses={statuses}
                next={steps.next}
                onReviewNext={steps.onReviewNext}
                isBesideProject={embedded}
                onClose={onCloseTask}
                onAssign={changes.changeAssignee}
                onOpenTask={openRelatedTask}
              />
            )
          }
        >
          <div>
            <TaskDetailTitle
              key={task.id}
              ref={titleRef}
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
          <div className="sigo-task-text -mt-2">
            {renderDescription ? (
              renderDescription({
                task,
                readOnly: !canMutate,
                historyOpen,
                onShowSubTasks: (ids) => setRevealedSubTasks([...ids]),
                answer,
                onChecklistStand: outcome.onChecklistStand,
              })
            ) : (
              <TaskDescriptionSection task={task} readOnly={!canMutate} answer={answer} />
            )}
          </div>

          <SubTasksSection
            key={task.id}
            parent={task}
            childrenByParent={childrenByParent}
            progressByParent={progressByParent}
            waitingByTask={relations.waitingByTask}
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
            onCreate={createTaskFromDraft}
            onCreateBatch={createTaskBatch}
            getToken={getAuthToken}
          />

          {newest && (
            <TaskResult
              key={`result:${task.id}`}
              deliveries={outcome.deliveries}
              stand={outcome.stand}
              workspaceId={workspace.id}
              roster={memberNameById}
              currentAccountId={currentAccountId}
              now={now}
            />
          )}

          <TaskActivityTimeline
            readOnly={embedded && !canMutate}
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
        </TaskPageScroll>
      </div>

      {confirmation.dialog}
    </div>
  );
}
