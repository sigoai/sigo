import { SyncMutationNotQueuedError, SyncUpgradeRequiredError } from "@sigo/sync-client";
import {
  editTaskCommentOptimistically,
  postTaskCommentOptimistically,
  taskCommentsCollectionDescriptor,
} from "@sigo/tasks/client";
import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { useEffect, useEffectEvent } from "react";

import { COMMENT_NOT_SAVED_PROBLEM, EDIT_NOT_SAVED_PROBLEM } from "./refused-task-comments.ts";
import type { SendingTaskComment, TaskCommentDraftStore } from "./task-comment-drafts.ts";

// The way of a text from its field to the outbox (ADR-0112). The draft store keeps it until the outbox has it. When Sigo
// stops in between, the next start sends it again under the same id, which the outbox and the Service take only once.

/** Whether the device could not even keep a change, so that no refusal will ever bring it back. */
function isCommentLost(error: unknown): boolean {
  return error instanceof SyncMutationNotQueuedError || error instanceof SyncUpgradeRequiredError;
}

export interface TaskCommentAuthor {
  readonly id: string;
  /** Null when it is not known on this device yet. */
  readonly name: string | null;
}

/** Shows a text that has left its field as a comment, a reply or an edit, and queues it. */
export function sendTaskComment(
  session: WorkspaceSyncSession,
  drafts: TaskCommentDraftStore,
  author: TaskCommentAuthor,
  { id, target, taskId, text }: SendingTaskComment,
  { resume = false } = {},
): void {
  const separator = target.indexOf(":");
  const kind = target.slice(0, separator);
  const about = target.slice(separator + 1);
  const queueing = { resume, onQueued: () => drafts.sent(id) };
  const { confirmed } =
    kind === "comment"
      ? editTaskCommentOptimistically(
          session,
          { id: about, body: text },
          { mutationId: id, ...queueing },
        )
      : postTaskCommentOptimistically(session, {
          id,
          taskId,
          threadId: kind === "thread" ? about : undefined,
          body: text,
          authorId: author.id,
          authorName: author.name,
          ...queueing,
        });
  void confirmed.catch((error: unknown) => {
    // `useRefusedTaskComments` handles a refusal. Here the device could not even keep the text.
    if (!isCommentLost(error)) return;
    // The next session of this Workspace sends it. Signing out or leaving has removed it.
    if (["closed", "revoked"].includes(session.getStatus())) return;
    drafts.giveBack({
      mutationId: id,
      target,
      taskId,
      text,
      problem: kind === "comment" ? EDIT_NOT_SAVED_PROBLEM : COMMENT_NOT_SAVED_PROBLEM,
    });
  });
}

/** Sends what the last start of Sigo could not finish. */
export function useUnfinishedTaskComments(
  session: WorkspaceSyncSession | null,
  drafts: TaskCommentDraftStore,
  accountId: string | null,
): void {
  const resume = useEffectEvent((to: WorkspaceSyncSession) => {
    if (accountId === null) return;
    for (const comment of drafts.sending())
      sendTaskComment(to, drafts, { id: accountId, name: null }, comment, { resume: true });
  });
  // The browser writes drafts to disk some seconds late. When it was killed, the draft of a comment that
  // was posted can still be there. It goes when the comment of its name is known.
  const forgetPosted = useEffectEvent(async (from: WorkspaceSyncSession) => {
    for (const [target, { id }] of Object.entries(drafts.getState())) {
      const isPosted = await from.findPartition(taskCommentsCollectionDescriptor, id);
      if (isPosted && drafts.getState()[target]?.id === id) drafts.discard(target);
    }
  });

  useEffect(() => {
    if (!session || accountId === null) return;
    let over = false;
    void session.localReady.then(() => {
      if (over) return;
      resume(session);
      void forgetPosted(session);
    });
    // The Service may know of one that this device never stored.
    let isCaughtUp = false;
    const stop = session.subscribe(() => {
      if (isCaughtUp || session.getStatus() !== "synced") return;
      isCaughtUp = true;
      void forgetPosted(session);
    });
    return () => {
      over = true;
      stop();
    };
  }, [session, accountId]);
}
