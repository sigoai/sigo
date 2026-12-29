import { z } from "zod";

const taskIdSchema = z.string().min(1).max(64);
const accountIdSchema = z.string().min(1).max(128);
const taskSubject: z.ZodObject<{ kind: z.ZodLiteral<"task">; id: z.ZodString }> = z.object({
  kind: z.literal("task"),
  id: taskIdSchema,
});
const documentSubject: z.ZodObject<{ kind: z.ZodLiteral<"document">; id: z.ZodString }> = z.object({
  kind: z.literal("document"),
  id: taskIdSchema,
});
export const commentSubjectSchema: z.ZodDiscriminatedUnion<
  [typeof taskSubject, typeof documentSubject],
  "kind"
> = z.discriminatedUnion("kind", [taskSubject, documentSubject]);
export type CommentSubject = z.infer<typeof commentSubjectSchema>;

// Replies and synced rows can gain fields. Writes still reject unknown keys.
const taskSubjectInput = taskSubject.strict();
const documentSubjectInput = documentSubject.strict();
export const commentSubjectInputSchema: typeof commentSubjectSchema = z.discriminatedUnion("kind", [
  taskSubjectInput,
  documentSubjectInput,
]);

// Comments (ADR-0123). A thread belongs to a subject and holds its resolution; a comment belongs to
// a thread. There is one level, so a reply to a reply cannot be written down.

export const COMMENT_THREADS_COLLECTION = "comment_threads";
export const COMMENTS_COLLECTION = "comments";
export const POST_COMMENT_MUTATION = "comments.post";
export const EDIT_COMMENT_MUTATION = "comments.edit";
export const DELETE_COMMENT_MUTATION = "comments.delete";
export const RESTORE_COMMENT_MUTATION = "comments.restore";
export const SET_COMMENT_THREAD_RESOLUTION_MUTATION = "comments.setThreadResolution";

/** The longest comment the Service keeps, in UTF-16 code units of its Markdown. */
export const MAX_COMMENT_LENGTH = 65_536;

export const commentIdSchema: z.ZodString = taskIdSchema;
export const commentBodySchema: z.ZodString = z.string().trim().min(1).max(MAX_COMMENT_LENGTH);

const startThreadInputSchema: z.ZodObject<
  { id: z.ZodString; subject: typeof taskSubject; body: z.ZodString },
  z.core.$strict
> = z.strictObject({
  id: commentIdSchema,
  subject: taskSubjectInput,
  body: commentBodySchema,
});

const relativePosition = z.base64().min(4).max(512);
export const DOCUMENT_COMMENT_ANCHORS_COLLECTION = "document_comment_anchors";
export const documentCommentAnchorSchema: z.ZodObject<
  {
    start: z.ZodBase64;
    end: z.ZodBase64;
    generation: z.ZodNumber;
    blockId: z.ZodString;
    quote: z.ZodString;
    state: z.ZodEnum<{ anchored: "anchored"; text_removed: "text_removed"; detached: "detached" }>;
  },
  z.core.$strict
> = z.strictObject({
  start: relativePosition,
  end: relativePosition,
  generation: z.number().int().positive(),
  blockId: z.string().trim().min(1).max(256),
  quote: z.string().max(500),
  state: z.enum(["anchored", "text_removed", "detached"]),
});
export type DocumentCommentAnchor = z.infer<typeof documentCommentAnchorSchema>;
export const documentCommentAnchorRowSchema: z.ZodObject<{
  id: z.ZodString;
  documentId: z.ZodString;
  anchor: typeof documentCommentAnchorSchema;
}> = z.object({
  id: commentIdSchema,
  documentId: taskIdSchema,
  anchor: documentCommentAnchorSchema,
});
export type DocumentCommentAnchorRow = z.infer<typeof documentCommentAnchorRowSchema>;
const documentStartSchema: z.ZodObject<
  {
    id: z.ZodString;
    subject: typeof documentSubject;
    body: z.ZodString;
    anchor: typeof documentCommentAnchorSchema;
  },
  z.core.$strict
> = z.strictObject({
  id: commentIdSchema,
  subject: documentSubjectInput,
  body: commentBodySchema,
  anchor: documentCommentAnchorSchema,
});
const replyInputSchema: z.ZodObject<
  { id: z.ZodString; threadId: z.ZodString; body: z.ZodString },
  z.core.$strict
> = z.strictObject({
  id: commentIdSchema,
  threadId: commentIdSchema,
  body: commentBodySchema,
});

/** Starts a thread on a Task or Document, or replies to a thread. `id` is the new comment. */
export const postCommentInputSchema: z.ZodUnion<
  readonly [typeof startThreadInputSchema, typeof documentStartSchema, typeof replyInputSchema]
> = z.union([startThreadInputSchema, documentStartSchema, replyInputSchema]);
export type PostCommentInput = z.infer<typeof postCommentInputSchema>;

const commentThreadResolutionSchema: z.ZodObject<{
  resolvedBy: z.ZodString;
  resolvedByName: z.ZodNullable<z.ZodString>;
  resolvedAt: z.ZodNumber;
  conclusionId: z.ZodNullable<z.ZodString>;
}> = z.object({
  resolvedBy: accountIdSchema,
  resolvedByName: z.string().nullable(),
  resolvedAt: z.number().int().nonnegative(),
  /** The comment of this thread that settled it. */
  conclusionId: commentIdSchema.nullable(),
});

/** `id` is the id of the comment that opens the thread, so a thread always has its first comment. */
export const commentThreadSchema: z.ZodObject<{
  id: z.ZodString;
  subject: typeof commentSubjectSchema;
  resolution: z.ZodNullable<typeof commentThreadResolutionSchema>;
}> = z.object({
  id: commentIdSchema,
  subject: commentSubjectSchema,
  /** Null while the thread is open. */
  resolution: commentThreadResolutionSchema.nullable(),
});
export type CommentThread = z.infer<typeof commentThreadSchema>;

