import { setCommentReactionOptimistically } from "@sigo/comments/client";
import type { CommentRow } from "@sigo/comments/contract";

import { taskActivityRoster } from "./task-activity-people.tsx";
import type { TaskCommentReader } from "./task-comment-thread.tsx";
import { useTaskCommentActions } from "./use-task-comment-actions.ts";
import { useTaskCommentEditing } from "./use-task-comment-editing.ts";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

export function useCommentReader(
  task: { id: string; number?: number | null },
  now: number,
  readOnly = false,
): TaskCommentReader {
  const { session, members, currentAccountId, commentDrafts, isOffline, syncStatus } =
    useWorkspaceTasksSession();
  const roster = taskActivityRoster(members);
  // Guests write here too, so this is not `canMutate`.
  const canPost = !readOnly && currentAccountId !== null && syncStatus !== "upgrade-required";
  const editing = useTaskCommentEditing(task.id);
  const actionsFor = useTaskCommentActions(task, editing, canPost);

  function react({ id, subject }: CommentRow, emoji: string, reacted: boolean) {
    if (readOnly || currentAccountId === null) return;
    const sent = setCommentReactionOptimistically(session, {
      subject,
      commentId: id,
      emoji,
      reacted,
      accountId: currentAccountId,
      accountName: roster.get(currentAccountId) ?? null,
    });
    // A refusal is reported through `onMutationRejected`.
    void sent.catch(() => undefined);
  }

  return {
    accountId: currentAccountId,
    roster,
    isOffline,
    canPost,
    drafts: commentDrafts,
    now,
    actionsFor,
    onReact: react,
    editing,
  };
}
