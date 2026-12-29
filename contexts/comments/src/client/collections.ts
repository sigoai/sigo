import {
  definePartitionedWorkspaceCollection,
  defineWorkspaceCollection,
  type WorkspaceSyncCollectionDescriptor,
  type WorkspaceSyncPartitionedCollectionDescriptor,
} from "@sigo/workspaces/client";

import {
  COMMENT_REACTIONS_COLLECTION,
  commentReactionSchema,
  type CommentReaction,
} from "../contract/comment-reactions.ts";
import {
  COMMENTS_COLLECTION,
  COMMENT_THREADS_COLLECTION,
  isComment,
  commentSchema,
  commentThreadSchema,
  type CommentRow,
  type CommentThread,
} from "../contract/comments.ts";
import {
  COMMENT_FOLLOWERS_COLLECTION,
  followerSchema,
  type Follower,
} from "../contract/followers.ts";
import {
  COMMENT_UPDATES_COLLECTION,
  isSubjectUpdate,
  subjectUpdateSchema,
  type SubjectUpdate,
} from "../contract/updates.ts";
export const commentThreadsCollectionDescriptor: WorkspaceSyncPartitionedCollectionDescriptor<CommentThread> =
  definePartitionedWorkspaceCollection({
    name: COMMENT_THREADS_COLLECTION,
    schema: commentThreadSchema,
    getKey: (thread) => thread.id,
    partitionOf: (thread) => thread.subject.id,
  });

export const commentsCollectionDescriptor: WorkspaceSyncPartitionedCollectionDescriptor<CommentRow> =
  definePartitionedWorkspaceCollection({
    name: COMMENTS_COLLECTION,
    schema: commentSchema,
    getKey: (comment) => comment.id,
    fastParse: (raw) => (isComment(raw) ? raw : undefined),
    partitionOf: (comment) => comment.subject.id,
  });

export const commentReactionsCollectionDescriptor: WorkspaceSyncPartitionedCollectionDescriptor<CommentReaction> =
  definePartitionedWorkspaceCollection({
    name: COMMENT_REACTIONS_COLLECTION,
    schema: commentReactionSchema,
    getKey: (reaction) => reaction.id,
    partitionOf: (reaction) => reaction.subject.id,
  });

/** Every list shows which subjects have something new, so this belongs to the first view. */
export const subjectUpdatesCollectionDescriptor: WorkspaceSyncCollectionDescriptor<SubjectUpdate> =
  defineWorkspaceCollection({
    name: COMMENT_UPDATES_COLLECTION,
    schema: subjectUpdateSchema,
    getKey: (update) => update.id,
    fastParse: (raw) => (isSubjectUpdate(raw) ? raw : undefined),
  });

// What was said about a subject is a partition of its own (ADR-0112): a session holds it only while the
// subject is open. A collection that is added to a discussion belongs to the same partition.

export const followersCollectionDescriptor: WorkspaceSyncPartitionedCollectionDescriptor<Follower> =
  definePartitionedWorkspaceCollection({
    name: COMMENT_FOLLOWERS_COLLECTION,
    schema: followerSchema,
    getKey: (follower) => follower.id,
    partitionOf: (follower) => follower.subject.id,
  });
