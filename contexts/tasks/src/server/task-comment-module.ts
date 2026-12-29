import { commentHandlers, readCommentCollections } from "@sigo/comments/server";
import type { WorkspaceMutationHandler, WorkspaceSnapshotReader } from "@sigo/workspaces/server";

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

export const TASK_COMMENT_MUTATIONS: Readonly<Record<string, WorkspaceMutationHandler>> = {
  ...commentHandlers(
    taskCommentSubjects,
    (ctx: TaskEventContext) => ctx.taskWriteAttribution?.via ?? null,
  ),
  [SET_TASK_FOLLOWING_MUTATION]: handleSetTaskFollowing,
  [MARK_TASK_UPDATES_READ_MUTATION]: handleMarkTaskUpdatesRead,
  [UNDO_MARK_TASK_UPDATES_READ_MUTATION]: handleUndoMarkTaskUpdatesRead,
};

/** The Task list is ready before these arrive. */
export const readTaskCommentCollections: WorkspaceSnapshotReader = (...args) => [
  ...readCommentCollections(...args),
  { collection: TASK_FOLLOWERS_COLLECTION, items: readTaskFollowers(args[0]) },
];
