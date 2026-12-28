import { z } from "zod";

import { taskAccountIdSchema, taskIdSchema } from "./tasks.ts";

// Task comments (ADR-0112). A thread belongs to a Task and holds its resolution; a comment belongs to
// a thread. There is one level, so a reply to a reply cannot be written down.

export const TASK_COMMENT_THREADS_COLLECTION = "task_comment_threads";
export const TASK_COMMENTS_COLLECTION = "task_comments";
export const POST_TASK_COMMENT_MUTATION = "tasks.postComment";
export const EDIT_TASK_COMMENT_MUTATION = "tasks.editComment";
export const DELETE_TASK_COMMENT_MUTATION = "tasks.deleteComment";
export const RESTORE_TASK_COMMENT_MUTATION = "tasks.restoreComment";
export const SET_TASK_COMMENT_THREAD_RESOLUTION_MUTATION = "tasks.setCommentThreadResolution";

/** The longest comment the Service keeps, in UTF-16 code units of its Markdown. */
export const MAX_TASK_COMMENT_LENGTH = 65_536;

export const taskCommentIdSchema: z.ZodString = taskIdSchema;
export const taskCommentBodySchema: z.ZodString = z
  .string()
  .trim()
  .min(1)
  .max(MAX_TASK_COMMENT_LENGTH);

const startThreadInputSchema: z.ZodObject<
  { id: z.ZodString; taskId: z.ZodString; body: z.ZodString },
  z.core.$strict
> = z.strictObject({
  id: taskCommentIdSchema,
  taskId: taskIdSchema,
  body: taskCommentBodySchema,
});

const replyInputSchema: z.ZodObject<
  { id: z.ZodString; threadId: z.ZodString; body: z.ZodString },
  z.core.$strict
> = z.strictObject({
  id: taskCommentIdSchema,
  threadId: taskCommentIdSchema,
  body: taskCommentBodySchema,
});

/** Starts a thread on a Task, or replies to a thread. `id` is the new comment. */
export const postTaskCommentInputSchema: z.ZodUnion<
  readonly [typeof startThreadInputSchema, typeof replyInputSchema]
> = z.union([startThreadInputSchema, replyInputSchema]);
export type PostTaskCommentInput = z.infer<typeof postTaskCommentInputSchema>;

const taskCommentThreadResolutionSchema: z.ZodObject<{
  resolvedBy: z.ZodString;
  resolvedByName: z.ZodNullable<z.ZodString>;
  resolvedAt: z.ZodNumber;
  conclusionId: z.ZodNullable<z.ZodString>;
}> = z.object({
  resolvedBy: taskAccountIdSchema,
  resolvedByName: z.string().nullable(),
  resolvedAt: z.number().int().nonnegative(),
  /** The comment of this thread that settled it. */
  conclusionId: taskCommentIdSchema.nullable(),
});

/** `id` is the id of the comment that opens the thread, so a thread always has its first comment. */
export const taskCommentThreadSchema: z.ZodObject<{
  id: z.ZodString;
  taskId: z.ZodString;
  resolution: z.ZodNullable<typeof taskCommentThreadResolutionSchema>;
}> = z.object({
  id: taskCommentIdSchema,
  taskId: taskIdSchema,
  /** Null while the thread is open. */
  resolution: taskCommentThreadResolutionSchema.nullable(),
});
export type TaskCommentThread = z.infer<typeof taskCommentThreadSchema>;

/** Resolves a thread, with one of its replies as the conclusion or without one, or opens it again. */
export const setTaskCommentThreadResolutionInputSchema: z.ZodObject<
  {
    threadId: z.ZodString;
    resolution: z.ZodNullable<
      z.ZodObject<{ conclusionId: z.ZodNullable<z.ZodString> }, z.core.$strict>
    >;
  },
  z.core.$strict
> = z.strictObject({
  threadId: taskCommentIdSchema,
  /** Null opens the thread. */
  resolution: z.strictObject({ conclusionId: taskCommentIdSchema.nullable() }).nullable(),
});
export type SetTaskCommentThreadResolutionInput = z.infer<
  typeof setTaskCommentThreadResolutionInputSchema
>;

export const setTaskCommentThreadResolutionResultSchema: z.ZodObject<{
  thread: typeof taskCommentThreadSchema;
}> = z.object({ thread: taskCommentThreadSchema });
export type SetTaskCommentThreadResolutionResult = z.infer<
  typeof setTaskCommentThreadResolutionResultSchema
>;

export const taskCommentSchema: z.ZodObject<{
  id: z.ZodString;
  taskId: z.ZodString;
  threadId: z.ZodString;
  body: z.ZodNullable<z.ZodString>;
  authorId: z.ZodString;
  authorName: z.ZodNullable<z.ZodString>;
  via: z.ZodNullable<z.ZodString>;
  createdAt: z.ZodNumber;
  editedAt: z.ZodNullable<z.ZodNumber>;
  deletedAt: z.ZodNullable<z.ZodNumber>;
}> = z
  .object({
    id: taskCommentIdSchema,
    /** The Task of its thread. A device stores the comment of a Task that is not open by it. */
    taskId: taskIdSchema,
    threadId: taskCommentIdSchema,
    /** Markdown. Null exactly when the comment is deleted: its text leaves every replica. */
    body: z.string().nullable(),
    authorId: taskAccountIdSchema,
    /** The author's name when they wrote it, so a `Former member` stays readable. Null if unknown. */
    authorName: z.string().nullable(),
    /** The coding agent that wrote it for the author. Shown only: it never grants a right. */
    via: z.string().nullable(),
    createdAt: z.number().int().nonnegative(),
    editedAt: z.number().int().nonnegative().nullable(),
    deletedAt: z.number().int().nonnegative().nullable(),
  })
  .refine(({ body, deletedAt }) => (body === null) === (deletedAt !== null));
