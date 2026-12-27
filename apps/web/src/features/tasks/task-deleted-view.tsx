import type { DeletedTaskInfo } from "@sigo/tasks/contract";
import type { WorkspaceMember } from "@sigo/workspaces/contract";

import { formatTaskDetailDate } from "./task-detail-helpers.ts";
import { TaskKeyHeader } from "./task-key-header.tsx";
import { TaskUndoToast } from "./task-undo-toast.tsx";
import { UnsentTaskComments } from "./unsent-task-comments.tsx";
import { useOptionalWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

// Deleted Task page matching DeskTaskDetail `deleted` state (Decision 0124, SIGO-654):
// shows `<KEY>-<N> was deleted`, who deleted it (with `Former member` if departed) and when,
// the 30-day restore deadline, and the `Restore` button only when `canRestore` is true.

const BUTTON_CLASS =
  "inline-flex h-8.5 flex-none cursor-pointer items-center rounded-capsule border-0 bg-fill-regular px-4 text-body font-medium text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus disabled:opacity-60";

export interface TaskDeletedViewProps {
  readonly workspaceName: string;
  readonly deletedInfo: DeletedTaskInfo;
  readonly members: readonly WorkspaceMember[];
  readonly onCloseTask: () => void;
  readonly onOpenTask?: ((taskKey: string) => void) | undefined;
  readonly onRestore: () => void;
  readonly restoring?: boolean | undefined;
}

export function TaskDeletedView({
  workspaceName,
  deletedInfo,
  members,
  onCloseTask,
  onOpenTask,
  onRestore,
  restoring = false,
}: TaskDeletedViewProps) {
  const session = useOptionalWorkspaceTasksSession();
  const hasRoster = members.length > 0;
  const activeDeleter = deletedInfo.deletedBy
    ? members.find((member) => member.accountId === deletedInfo.deletedBy)
    : undefined;
  const isFormerMember =
    hasRoster && deletedInfo.deletedBy.length > 0 && activeDeleter === undefined;
  const baseName = activeDeleter?.name ?? deletedInfo.deletedByName;
  const deleterLabel = isFormerMember ? `${baseName} (Former member)` : baseName;

  const deletedDate = formatTaskDetailDate(deletedInfo.deletedAt);
  const deadlineDate = formatTaskDetailDate(deletedInfo.restoreDeadline);
  const deletionRoot = deletedInfo.deletionRoot;
  const deletedWithParent = deletionRoot && deletionRoot.taskId !== deletedInfo.taskId;
  const heading = deletedWithParent
    ? `Deleted with ${deletionRoot.identifier}`
    : `${deletedInfo.identifier} was deleted`;
  const description = deletedWithParent
    ? `${deleterLabel} deleted ${deletionRoot.identifier} ${deletionRoot.title} on ${deletedDate}, and ${deletedInfo.identifier} ${deletedInfo.title} with it.`
    : `${deleterLabel} deleted ${deletedInfo.title} on ${deletedDate}.`;
  const restoreLabel =
    deletionRoot && deletionRoot.subTaskCount > 0
      ? `Restore ${deletionRoot.identifier} and ${deletionRoot.subTaskCount} sub-task${deletionRoot.subTaskCount === 1 ? "" : "s"}`
      : "Restore";
  const restoreTogether = deletionRoot
    ? `${deletedInfo.canRestore ? "You" : `${baseName} or the Workspace Owner`} can restore them together until ${deadlineDate}.`
    : null;
  const restoreCopy = deletedInfo.canRestore
    ? `You can restore it until ${deadlineDate}.`
    : `Only ${baseName} or a Workspace Owner can restore it until ${deadlineDate}.`;

  return (
    <div
      data-slot="task-deleted-view"
      className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-card"
    >
      <TaskKeyHeader
        workspaceName={workspaceName}
        taskKey={deletedInfo.identifier}
        onCloseTask={onCloseTask}
        ancestor={
          deletedWithParent && onOpenTask
            ? { title: deletionRoot.title, onOpen: () => onOpenTask(deletionRoot.identifier) }
            : undefined
        }
      />

      <section
        aria-label={heading}
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4.5 overflow-y-auto px-10 pb-24 text-center"
      >
        <div className="flex max-w-100 flex-col gap-1.5">
          <h1 className="m-0 text-title font-semibold text-fg">{heading}</h1>
          <p className="m-0 text-body leading-5 text-fg-muted">
            {description} {restoreTogether ?? restoreCopy}
          </p>
        </div>
        {session && (
          <UnsentTaskComments
            session={session.session}
            drafts={session.commentDrafts}
            taskId={deletedInfo.taskId}
          />
        )}
        {deletedInfo.canRestore ? (
          <button type="button" disabled={restoring} onClick={onRestore} className={BUTTON_CLASS}>
            {restoreLabel}
          </button>
        ) : (
          <button type="button" onClick={onCloseTask} className={BUTTON_CLASS}>
            All Tasks
          </button>
        )}
      </section>
      {session?.toastNotice &&
        session.toastNotice.aboutTaskId !== deletedInfo.taskId &&
        (session.canMutate || !session.toastNotice.undoable) && (
          <TaskUndoToast
            notice={session.toastNotice}
            onUndo={session.undoLast}
            onDismiss={session.dismissToast}
          />
        )}
    </div>
  );
}
