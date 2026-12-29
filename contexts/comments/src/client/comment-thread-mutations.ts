import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import {
  SET_COMMENT_THREAD_RESOLUTION_MUTATION,
  COMMENT_THREADS_COLLECTION,
  setCommentThreadResolutionResultSchema,
  type SetCommentThreadResolutionInput,
  type CommentThread,
} from "../contract/comments.ts";

export interface SetCommentThreadResolutionOptimisticallyInput extends SetCommentThreadResolutionInput {
  readonly actorId: string;
  /** Null when it is not known on this device yet. The Service writes the real one. */
  readonly actorName: string | null;
}

/** Resolves a thread or opens it again at once, and sends it when the Service can be reached. */
export function setCommentThreadResolutionOptimistically(
  session: WorkspaceSyncSession,
  input: SetCommentThreadResolutionOptimisticallyInput,
): { readonly mutationId: string; readonly confirmed: Promise<CommentThread> } {
  const { threadId, resolution, actorId, actorName } = input;
  const mutationId = uuidv7();
  const payload: SetCommentThreadResolutionInput = { threadId, resolution };
  const shown: CommentThread["resolution"] = resolution && {
    resolvedBy: actorId,
    resolvedByName: actorName,
    resolvedAt: Date.now(),
    conclusionId: resolution.conclusionId,
  };
  const confirmed = session
    .mutate({
      mutationId,
      type: SET_COMMENT_THREAD_RESOLUTION_MUTATION,
      payload,
      optimistic: [
        {
          collection: COMMENT_THREADS_COLLECTION,
          op: "patch",
          id: threadId,
          patch: { resolution: shown },
        },
      ],
    })
    .then((ack) => setCommentThreadResolutionResultSchema.parse(ack.result).thread);
  return { mutationId, confirmed };
}
