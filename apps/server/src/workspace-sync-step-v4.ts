import {
  COMMENT_FOLLOWERS_COLLECTION,
  COMMENT_REACTIONS_COLLECTION,
  COMMENT_THREADS_COLLECTION,
  COMMENT_UPDATES_COLLECTION,
  COMMENTS_COLLECTION,
  commentSubjectSchema,
  DELETE_COMMENT_MUTATION,
  EDIT_COMMENT_MUTATION,
  MARK_UPDATES_READ_MUTATION,
  POST_COMMENT_MUTATION,
  RESTORE_COMMENT_MUTATION,
  SET_COMMENT_REACTION_MUTATION,
  SET_COMMENT_THREAD_RESOLUTION_MUTATION,
  SET_FOLLOWING_MUTATION,
  UNDO_MARK_UPDATES_READ_MUTATION,
} from "@sigo/comments/contract";
import { GET_TASK_CONTEXT_QUERY } from "@sigo/tasks/contract";
import type {
  SyncCollectionStep,
  SyncContractStep,
  SyncMutationStep,
} from "@sigo/workspaces/server";
import { z } from "zod";

// v4 knew comments on Tasks only and named the Task in `taskId`. v5 names a subject, which can also be
// a Document (ADR-0123). What belongs to a Document does not reach a v4 client.

const TASK_KEY = "task:";
const withSubject = z.looseObject({ subject: commentSubjectSchema });
const withTask = z.looseObject({ taskId: z.string() });
const same = (value: unknown) => value;

/** Ids of followers and updates start with the key of the subject, where v4 had the bare Task id. */
const idToOlder = (id: string) => (id.startsWith(TASK_KEY) ? id.slice(TASK_KEY.length) : id);

/** Null for a row of a Document. A row without a subject is one that v4 stored in a receipt. */
function rowToOlder(row: unknown): unknown {
  const parsed = withSubject.safeParse(row);
  if (!parsed.success) return row;
  const { subject, ...rest } = parsed.data;
  return subject.kind === "task" ? { ...rest, taskId: subject.id } : null;
}

function followerToOlder(row: unknown): unknown {
  const older = z.looseObject({ id: z.string() }).safeParse(rowToOlder(row));
  return older.success ? { ...older.data, id: idToOlder(older.data.id) } : null;
}

/** The id of an update is the Task in v4, so the row does not name it again. */
function updateToOlder(row: unknown): unknown {
  const parsed = withSubject.safeParse(row);
  if (!parsed.success) return null;
  const { subject, ...rest } = parsed.data;
  return subject.kind === "task" ? { ...rest, id: subject.id } : null;
}

/** Converts the row that a result holds in `field`. */
const fieldToOlder = (field: string) => (result: unknown) => {
  const parsed = z.record(z.string(), z.unknown()).safeParse(result);
  return parsed.success ? { ...parsed.data, [field]: rowToOlder(parsed.data[field]) } : result;
};

/** Moves `taskId` into `subject`. A reply names its thread instead, and stays as it is. */
function taskToSubject(payload: unknown): unknown {
  const parsed = withTask.safeParse(payload);
  if (!parsed.success) return payload;
  const { taskId, ...rest } = parsed.data;
  return { ...rest, subject: { kind: "task", id: taskId } };
}

const subject = { kind: "task", id: "task" };
const thread = { id: "comment", subject, resolution: null };
const comment = {
  id: "comment",
  subject,
  threadId: "comment",
  body: "Why now?",
  authorId: "ada",
  authorName: "Ada",
  via: null,
  createdAt: 1,
  editedAt: null,
  deletedAt: null,
};
const onDocument = { subject: { kind: "document", id: "document" } };

