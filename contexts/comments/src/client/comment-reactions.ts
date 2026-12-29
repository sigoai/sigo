import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import {
  SET_COMMENT_REACTION_MUTATION,
  COMMENT_REACTIONS_COLLECTION,
  commentReactionId,
  type SetCommentReactionInput,
  type CommentReaction,
} from "../contract/comment-reactions.ts";
import type { CommentSubject } from "../contract/comments.ts";

export interface SetCommentReactionOptimisticallyInput extends SetCommentReactionInput {
  readonly subject: CommentSubject;
  readonly accountId: string;
  /** Null when it is not known on this device yet. The Service writes the real one. */
  readonly accountName: string | null;
}

/** Reacts to a comment, or takes the reaction back, at once. It is sent when the Service can be reached. */
export function setCommentReactionOptimistically(
  session: WorkspaceSyncSession,
  input: SetCommentReactionOptimisticallyInput,
): Promise<unknown> {
  const { subject, commentId, emoji, reacted, accountId, accountName } = input;
  const id = commentReactionId(input);
  const payload: SetCommentReactionInput = { commentId, emoji, reacted };
  const item: CommentReaction = {
    id,
    subject,
    commentId,
    emoji,
    accountId,
    accountName,
    createdAt: Date.now(),
  };
  return session.mutate({
    mutationId: uuidv7(),
    type: SET_COMMENT_REACTION_MUTATION,
    payload,
    optimistic: [
      reacted
        ? { collection: COMMENT_REACTIONS_COLLECTION, op: "upsert", item }
        : { collection: COMMENT_REACTIONS_COLLECTION, op: "delete", id },
    ],
  });
}
