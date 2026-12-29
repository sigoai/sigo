import {
  createDiscussion,
  setCommentThreadResolutionOptimistically,
  withDiscussion,
  type Discussion,
  type DiscussionThread,
} from "@sigo/comments/client";
import type { CommentRow, CommentThread } from "@sigo/comments/contract";

import type { TaskCommentAction } from "./task-comment-menu.tsx";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

type Resolution = CommentThread["resolution"];

function sameResolution(a: Resolution, b: Resolution): boolean {
  if (a === null || b === null) return a === b;
  return a.resolvedBy === b.resolvedBy && a.conclusionId === b.conclusionId;
}

/** What the menu of a comment offers to settle its thread, or to open it again. Guests may do both. */
export function useTaskThreadResolution(
  canPost: boolean,
): (comment: CommentRow, thread: DiscussionThread) => readonly TaskCommentAction[] {
  const { session, members, currentAccountId, recordWorkspaceUndo, showInfoToast } =
    useWorkspaceTasksSession();

  function send(threadId: string, resolution: { readonly conclusionId: string | null } | null) {
    if (currentAccountId === null) return undefined;
    const { mutationId, confirmed } = setCommentThreadResolutionOptimistically(session, {
      threadId,
      resolution,
      actorId: currentAccountId,
      actorName: members.find(({ accountId }) => accountId === currentAccountId)?.name ?? null,
    });
    // A refusal is reported through `onMutationRejected`.
    void confirmed.catch(() => undefined);
    return mutationId;
  }

  function settle(
    { id, subject, resolution: before }: DiscussionThread,
    resolution: { readonly conclusionId: string | null } | null,
    label: string,
  ) {
    const read = (discussion: Discussion) =>
      discussion.getState().threads.find((thread) => thread.id === id);
    const mutationId = send(id, resolution);
    if (mutationId === undefined) return;
    const left = read(createDiscussion(session, subject.id, subject.kind));
    // By then another page may be open.
    recordWorkspaceUndo(mutationId, label, () =>
      withDiscussion(
        session,
        subject.id,
        (discussion) => {
          const now = read(discussion);
          const known = new Set(left?.comments.map((comment) => comment.id));
          if (
            !left ||
            !now ||
            !sameResolution(now.resolution, left.resolution) ||
            now.comments.some((comment) => !known.has(comment.id))
          ) {
            // Undoing it now would hide a new reply, or take back what somebody else decided.
            showInfoToast("Not undone", "The thread has changed since.");
            return;
          }
          send(id, before && { conclusionId: before.conclusionId });
        },
        subject.kind,
      ),
    );
  }

  return (comment, thread) => {
    if (!canPost) return [];
    const { resolution } = thread;
    const actions: TaskCommentAction[] = [];
    if (comment.id !== thread.id && resolution?.conclusionId !== comment.id) {
      actions.push({
        label: "Resolve with this reply",
        onSelect: () =>
          settle(
            thread,
            { conclusionId: comment.id },
            resolution ? "Conclusion changed" : "Thread resolved",
          ),
      });
    }
    // Any comment of a resolved thread opens it again: the first one may be deleted.
    if (resolution) {
      actions.push({
        label: "Reopen thread",
        onSelect: () => settle(thread, null, "Thread reopened"),
      });
    } else if (comment.id === thread.id) {
      actions.push({
        label: "Resolve thread",
        onSelect: () => settle(thread, { conclusionId: null }, "Thread resolved"),
      });
    }
    return actions;
  };
}