const collections: Record<string, SyncCollectionStep> = {
  [COMMENT_THREADS_COLLECTION]: {
    olderName: "task_comment_threads",
    toOlder: rowToOlder,
    examples: [thread, { ...thread, ...onDocument }],
  },
  [COMMENTS_COLLECTION]: {
    olderName: "task_comments",
    toOlder: rowToOlder,
    examples: [comment, { ...comment, ...onDocument }],
  },
  [COMMENT_REACTIONS_COLLECTION]: {
    olderName: "task_comment_reactions",
    toOlder: rowToOlder,
    examples: [
      {
        id: "+1:ada:comment",
        subject,
        commentId: "comment",
        emoji: "+1",
        accountId: "ada",
        accountName: "Ada",
        createdAt: 1,
      },
    ],
  },
  [COMMENT_FOLLOWERS_COLLECTION]: {
    olderName: "task_followers",
    entityIdToOlder: idToOlder,
    toOlder: followerToOlder,
    examples: [{ id: "task:task:ada", subject, accountId: "ada" }],
  },
  [COMMENT_UPDATES_COLLECTION]: {
    olderName: "task_updates",
    entityIdToOlder: idToOlder,
    toOlder: updateToOlder,
    examples: [
      {
        id: "task:task",
        subject,
        mentionedAt: null,
        news: { kind: "status", actorId: "ada", actorName: "Ada", via: null },
        at: 1,
        firstCommentId: null,
        through: 1,
      },
    ],
  },
};

/** A mutation that only has another name. */
const renamed = (
  newerType: string,
  examples: SyncMutationStep["examples"],
  resultToOlder: SyncMutationStep["resultToOlder"] = same,
): SyncMutationStep => ({ newerType, toNewer: same, resultToOlder, examples });

const mutations: Record<string, SyncMutationStep> = {
  "tasks.postComment": {
    newerType: POST_COMMENT_MUTATION,
    toNewer: taskToSubject,
    resultToOlder: fieldToOlder("comment"),
    examples: [
      { payload: { id: "comment", taskId: "task", body: "Why now?" }, result: { comment } },
      { payload: { id: "reply", threadId: "comment", body: "Because." }, result: { comment } },
    ],
  },
  "tasks.editComment": renamed(
    EDIT_COMMENT_MUTATION,
    [{ payload: { id: "comment", body: "Why?" }, result: { comment } }],
    fieldToOlder("comment"),
  ),
  "tasks.restoreComment": renamed(
    RESTORE_COMMENT_MUTATION,
    [{ payload: { id: "comment" }, result: { comment } }],
    fieldToOlder("comment"),
  ),
  "tasks.deleteComment": renamed(DELETE_COMMENT_MUTATION, [
    { payload: { id: "comment" }, result: { id: "comment" } },
  ]),
  "tasks.setCommentReaction": renamed(SET_COMMENT_REACTION_MUTATION, [
    { payload: { commentId: "comment", emoji: "+1", reacted: true }, result: null },
  ]),
  "tasks.setCommentThreadResolution": renamed(
    SET_COMMENT_THREAD_RESOLUTION_MUTATION,
    [{ payload: { threadId: "comment", resolution: null }, result: { thread } }],
    fieldToOlder("thread"),
  ),
  "tasks.setFollowing": {
    newerType: SET_FOLLOWING_MUTATION,
    toNewer: taskToSubject,
    resultToOlder: same,
    examples: [{ payload: { taskId: "task", following: true }, result: { following: true } }],
  },
  "tasks.markUpdatesRead": {
    newerType: MARK_UPDATES_READ_MUTATION,
    toNewer: (payload) => {
      const parsed = z.looseObject({ taskIds: z.array(z.string()) }).safeParse(payload);
      if (!parsed.success) return payload;
      const { taskIds, ...rest } = parsed.data;
      return { ...rest, subjects: taskIds.map((id) => ({ kind: "task", id })) };
    },
    resultToOlder: same,
    examples: [{ payload: { taskIds: ["task"], through: 1 }, result: null }],
  },
  "tasks.undoMarkUpdatesRead": renamed(UNDO_MARK_UPDATES_READ_MUTATION, [
    { payload: { operationId: "read" }, result: null },
  ]),
};

const taskContext = z.looseObject({
  commentThreads: z.array(z.looseObject({ comments: z.array(z.unknown()) })),
});

export const COMMENT_SUBJECTS_STEP: SyncContractStep = {
  from: 4,
  collections,
  mutations,
  queries: {
    // `sigo task view` of v4 needs `taskId` in every thread and comment.
    [GET_TASK_CONTEXT_QUERY]: {
      resultToOlder: (result) => {
        const parsed = taskContext.safeParse(result);
        if (!parsed.success) return result;
        const commentThreads = parsed.data.commentThreads.map((view) =>
          rowToOlder({ ...view, comments: view.comments.map(rowToOlder) }),
        );
        return { ...parsed.data, commentThreads };
      },
    },
  },
};
