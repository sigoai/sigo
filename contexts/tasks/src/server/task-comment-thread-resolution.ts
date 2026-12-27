import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  setTaskCommentThreadResolutionInputSchema,
  type SetTaskCommentThreadResolutionResult,
} from "../contract/task-comments.ts";
import {
  hasLiveComment,
  requireLiveTask,
  requireThread,
  writeThreadResolution,
} from "./task-comment-store.ts";

// How a comment thread ends, and how it goes on (ADR-0112, decision 0215).

const storedReplySchema = z.object({ deletedAt: z.number().nullable() });

export function handleSetTaskCommentThreadResolution(
  ctx: WorkspaceMutationContext,
  rawPayload: unknown,
): SetTaskCommentThreadResolutionResult {
  const parsed = setTaskCommentThreadResolutionInputSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid comment thread resolution.");
  }
  const thread = requireThread(ctx.tx, parsed.data.threadId);
  requireLiveTask(ctx, thread.taskId);
  if (!hasLiveComment(ctx.tx, thread.id)) {
    throw new WorkspaceStoreError("NOT_FOUND", "This comment thread was deleted.");
  }

  const wanted = parsed.data.resolution;
  if (wanted === null) {
    return {
      thread: thread.resolution === null ? thread : writeThreadResolution(ctx, thread, null),
    };
  }
  const conclusionId =
    wanted.conclusionId === null ? null : liveConclusion(ctx, thread.id, wanted.conclusionId);
  // Two people who agree do not take the thread from each other.
  if (thread.resolution?.conclusionId === conclusionId) return { thread };
  return {
    thread: writeThreadResolution(ctx, thread, {
      resolvedBy: ctx.actorAccountId,
      resolvedByName: ctx.actorName,
      resolvedAt: ctx.now,
      conclusionId,
    }),
  };
}

/** A reply that was deleted meanwhile settles the thread without a conclusion, as deleting it later does. */
function liveConclusion(
  ctx: WorkspaceMutationContext,
  threadId: string,
  replyId: string,
): string | null {
  const raw = ctx.tx.get(
    `SELECT deleted_at AS deletedAt FROM task_comments
     WHERE id = ? AND thread_id = ? AND id <> thread_id`,
    replyId,
    threadId,
  );
  if (!raw) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "A conclusion is a reply in its own thread.");
  }
  return storedReplySchema.parse(raw).deletedAt === null ? replyId : null;
}
