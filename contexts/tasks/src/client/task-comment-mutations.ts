import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import {
  POST_TASK_COMMENT_MUTATION,
  TASK_COMMENTS_COLLECTION,
  TASK_COMMENT_THREADS_COLLECTION,
  postTaskCommentResultSchema,
  type PostTaskCommentInput,
  type TaskComment,
  type TaskCommentThread,
} from "../contract/task-comments.ts";
import { createTaskDiscussion } from "./task-discussion.ts";

export interface PostTaskCommentOptimisticallyInput {
  readonly taskId: string;
  /** Replies to this thread. Without it the comment starts one. */
  readonly threadId?: string | undefined;
  /** Markdown, trimmed and within `MAX_TASK_COMMENT_LENGTH`. */
  readonly body: string;
  readonly authorId: string;
  /** Null when it is not known on this device yet. The Service writes the real one. */
  readonly authorName: string | null;
  /** Names the comment and its change. The same name again, after a restart, does not post twice. */
  readonly id?: string | undefined;
  /** Another start of the app may have queued it already. */
  readonly resume?: boolean | undefined;
  readonly onQueued?: (() => void) | undefined;
}

/** Shows a comment at once and sends it when the Service can be reached. */
export function postTaskCommentOptimistically(
  session: WorkspaceSyncSession,
  input: PostTaskCommentOptimisticallyInput,
): { readonly id: string; readonly confirmed: Promise<TaskComment> } {
  const { taskId, body, authorId, authorName, resume, onQueued } = input;
  const now = Date.now();
  const id = input.id ?? uuidv7(now);
  const threadId = input.threadId ?? id;
  // The last word stands last, also when the clock of this device runs behind the Service's. A comment
  // of a Task that is not open waits for the Service to know its place.
  const latest = createTaskDiscussion(session, taskId)
    .getState()
    .threads.filter((thread) => input.threadId === undefined || thread.id === threadId)
    .flatMap(({ comments }) => comments.map(({ createdAt }) => createdAt + 1));
  const comment: TaskComment = {
    id,
    taskId,
    threadId,
    body,
    authorId,
    authorName,
    via: null,
    createdAt: Math.max(now, ...latest),
    editedAt: null,
    deletedAt: null,
  };
  const thread: TaskCommentThread = { id, taskId, resolution: null };
  const payload: PostTaskCommentInput =
    input.threadId === undefined ? { id, taskId, body } : { id, threadId, body };

  const confirmed = session
    .mutate({
      mutationId: id,
      resume,
      onQueued,
      type: POST_TASK_COMMENT_MUTATION,
      payload,
      optimistic: [
        ...(input.threadId === undefined
          ? [{ collection: TASK_COMMENT_THREADS_COLLECTION, op: "upsert" as const, item: thread }]
          : [
              // A reply opens a resolved thread, also one that somebody resolves before it is sent.
              {
                collection: TASK_COMMENT_THREADS_COLLECTION,
                op: "patch" as const,
                id: threadId,
                patch: { resolution: null },
              },
            ]),
        { collection: TASK_COMMENTS_COLLECTION, op: "upsert", item: comment },
      ],
    })
    .then((ack) => postTaskCommentResultSchema.parse(ack.result).comment);
  return { id, confirmed };
}
