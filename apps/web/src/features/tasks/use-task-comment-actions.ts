import {
  deleteTaskCommentOptimistically,
  restoreTaskCommentOptimistically,
  setTaskCommentThreadResolutionOptimistically,
  taskCommentThreadsCollectionDescriptor,
  type TaskDiscussionThread,
} from "@sigo/tasks/client";
import type { TaskComment } from "@sigo/tasks/contract";

import type { TaskCommentActions } from "./task-comment-menu.tsx";
import { copyTextToClipboard } from "./task-detail-helpers.ts";
import type { TaskCommentEditing } from "./use-task-comment-editing.ts";
import { useTaskThreadResolution } from "./use-task-thread-resolution.ts";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

/** What the reader may do with one comment of a thread. A deleted comment has no menu. */
export type TaskCommentActionsFor = (
  comment: TaskComment,
  thread: TaskDiscussionThread,
) => TaskCommentActions;

/** The menu of every comment of a Task, in the order of the TaskActivity board. */
export function useTaskCommentActions(
  editing: TaskCommentEditing,
  canPost: boolean,
): TaskCommentActionsFor {
  const { session, members, currentAccountId, role, showInfoToast, recordWorkspaceUndo } =
    useWorkspaceTasksSession();
  const resolutionActions = useTaskThreadResolution(canPost);

  async function copyText(body: string) {
    // The browser may refuse the clipboard, for example without focus.
    const copied = await copyTextToClipboard(body).catch(() => false);
    showInfoToast(copied ? "Text copied" : "Could not copy the text");
  }

  /** The conclusion that comes back settles its thread as before, unless it was settled otherwise since. */
  function concludeAgain({ id, resolution: before }: TaskDiscussionThread, conclusionId: string) {
    if (before?.conclusionId !== conclusionId || currentAccountId === null) return;
    const now = session.getCollection(taskCommentThreadsCollectionDescriptor).get(id)?.resolution;
    if (!now || now.conclusionId !== null) return;
    const settled = setTaskCommentThreadResolutionOptimistically(session, {
      threadId: id,
      resolution: { conclusionId },
      actorId: currentAccountId,
      actorName: members.find(({ accountId }) => accountId === currentAccountId)?.name ?? null,
    });
    void settled.confirmed.catch(() => undefined);
  }

  function remove(comment: TaskComment, thread: TaskDiscussionThread) {
    const deleted = deleteTaskCommentOptimistically(session, thread, comment.id);
    // A refusal is reported through `onMutationRejected`.
    void deleted.confirmed.catch(() => undefined);
    recordWorkspaceUndo(deleted.mutationId, "Comment deleted", () => {
      const restored = restoreTaskCommentOptimistically(session, thread, comment);
      void restored.confirmed.catch(() => undefined);
      concludeAgain(thread, comment.id);
    });
  }

  return (comment, thread) => {
    const { body } = comment;
    if (body === null) return [];
    const isMine = comment.authorId === currentAccountId;
    return [
      [
        ...(canPost && isMine ? [{ label: "Edit", onSelect: () => editing.open(comment.id) }] : []),
        { label: "Copy text", onSelect: () => void copyText(body) },
      ],
      resolutionActions(comment, thread),
      canPost && (isMine || role === "owner")
        ? [{ label: "Delete", onSelect: () => remove(comment, thread) }]
        : [],
    ];
  };
}
