import { COMMENT_FOLLOWERS_COLLECTION, SET_FOLLOWING_MUTATION } from "./contract/followers.ts";
import { MARK_UPDATES_READ_MUTATION, UNDO_MARK_UPDATES_READ_MUTATION } from "./contract/updates.ts";
import { readFollowers } from "./server/followers.ts";
import { handleSetFollowing } from "./server/following.ts";
import { handleMarkUpdatesRead, handleUndoMarkUpdatesRead } from "./server/updates-reading.ts";
export {
  sendDueAlerts,
  stopWorkspaceAlerts,
  waitingAlertMigrations,
  type SendAlert,
  type WaitingAlert,
} from "./server/waiting-alerts.ts";
export { markMentionSummary } from "./server/mention-outbox.ts";
export { followSubject, forgetFollower } from "./server/followers.ts";
export {
  announceSubjectTitle,
  setUpdatesHidden,
  recordTaskChangeNews,
  setReviewWaiting,
  readUpdates,
  readSubjectUnread,
  forgetUpdates,
} from "./server/updates.ts";
export {
  markAllMentionSummaries,
  publishMentionSummaries,
  type PublishMentionSummaries,
  type DescribeSubject,
  type MentionSummary,
} from "./server/mention-summary.ts";
import type { WorkspaceMutationHandler, WorkspaceSnapshotReader } from "@sigo/workspaces/server";

import {
  SET_COMMENT_REACTION_MUTATION,
  COMMENT_REACTIONS_COLLECTION,
} from "./contract/comment-reactions.ts";
import {
  DELETE_COMMENT_MUTATION,
  EDIT_COMMENT_MUTATION,
  POST_COMMENT_MUTATION,
  RESTORE_COMMENT_MUTATION,
  SET_COMMENT_THREAD_RESOLUTION_MUTATION,
  COMMENTS_COLLECTION,
  COMMENT_THREADS_COLLECTION,
} from "./contract/comments.ts";
import {
  handleDeleteComment,
  handleEditComment,
  handleRestoreComment,
} from "./server/comment-changes.ts";
import { handleSetCommentReaction, readCommentReactions } from "./server/comment-reactions.ts";
import { handlePostComment, readCommentThreads, readComments } from "./server/comment-store.ts";
import { handleSetCommentThreadResolution } from "./server/comment-thread-resolution.ts";
import type { CommentSubjects, CommentContext } from "./server/subject.ts";
export { recordCommentMentions } from "./server/comment-mentions.ts";
export type { CommentSubjects, DocumentComments } from "./server/subject.ts";
export { getDocumentThread } from "./server/document-thread.ts";
export { purgeDiscussion, readDiscussion } from "./server/comment-store.ts";
export { forgetDeletedComments } from "./server/comment-changes.ts";
export { COMMENT_MIGRATIONS } from "./server/migrations.ts";

export function commentHandlers(
  subjects: CommentSubjects,
  via: (ctx: Parameters<WorkspaceMutationHandler>[0]) => string | null,
): Readonly<Record<string, WorkspaceMutationHandler>> {
  const handlers: Record<string, (ctx: CommentContext, payload: unknown) => unknown> = {
    [SET_FOLLOWING_MUTATION]: handleSetFollowing,
    [MARK_UPDATES_READ_MUTATION]: handleMarkUpdatesRead,
    [UNDO_MARK_UPDATES_READ_MUTATION]: handleUndoMarkUpdatesRead,
    [POST_COMMENT_MUTATION]: handlePostComment,
    [EDIT_COMMENT_MUTATION]: handleEditComment,
    [DELETE_COMMENT_MUTATION]: handleDeleteComment,
    [RESTORE_COMMENT_MUTATION]: handleRestoreComment,
    [SET_COMMENT_THREAD_RESOLUTION_MUTATION]: handleSetCommentThreadResolution,
    [SET_COMMENT_REACTION_MUTATION]: handleSetCommentReaction,
  };
  return Object.fromEntries(
    Object.entries(handlers).map(([name, handle]) => [
      name,
      (ctx, payload) => handle({ ...ctx, subjects, via: via(ctx) }, payload),
    ]),
  );
}
export const readCommentCollections: WorkspaceSnapshotReader = (tx) => [
  { collection: COMMENT_THREADS_COLLECTION, items: readCommentThreads(tx) },
  { collection: COMMENTS_COLLECTION, items: readComments(tx) },
  { collection: COMMENT_REACTIONS_COLLECTION, items: readCommentReactions(tx) },
  { collection: COMMENT_FOLLOWERS_COLLECTION, items: readFollowers(tx) },
];
