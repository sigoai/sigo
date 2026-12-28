import type { WorkspaceOptimisticOp, WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import { TASK_COMMENT_REACTIONS_COLLECTION } from "../contract/task-comment-reactions.ts";
import {
  DELETE_TASK_COMMENT_MUTATION,
  EDIT_TASK_COMMENT_MUTATION,
  RESTORE_TASK_COMMENT_MUTATION,
  TASK_COMMENTS_COLLECTION,
  TASK_COMMENT_THREADS_COLLECTION,
  type EditTaskCommentInput,
  type TaskComment,
  type TaskCommentIdInput,
  type TaskCommentThread,
  type TaskCommentThreadView,
} from "../contract/task-comments.ts";
import {
  taskCommentThreadsCollectionDescriptor,
  taskCommentsCollectionDescriptor,
} from "./task-collections.ts";
import type { TaskDiscussionThread } from "./task-discussion.ts";

export interface TaskCommentChange {
  readonly mutationId: string;
  readonly confirmed: Promise<unknown>;
}

/** How an edit is named and queued, so that it can be made again after a restart. */
export interface TaskCommentEditOptions {
  readonly mutationId?: string | undefined;
  /** Another start of the app may have queued it already. */
  readonly resume?: boolean | undefined;
  readonly onQueued?: (() => void) | undefined;
}

function change(
  session: WorkspaceSyncSession,
  type: string,
  payload: EditTaskCommentInput | TaskCommentIdInput,
  optimistic: readonly WorkspaceOptimisticOp[],
  { mutationId = uuidv7(), ...queueing }: TaskCommentEditOptions = {},
): TaskCommentChange {
  return {
    mutationId,
    confirmed: session.mutate({ mutationId, type, payload, optimistic, ...queueing }),
  };
}

const drop = (collection: string, id: string): WorkspaceOptimisticOp => ({
  collection,
  op: "delete",
  id,
});

/** `body` is Markdown, trimmed and within `MAX_TASK_COMMENT_LENGTH`. */
export function editTaskCommentOptimistically(
  session: WorkspaceSyncSession,
  { id, body }: EditTaskCommentInput,
  options?: TaskCommentEditOptions,
): TaskCommentChange {
  const patch = { body, editedAt: Date.now() };
  return change(
    session,
    EDIT_TASK_COMMENT_MUTATION,
    { id, body },
    [{ collection: TASK_COMMENTS_COLLECTION, op: "patch", id, patch }],
    options,
  );
}

/** Takes a comment away at once, and its thread with it when nothing else is said there. */
export function deleteTaskCommentOptimistically(
  session: WorkspaceSyncSession,
  thread: TaskCommentThreadView,
  id: string,
): TaskCommentChange {
  const othersSpeak = thread.comments.some((said) => said.id !== id && said.body !== null);
  const gone: WorkspaceOptimisticOp[] = othersSpeak
    ? [
        id === thread.id
          ? {
              collection: TASK_COMMENTS_COLLECTION,
              op: "patch",
              id,
              patch: { body: null, deletedAt: Date.now() },
            }
          : drop(TASK_COMMENTS_COLLECTION, id),
        ...(thread.resolution?.conclusionId === id
          ? [
              {
                collection: TASK_COMMENT_THREADS_COLLECTION,
                op: "patch" as const,
                id: thread.id,
                patch: { resolution: { ...thread.resolution, conclusionId: null } },
              },
            ]
          : []),
      ]
    : [
        ...thread.comments.map((said) => drop(TASK_COMMENTS_COLLECTION, said.id)),
        drop(TASK_COMMENT_THREADS_COLLECTION, thread.id),
      ];
  return change(session, DELETE_TASK_COMMENT_MUTATION, { id }, gone);
}

/**
 * Brings a comment and its reactions back to where they stood in `before`, the thread as it was when it was
 * deleted. Its Task has to be open.
 */
export function restoreTaskCommentOptimistically(
  session: WorkspaceSyncSession,
  before: TaskDiscussionThread,
  comment: TaskComment,
): TaskCommentChange {
  const { id, taskId } = before;
  // Its deletion took the conclusion from the thread.
  const resolution =
    before.resolution?.conclusionId === comment.id
      ? { ...before.resolution, conclusionId: null }
      : before.resolution;
  const thread: TaskCommentThread = { id, taskId, resolution };
  const discussion = session.getPartition(taskId);
  const first = before.comments[0];
  const back: TaskComment[] = [];
  // Its first comment may have been deleted since, but its place comes back with any comment.
  if (
    first &&
    first.id !== comment.id &&
    !discussion.getCollection(taskCommentsCollectionDescriptor).get(first.id)
  )
    back.push({ ...first, body: null, deletedAt: first.deletedAt ?? Date.now() });
  back.push(comment);
  return change(session, RESTORE_TASK_COMMENT_MUTATION, { id: comment.id }, [
    ...(discussion.getCollection(taskCommentThreadsCollectionDescriptor).get(id)
      ? []
      : [{ collection: TASK_COMMENT_THREADS_COLLECTION, op: "upsert" as const, item: thread }]),
    ...back.map((item) => ({
      collection: TASK_COMMENTS_COLLECTION,
      op: "upsert" as const,
      item,
    })),
    ...before.reactions
      .filter(({ commentId }) => commentId === comment.id)
      .map((item) => ({
        collection: TASK_COMMENT_REACTIONS_COLLECTION,
        op: "upsert" as const,
        item,
      })),
  ]);
}
