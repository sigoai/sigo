import type { WorkspaceMutationHandler, WorkspaceSnapshotReader } from "@sigo/workspaces/server";

import {
  SET_TASK_COMMENT_REACTION_MUTATION,
  TASK_COMMENT_REACTIONS_COLLECTION,
} from "../contract/task-comment-reactions.ts";
import {
  DELETE_TASK_COMMENT_MUTATION,
  EDIT_TASK_COMMENT_MUTATION,
  POST_TASK_COMMENT_MUTATION,
  RESTORE_TASK_COMMENT_MUTATION,
  SET_TASK_COMMENT_THREAD_RESOLUTION_MUTATION,
  TASK_COMMENTS_COLLECTION,
  TASK_COMMENT_THREADS_COLLECTION,
} from "../contract/task-comments.ts";
import {
  SET_TASK_FOLLOWING_MUTATION,
  TASK_FOLLOWERS_COLLECTION,
} from "../contract/task-followers.ts";
import {
  MARK_TASK_UPDATES_READ_MUTATION,
  UNDO_MARK_TASK_UPDATES_READ_MUTATION,
} from "../contract/task-updates.ts";
import {
  handleDeleteTaskComment,
  handleEditTaskComment,
  handleRestoreTaskComment,
} from "./task-comment-changes.ts";
import {
  handleSetTaskCommentReaction,
  readTaskCommentReactions,
} from "./task-comment-reactions.ts";
import {
  handlePostTaskComment,
  readTaskCommentThreads,
  readTaskComments,
} from "./task-comment-store.ts";
import { handleSetTaskCommentThreadResolution } from "./task-comment-thread-resolution.ts";
import { readTaskFollowers } from "./task-followers.ts";
import { handleSetTaskFollowing } from "./task-following.ts";
import {
  handleMarkTaskUpdatesRead,
  handleUndoMarkTaskUpdatesRead,
} from "./task-updates-reading.ts";

// What the discussion of Tasks adds to the Tasks module (ADR-0112).

export const TASK_COMMENT_MUTATIONS: Readonly<Record<string, WorkspaceMutationHandler>> = {
  [POST_TASK_COMMENT_MUTATION]: handlePostTaskComment,
  [EDIT_TASK_COMMENT_MUTATION]: handleEditTaskComment,
  [DELETE_TASK_COMMENT_MUTATION]: handleDeleteTaskComment,
  [RESTORE_TASK_COMMENT_MUTATION]: handleRestoreTaskComment,
  [SET_TASK_COMMENT_THREAD_RESOLUTION_MUTATION]: handleSetTaskCommentThreadResolution,
  [SET_TASK_COMMENT_REACTION_MUTATION]: handleSetTaskCommentReaction,
  [SET_TASK_FOLLOWING_MUTATION]: handleSetTaskFollowing,
  [MARK_TASK_UPDATES_READ_MUTATION]: handleMarkTaskUpdatesRead,
  [UNDO_MARK_TASK_UPDATES_READ_MUTATION]: handleUndoMarkTaskUpdatesRead,
};

/** The Task list is ready before these arrive. */
export const readTaskCommentCollections: WorkspaceSnapshotReader = (tx) => [
  { collection: TASK_COMMENT_THREADS_COLLECTION, items: readTaskCommentThreads(tx) },
  { collection: TASK_COMMENTS_COLLECTION, items: readTaskComments(tx) },
  { collection: TASK_COMMENT_REACTIONS_COLLECTION, items: readTaskCommentReactions(tx) },
  { collection: TASK_FOLLOWERS_COLLECTION, items: readTaskFollowers(tx) },
];