/** Resolves a thread, with one of its replies as the conclusion or without one, or opens it again. */
export const setCommentThreadResolutionInputSchema: z.ZodObject<
  {
    threadId: z.ZodString;
    resolution: z.ZodNullable<
      z.ZodObject<{ conclusionId: z.ZodNullable<z.ZodString> }, z.core.$strict>
    >;
  },
  z.core.$strict
> = z.strictObject({
  threadId: commentIdSchema,
  /** Null opens the thread. */
  resolution: z.strictObject({ conclusionId: commentIdSchema.nullable() }).nullable(),
});
export type SetCommentThreadResolutionInput = z.infer<typeof setCommentThreadResolutionInputSchema>;

export const setCommentThreadResolutionResultSchema: z.ZodObject<{
  thread: typeof commentThreadSchema;
}> = z.object({ thread: commentThreadSchema });
export type SetCommentThreadResolutionResult = z.infer<
  typeof setCommentThreadResolutionResultSchema
>;

export const commentSchema: z.ZodObject<{
  id: z.ZodString;
  subject: typeof commentSubjectSchema;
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
    id: commentIdSchema,
    /** The subject of its thread. A device stores the comment of a subject that is not open by it. */
    subject: commentSubjectSchema,
    threadId: commentIdSchema,
    /** Markdown. Null exactly when the comment is deleted: its text leaves every replica. */
    body: z.string().nullable(),
    authorId: accountIdSchema,
    /** The author's name when they wrote it, so a `Former member` stays readable. Null if unknown. */
    authorName: z.string().nullable(),
    /** The coding agent that wrote it for the author. Shown only: it never grants a right. */
    via: z.string().nullable(),
    createdAt: z.number().int().nonnegative(),
    editedAt: z.number().int().nonnegative().nullable(),
    deletedAt: z.number().int().nonnegative().nullable(),
  })
  .refine(({ body, deletedAt }) => (body === null) === (deletedAt !== null));
export type CommentRow = z.infer<typeof commentSchema>;

function isNullableText(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isTime(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

/** `commentSchema` as a plain check, for the tens of thousands of rows of a snapshot. */
export function isComment(raw: unknown): raw is CommentRow {
  if (typeof raw !== "object" || raw === null) return false;
  const row = raw as Partial<Record<keyof CommentRow, unknown>>;
  return (
    [row.id, row.threadId].every(
      (id) => typeof id === "string" && id.length > 0 && id.length <= 64,
    ) &&
    commentSubjectSchema.safeParse(row.subject).success &&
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

export const postCommentResultSchema: z.ZodObject<{ comment: typeof commentSchema }> = z.object({
  comment: commentSchema,
});
export type PostCommentResult = z.infer<typeof postCommentResultSchema>;

/** Replaces the text of one's own comment. The last save wins. */
export const editCommentInputSchema: z.ZodObject<
  { id: z.ZodString; body: z.ZodString },
  z.core.$strict
> = z.strictObject({ id: commentIdSchema, body: commentBodySchema });
export type EditCommentInput = z.infer<typeof editCommentInputSchema>;

/** Why an edit was refused: the comment is gone. Names the subject, which the device may not find any more. */
export const deletedCommentConflictDataSchema: z.ZodObject<{
  reason: z.ZodLiteral<"comment_deleted">;
  subject: typeof commentSubjectSchema;
}> = z.object({ reason: z.literal("comment_deleted"), subject: commentSubjectSchema });
export type DeletedCommentConflictData = z.infer<typeof deletedCommentConflictDataSchema>;

/** Names the comment to delete, or to restore. */
export const commentIdInputSchema: z.ZodObject<{ id: z.ZodString }, z.core.$strict> =
  z.strictObject({ id: commentIdSchema });
export type CommentIdInput = z.infer<typeof commentIdInputSchema>;

/** The comment as it is now: edited, restored, or deleted since if an old request is answered again. */
export const changeCommentResultSchema: typeof postCommentResultSchema = postCommentResultSchema;

export const deleteCommentResultSchema: z.ZodObject<{ id: z.ZodString }> = z.object({
  id: commentIdSchema,
});
export type DeleteCommentResult = z.infer<typeof deleteCommentResultSchema>;

/** A thread with its comments, oldest first. */
export const commentThreadViewSchema: z.ZodObject<{
  id: z.ZodString;
  subject: typeof commentSubjectSchema;
  resolution: z.ZodNullable<typeof commentThreadResolutionSchema>;
  comments: z.ZodArray<typeof commentSchema>;
}> = commentThreadSchema.extend({ comments: z.array(commentSchema) });
export type CommentThreadView = z.infer<typeof commentThreadViewSchema>;

/** Orders the comments of one thread: the one that opens it, then its replies by time. */
export function compareThreadComments(a: CommentRow, b: CommentRow): number {
  const opening = Number(b.id === b.threadId) - Number(a.id === a.threadId);
  if (opening !== 0) return opening;
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  return a.id < b.id ? -1 : Number(a.id > b.id);
}

/**
 * Joins threads with their comments. Threads stand at the time of their first comment, and one whose
 * first comment has not arrived yet is left out.
 */
export function groupCommentThreads(
  threads: readonly CommentThread[],
  comments: readonly CommentRow[],
): CommentThreadView[] {
  const byThread = new Map<string, CommentRow[]>();
  for (const comment of comments) {
    const list = byThread.get(comment.threadId);
    if (list) list.push(comment);
    else byThread.set(comment.threadId, [comment]);
  }
  const views: CommentThreadView[] = [];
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
