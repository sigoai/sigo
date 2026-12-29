import {
  definePartitionedWorkspaceCollection,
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
