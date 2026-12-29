import {
  type DocumentComments,
  commentHandlers,
  readCommentCollections,
} from "@sigo/comments/server";
import {
  WorkspaceStoreError,
  type WorkspaceMutationHandler,
  type WorkspaceSnapshotReader,
} from "@sigo/workspaces/server";

import {
  SET_TASK_FOLLOWING_MUTATION,
  TASK_FOLLOWERS_COLLECTION,
} from "../contract/task-followers.ts";
import {
  MARK_TASK_UPDATES_READ_MUTATION,
  UNDO_MARK_TASK_UPDATES_READ_MUTATION,
} from "../contract/task-updates.ts";
import { taskCommentSubjects } from "./task-comment-subject.ts";
import { readTaskFollowers } from "./task-followers.ts";
import { handleSetTaskFollowing } from "./task-following.ts";
import {
  handleMarkTaskUpdatesRead,
  handleUndoMarkTaskUpdatesRead,
} from "./task-updates-reading.ts";
import type { TaskEventContext } from "./task-write-attribution.ts";

// What the discussion of Tasks adds to the Tasks module (ADR-0112).

export function commentMutationsForSubjects(
  documents?: DocumentComments,
): Readonly<Record<string, WorkspaceMutationHandler>> {
  return {
    ...commentHandlers(
      {
        ...taskCommentSubjects,
        requireLive(ctx, subject) {
          if (subject.kind === "task") return taskCommentSubjects.requireLive(ctx, subject);
          if (!documents) throw new WorkspaceStoreError("NOT_FOUND", "Document not found.");
          return documents.requireLive(ctx, subject.id);
        },
        started(ctx, subject, id, anchor) {
          if (subject.kind === "task") return taskCommentSubjects.started(ctx, subject, id);
          if (!documents || !anchor)
            throw new WorkspaceStoreError(
              "INVALID_MUTATION",
              "Select text or a block in this Document.",
            );
          documents.started(ctx, subject.id, id, anchor);
        },
        follow(ctx, subject, id) {
          if (subject.kind === "task") taskCommentSubjects.follow(ctx, subject, id);
        },
        watchUpdates(ctx, subject) {
          return subject.kind === "task"
            ? taskCommentSubjects.watchUpdates(ctx, subject)
            : () => {};
        },
        posted(ctx, comment, named) {
          if (comment.subject.kind === "task") taskCommentSubjects.posted(ctx, comment, named);
        },
        edited(ctx, comment, named) {
          if (comment.subject.kind === "task") taskCommentSubjects.edited(ctx, comment, named);
        },
      },
      (ctx: TaskEventContext) => ctx.taskWriteAttribution?.via ?? null,
    ),
    [SET_TASK_FOLLOWING_MUTATION]: handleSetTaskFollowing,
    [MARK_TASK_UPDATES_READ_MUTATION]: handleMarkTaskUpdatesRead,
    [UNDO_MARK_TASK_UPDATES_READ_MUTATION]: handleUndoMarkTaskUpdatesRead,
  };
}

/** The Task list is ready before these arrive. */
export const readTaskCommentCollections: WorkspaceSnapshotReader = (...args) => [
  ...readCommentCollections(...args),
  { collection: TASK_FOLLOWERS_COLLECTION, items: readTaskFollowers(args[0]) },
];
