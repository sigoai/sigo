import type { WorkspaceOptimisticOp, WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import { COMMENT_REACTIONS_COLLECTION } from "../contract/comment-reactions.ts";
import {
  deletedCommentConflictDataSchema,
  type DeletedCommentConflictData,
  DELETE_COMMENT_MUTATION,
  EDIT_COMMENT_MUTATION,
  RESTORE_COMMENT_MUTATION,
  COMMENTS_COLLECTION,
  COMMENT_THREADS_COLLECTION,
  type EditCommentInput,
  type CommentRow,
  type CommentIdInput,
  type CommentThread,
  type CommentThreadView,
} from "../contract/comments.ts";
import { commentThreadsCollectionDescriptor, commentsCollectionDescriptor } from "./collections.ts";
import type { DiscussionThread } from "./discussion.ts";

export interface CommentChange {
  readonly mutationId: string;
  readonly confirmed: Promise<unknown>;
}

/** How an edit is named and queued, so that it can be made again after a restart. */
export interface CommentEditOptions {
  readonly mutationId?: string | undefined;
  /** Another start of the app may have queued it already. */
  readonly resume?: boolean | undefined;
  readonly onQueued?: (() => void) | undefined;
}

function change(
  session: WorkspaceSyncSession,
  type: string,
  payload: EditCommentInput | CommentIdInput,
  optimistic: readonly WorkspaceOptimisticOp[],
  { mutationId = uuidv7(), ...queueing }: CommentEditOptions = {},
): CommentChange {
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

/** `body` is Markdown, trimmed and within `MAX_COMMENT_LENGTH`. */
export function editCommentOptimistically(
  session: WorkspaceSyncSession,
  { id, body }: EditCommentInput,
  options?: CommentEditOptions,
): CommentChange {
  const patch = { body, editedAt: Date.now() };
  return change(
    session,
    EDIT_COMMENT_MUTATION,
    { id, body },
    [{ collection: COMMENTS_COLLECTION, op: "patch", id, patch }],
    options,
  );
}

/** Takes a comment away at once, and its thread with it when nothing else is said there. */
export function deleteCommentOptimistically(
  session: WorkspaceSyncSession,
  thread: CommentThreadView,
  id: string,
): CommentChange {
  const othersSpeak = thread.comments.some((said) => said.id !== id && said.body !== null);
  const gone: WorkspaceOptimisticOp[] = othersSpeak
    ? [
        id === thread.id
          ? {
              collection: COMMENTS_COLLECTION,
              op: "patch",
              id,
              patch: { body: null, deletedAt: Date.now() },
            }
          : drop(COMMENTS_COLLECTION, id),
        ...(thread.resolution?.conclusionId === id
          ? [
              {
                collection: COMMENT_THREADS_COLLECTION,
                op: "patch" as const,
                id: thread.id,
                patch: { resolution: { ...thread.resolution, conclusionId: null } },
              },
            ]
          : []),
      ]
    : [
        ...thread.comments.map((said) => drop(COMMENTS_COLLECTION, said.id)),
        drop(COMMENT_THREADS_COLLECTION, thread.id),
      ];
  return change(session, DELETE_COMMENT_MUTATION, { id }, gone);
}

/**
 * Brings a comment and its reactions back to where they stood in `before`, the thread as it was when it was
 * deleted. Its subject has to be open.
 */
export function restoreCommentOptimistically(
  session: WorkspaceSyncSession,
  before: DiscussionThread,
  comment: CommentRow,
): CommentChange {
  const { id, subject } = before;
  // Its deletion took the conclusion from the thread.
  const resolution =
    before.resolution?.conclusionId === comment.id
      ? { ...before.resolution, conclusionId: null }
      : before.resolution;
  const thread: CommentThread = { id, subject, resolution };
  const discussion = session.getPartition(subject.id);
  const first = before.comments[0];
  const back: CommentRow[] = [];
  // Its first comment may have been deleted since, but its place comes back with any comment.
  if (
    first &&
    first.id !== comment.id &&
    !discussion.getCollection(commentsCollectionDescriptor).get(first.id)
  )
    back.push({ ...first, body: null, deletedAt: first.deletedAt ?? Date.now() });
  back.push(comment);
  return change(session, RESTORE_COMMENT_MUTATION, { id: comment.id }, [
    ...(discussion.getCollection(commentThreadsCollectionDescriptor).get(id)
      ? []
      : [{ collection: COMMENT_THREADS_COLLECTION, op: "upsert" as const, item: thread }]),
    ...back.map((item) => ({
      collection: COMMENTS_COLLECTION,
      op: "upsert" as const,
      item,
    })),
    ...before.reactions
      .filter(({ commentId }) => commentId === comment.id)
      .map((item) => ({
        collection: COMMENT_REACTIONS_COLLECTION,
        op: "upsert" as const,
        item,
      })),
  ]);
}

/** The same for an edit that came too late for its comment. */
export function parseDeletedCommentConflict(error: unknown): DeletedCommentConflictData | null {
  if (!error || typeof error !== "object" || !("data" in error)) return null;
  return deletedCommentConflictDataSchema.safeParse(error.data).data ?? null;
}
