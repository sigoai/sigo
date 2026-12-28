import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import {
  SET_TASK_COMMENT_REACTION_MUTATION,
  TASK_COMMENT_REACTIONS_COLLECTION,
  taskCommentReactionId,
  type SetTaskCommentReactionInput,
  type TaskCommentReaction,
} from "../contract/task-comment-reactions.ts";

export interface SetTaskCommentReactionOptimisticallyInput extends SetTaskCommentReactionInput {
  readonly taskId: string;
  readonly accountId: string;
  /** Null when it is not known on this device yet. The Service writes the real one. */
  readonly accountName: string | null;
}

/** Reacts to a comment, or takes the reaction back, at once. It is sent when the Service can be reached. */
export function setTaskCommentReactionOptimistically(
  session: WorkspaceSyncSession,
  input: SetTaskCommentReactionOptimisticallyInput,
): Promise<unknown> {
  const { taskId, commentId, emoji, reacted, accountId, accountName } = input;
  const id = taskCommentReactionId(input);
  const payload: SetTaskCommentReactionInput = { commentId, emoji, reacted };
  const item: TaskCommentReaction = {
    id,
    taskId,
    commentId,
    emoji,
    accountId,
    accountName,
    createdAt: Date.now(),
  };
  return session.mutate({
    mutationId: uuidv7(),
    type: SET_TASK_COMMENT_REACTION_MUTATION,
    payload,
    optimistic: [
      reacted
        ? { collection: TASK_COMMENT_REACTIONS_COLLECTION, op: "upsert", item }
        : { collection: TASK_COMMENT_REACTIONS_COLLECTION, op: "delete", id },
    ],
  });
}
