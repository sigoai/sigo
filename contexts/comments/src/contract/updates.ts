import { z } from "zod";

import { commentSubjectInputSchema, commentIdSchema, commentSubjectSchema } from "./comments.ts";
import { subjectKey } from "./followers.ts";

// What is new for one person on one subject (ADR-0112). A row is there while something is unread, and it
// reaches only the replica of its person (ADR-0113).

export const COMMENT_UPDATES_COLLECTION = "comment_updates";
export const MARK_UPDATES_READ_MUTATION = "comments.markUpdatesRead";
export const UNDO_MARK_UPDATES_READ_MUTATION = "comments.undoMarkUpdatesRead";

/** The most subjects that one mutation reads. */
export const MAX_UPDATES_READ_AT_ONCE = 500;
/** The start of a comment in a row, in characters. */
export const MAX_UPDATE_EXCERPT_LENGTH = 160;

type NewsActor = {
  actorId: z.ZodString;
  actorName: z.ZodNullable<z.ZodString>;
  via: z.ZodNullable<z.ZodString>;
};
const actor: NewsActor = {
  actorId: z.string().min(1).max(128),
  actorName: z.string().nullable(),
  via: z.string().nullable(),
};

/** What can wait for a person. Reading settles the first two, and only a decision settles a review. */
const UPDATE_WAITING_REASONS = ["mention", "assignment", "review"] as const;

/** The latest waiting item, or the latest news when nothing waits. */
const updateNewsSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<
      NewsActor & { kind: z.ZodLiteral<"comment">; commentId: z.ZodString; excerpt: z.ZodString }
    >,
    z.ZodObject<NewsActor & { kind: z.ZodLiteral<"status"> }>,
    z.ZodObject<NewsActor & { kind: z.ZodLiteral<"owner"> }>,
    z.ZodObject<NewsActor & { kind: z.ZodLiteral<"review"> }>,
  ],
  "kind"
> = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("comment"),
    ...actor,
    commentId: commentIdSchema,
    excerpt: z.string(),
  }),
  /** It has the status that the Task has now. */
  z.object({ kind: z.literal("status"), ...actor }),
  /** The Task was given to the person. */
  z.object({ kind: z.literal("owner"), ...actor }),
  /** A result waits for the decision of the person. `via` is the agent that delivered it. */
  z.object({ kind: z.literal("review"), ...actor }),
]);
export type UpdateNews = z.infer<typeof updateNewsSchema>;

export const subjectUpdateSchema: z.ZodObject<{
  id: z.ZodString;
  subject: typeof commentSubjectSchema;
  waiting: z.ZodNullable<
    z.ZodObject<{
      reason: z.ZodEnum<{ mention: "mention"; assignment: "assignment"; review: "review" }>;
      since: z.ZodNumber;
    }>
  >;
  news: typeof updateNewsSchema;
  at: z.ZodNumber;
  firstCommentId: z.ZodNullable<z.ZodString>;
  through: z.ZodNumber;
}> = z
  .object({
    id: z.string().min(1),
    subject: commentSubjectSchema,
    /** What waits for this person and when it first started waiting. */
    waiting: z
      .object({
        reason: z.enum(UPDATE_WAITING_REASONS),
        since: z.number().int().nonnegative(),
      })
      .nullable(),
    news: updateNewsSchema,
    /** When the news came. */
    at: z.number().int().nonnegative(),
    /** The first unread comment in the order of the discussion. Null when no comment is new. */
    firstCommentId: commentIdSchema.nullable(),
    /** Everything that is new so far. What comes later has a higher number, so reading never covers it. */
    through: z.number().int().positive(),
  })
  .refine((row) => row.id === subjectKey(row.subject));
export type SubjectUpdate = z.infer<typeof subjectUpdateSchema>;

const isId = (value: unknown, longest = 64) =>
  typeof value === "string" && value.length > 0 && value.length <= longest;
const isNullableText = (value: unknown) => value === null || typeof value === "string";
const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function isUpdateNews(raw: unknown): boolean {
  if (!isRecord(raw) || !isId(raw["actorId"], 128)) return false;
  if (!isNullableText(raw["actorName"]) || !isNullableText(raw["via"])) return false;
  if (raw["kind"] !== "comment")
    return raw["kind"] === "status" || raw["kind"] === "owner" || raw["kind"] === "review";
  return isId(raw["commentId"]) && typeof raw["excerpt"] === "string";
}

function isWaiting(raw: unknown): boolean {
  return (
    raw === null ||
    (isRecord(raw) &&
      UPDATE_WAITING_REASONS.some((reason) => reason === raw["reason"]) &&
      isCount(raw["since"]))
  );
}

function validSubject(raw: unknown, id: unknown) {
  const parsed = commentSubjectSchema.safeParse(raw);
  return parsed.success && subjectKey(parsed.data) === id;
}

/** Validate the subject once and use a fast path for the rest of the first view. */
export function isSubjectUpdate(raw: unknown): raw is SubjectUpdate {
  return (
    isRecord(raw) &&
    isId(raw["id"], 128) &&
    validSubject(raw["subject"], raw["id"]) &&
    isWaiting(raw["waiting"]) &&
    isCount(raw["at"]) &&
    isCount(raw["through"]) &&
    raw["through"] > 0 &&
    (raw["firstCommentId"] === null || isId(raw["firstCommentId"])) &&
    isUpdateNews(raw["news"])
  );
}

const unreadCommentSchema: z.ZodObject<{
  id: z.ZodString;
  through: z.ZodNumber;
}> = z.object({ id: z.string(), through: z.number().int().positive() });

export const subjectUnreadSchema: z.ZodObject<{
  comments: z.ZodArray<typeof unreadCommentSchema>;
  firstCommentId: z.ZodNullable<z.ZodString>;
  through: z.ZodNumber;
}> = z.object({
  comments: z.array(unreadCommentSchema),
  firstCommentId: z.string().nullable(),
  through: z.number().int().positive(),
});

export const markUpdatesReadInputSchema: z.ZodObject<
  {
    subjects: z.ZodArray<typeof commentSubjectInputSchema>;
    through: z.ZodNumber;
    heading: z.ZodOptional<z.ZodBoolean>;
    commentIds: z.ZodOptional<z.ZodArray<z.ZodString>>;
    deviceId: z.ZodOptional<z.ZodUUID>;
  },
  z.core.$strict
> = z.strictObject({
  subjects: z.array(commentSubjectInputSchema).min(1).max(MAX_UPDATES_READ_AT_ONCE),
  /** Read status and assignment updates alongside only the displayed comments. */
  heading: z.boolean().optional(),
  /** When only a selection was shown, leave other comments unread. */
  commentIds: z.array(commentIdSchema).min(1).optional(),
  /** The phone that dismissed its own notification. */
  deviceId: z.uuid().optional(),
  /** The highest `through` that the person was shown. */
  through: z.number().int().positive(),
});
export type MarkUpdatesReadInput = z.infer<typeof markUpdatesReadInputSchema>;

export const undoMarkUpdatesReadInputSchema: z.ZodObject<
  { operationId: z.ZodString },
  z.core.$strict
> = z.strictObject({
  /** The id of the mutation that read them. */
  operationId: z.string().min(1).max(128),
});
export type UndoMarkUpdatesReadInput = z.infer<typeof undoMarkUpdatesReadInputSchema>;