export type TaskComment = z.infer<typeof taskCommentSchema>;

function isNullableText(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isTime(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

/** `taskCommentSchema` as a plain check, for the tens of thousands of rows of a snapshot. */
export function isTaskComment(raw: unknown): raw is TaskComment {
  if (typeof raw !== "object" || raw === null) return false;
  const row = raw as Partial<Record<keyof TaskComment, unknown>>;
  return (
    [row.id, row.taskId, row.threadId].every(
      (id) => typeof id === "string" && id.length > 0 && id.length <= 64,
    ) &&
    typeof row.authorId === "string" &&
    row.authorId.length > 0 &&
    row.authorId.length <= 128 &&
    isNullableText(row.body) &&
    isNullableText(row.authorName) &&
    isNullableText(row.via) &&
    isTime(row.createdAt) &&
    (row.editedAt === null || isTime(row.editedAt)) &&
    (row.body === null ? isTime(row.deletedAt) : row.deletedAt === null)
  );
}

export const postTaskCommentResultSchema: z.ZodObject<{ comment: typeof taskCommentSchema }> =
  z.object({ comment: taskCommentSchema });
export type PostTaskCommentResult = z.infer<typeof postTaskCommentResultSchema>;

/** Replaces the text of one's own comment. The last save wins. */
export const editTaskCommentInputSchema: z.ZodObject<
  { id: z.ZodString; body: z.ZodString },
  z.core.$strict
> = z.strictObject({ id: taskCommentIdSchema, body: taskCommentBodySchema });
export type EditTaskCommentInput = z.infer<typeof editTaskCommentInputSchema>;

/** Why an edit was refused: the comment is gone. Names the Task, which the device may not find any more. */
export const deletedTaskCommentConflictDataSchema: z.ZodObject<{
  reason: z.ZodLiteral<"comment_deleted">;
  taskId: z.ZodString;
}> = z.object({ reason: z.literal("comment_deleted"), taskId: taskIdSchema });
export type DeletedTaskCommentConflictData = z.infer<typeof deletedTaskCommentConflictDataSchema>;

/** Names the comment to delete, or to restore. */
export const taskCommentIdInputSchema: z.ZodObject<{ id: z.ZodString }, z.core.$strict> =
  z.strictObject({ id: taskCommentIdSchema });
export type TaskCommentIdInput = z.infer<typeof taskCommentIdInputSchema>;

/** The comment as it is now: edited, restored, or deleted since if an old request is answered again. */
export const changeTaskCommentResultSchema: typeof postTaskCommentResultSchema =
  postTaskCommentResultSchema;

export const deleteTaskCommentResultSchema: z.ZodObject<{ id: z.ZodString }> = z.object({
  id: taskCommentIdSchema,
});
export type DeleteTaskCommentResult = z.infer<typeof deleteTaskCommentResultSchema>;

/** A thread with its comments, oldest first. */
export const taskCommentThreadViewSchema: z.ZodObject<{
  id: z.ZodString;
  taskId: z.ZodString;
  resolution: z.ZodNullable<typeof taskCommentThreadResolutionSchema>;
  comments: z.ZodArray<typeof taskCommentSchema>;
}> = taskCommentThreadSchema.extend({ comments: z.array(taskCommentSchema) });
export type TaskCommentThreadView = z.infer<typeof taskCommentThreadViewSchema>;

/** Orders the comments of one thread: the one that opens it, then its replies by time. */
export function compareThreadComments(a: TaskComment, b: TaskComment): number {
  const opening = Number(b.id === b.threadId) - Number(a.id === a.threadId);
  if (opening !== 0) return opening;
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  return a.id < b.id ? -1 : Number(a.id > b.id);
}

/**
 * Joins threads with their comments. Threads stand at the time of their first comment, and one whose
 * first comment has not arrived yet is left out.
 */
export function groupTaskCommentThreads(
  threads: readonly TaskCommentThread[],
  comments: readonly TaskComment[],
): TaskCommentThreadView[] {
  const byThread = new Map<string, TaskComment[]>();
  for (const comment of comments) {
    const list = byThread.get(comment.threadId);
    if (list) list.push(comment);
    else byThread.set(comment.threadId, [comment]);
  }
  const views: TaskCommentThreadView[] = [];
  for (const thread of threads) {
    const list = byThread.get(thread.id)?.sort(compareThreadComments);
    if (list?.[0]?.id === thread.id) views.push({ ...thread, comments: list });
  }
  return views.sort((a, b) => {
    const [first, second] = [a.comments[0]!, b.comments[0]!];
    if (first.createdAt !== second.createdAt) return first.createdAt - second.createdAt;
    return a.id < b.id ? -1 : Number(a.id > b.id);
  });
}
