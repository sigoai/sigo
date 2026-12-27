import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import {
  SET_TASK_COMMENT_THREAD_RESOLUTION_MUTATION,
  TASK_COMMENT_THREADS_COLLECTION,
  setTaskCommentThreadResolutionResultSchema,
  type SetTaskCommentThreadResolutionInput,
  type TaskCommentThread,
} from "../contract/task-comments.ts";

export interface SetTaskCommentThreadResolutionOptimisticallyInput extends SetTaskCommentThreadResolutionInput {
  readonly actorId: string;
  /** Null when it is not known on this device yet. The Service writes the real one. */
  readonly actorName: string | null;
}

/** Resolves a thread or opens it again at once, and sends it when the Service can be reached. */
export function setTaskCommentThreadResolutionOptimistically(
  session: WorkspaceSyncSession,
  input: SetTaskCommentThreadResolutionOptimisticallyInput,
): { readonly mutationId: string; readonly confirmed: Promise<TaskCommentThread> } {
  const { threadId, resolution, actorId, actorName } = input;
  const mutationId = uuidv7();
  const payload: SetTaskCommentThreadResolutionInput = { threadId, resolution };
  const shown: TaskCommentThread["resolution"] = resolution && {
    resolvedBy: actorId,
    resolvedByName: actorName,
    resolvedAt: Date.now(),
    conclusionId: resolution.conclusionId,
  };
  const confirmed = session
    .mutate({
      mutationId,
      type: SET_TASK_COMMENT_THREAD_RESOLUTION_MUTATION,
      payload,
      optimistic: [
        {
          collection: TASK_COMMENT_THREADS_COLLECTION,
          op: "patch",
          id: threadId,
          patch: { resolution: shown },
        },
      ],
    })
    .then((ack) => setTaskCommentThreadResolutionResultSchema.parse(ack.result).thread);
  return { mutationId, confirmed };
}
