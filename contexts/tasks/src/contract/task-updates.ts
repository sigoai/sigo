import { z } from "zod";

import { taskCommentIdSchema } from "./task-comments.ts";
import { taskAccountIdSchema, taskIdSchema } from "./tasks.ts";

// What is new for one person on one Task (ADR-0112). A row is there while something is unread, and it
// reaches only the replica of its person (ADR-0113).

export const TASK_UPDATES_COLLECTION = "task_updates";
export const MARK_TASK_UPDATES_READ_MUTATION = "tasks.markUpdatesRead";
export const UNDO_MARK_TASK_UPDATES_READ_MUTATION = "tasks.undoMarkUpdatesRead";

/** The most Tasks that one mutation reads. */
export const MAX_TASK_UPDATES_READ_AT_ONCE = 500;
/** The start of a comment in a row, in characters. */
export const MAX_TASK_UPDATE_EXCERPT_LENGTH = 160;

type NewsActor = {
  actorId: z.ZodString;
  actorName: z.ZodNullable<z.ZodString>;
  via: z.ZodNullable<z.ZodString>;
};
const actor: NewsActor = {
  actorId: taskAccountIdSchema,
  actorName: z.string().nullable(),
  via: z.string().nullable(),
};

/** The latest thing that is new, or the latest mention while one waits. */
const taskNewsSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<
      NewsActor & { kind: z.ZodLiteral<"comment">; commentId: z.ZodString; excerpt: z.ZodString }
    >,
    z.ZodObject<NewsActor & { kind: z.ZodLiteral<"status"> }>,
    z.ZodObject<NewsActor & { kind: z.ZodLiteral<"owner"> }>,
  ],
  "kind"
> = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("comment"),
    ...actor,
    commentId: taskCommentIdSchema,
    excerpt: z.string(),
  }),
  /** It has the status that the Task has now. */
  z.object({ kind: z.literal("status"), ...actor }),
  /** The Task was given to the person. */
  z.object({ kind: z.literal("owner"), ...actor }),
]);
export type TaskNews = z.infer<typeof taskNewsSchema>;

export const taskUpdateSchema: z.ZodObject<{
  id: z.ZodString;
  mentionedAt: z.ZodNullable<z.ZodNumber>;
  news: typeof taskNewsSchema;
  at: z.ZodNumber;
  firstCommentId: z.ZodNullable<z.ZodString>;
  through: z.ZodNumber;
}> = z.object({
  /** The Task. */
  id: taskIdSchema,
  /** Since when somebody waits who named the person. Null when nobody does. */
  mentionedAt: z.number().int().nonnegative().nullable(),
  news: taskNewsSchema,
  /** When the news came. */
  at: z.number().int().nonnegative(),
  /** The first unread comment in the order of the discussion. Null when no comment is new. */
  firstCommentId: taskCommentIdSchema.nullable(),
  /** Everything that is new so far. What comes later has a higher number, so reading never covers it. */
  through: z.number().int().positive(),
});
export type TaskUpdate = z.infer<typeof taskUpdateSchema>;

const isId = (value: unknown, longest = 64) =>
  typeof value === "string" && value.length > 0 && value.length <= longest;
const isNullableText = (value: unknown) => value === null || typeof value === "string";
const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function isTaskNews(raw: unknown): boolean {
  if (!isRecord(raw) || !isId(raw["actorId"], 128)) return false;
  if (!isNullableText(raw["actorName"]) || !isNullableText(raw["via"])) return false;
  if (raw["kind"] !== "comment") return raw["kind"] === "status" || raw["kind"] === "owner";
  return isId(raw["commentId"]) && typeof raw["excerpt"] === "string";
}

/** Says yes to what `taskUpdateSchema` accepts. The first view reads every row, so it does not pay for Zod. */
export function isTaskUpdate(raw: unknown): raw is TaskUpdate {
  return (
    isRecord(raw) &&
    isId(raw["id"]) &&
    (raw["mentionedAt"] === null || isCount(raw["mentionedAt"])) &&
    isCount(raw["at"]) &&
    isCount(raw["through"]) &&
    raw["through"] > 0 &&
    (raw["firstCommentId"] === null || isId(raw["firstCommentId"])) &&
    isTaskNews(raw["news"])
  );
}

export const markTaskUpdatesReadInputSchema: z.ZodObject<
  { taskIds: z.ZodArray<z.ZodString>; through: z.ZodNumber },
  z.core.$strict
> = z.strictObject({
  taskIds: z.array(taskIdSchema).min(1).max(MAX_TASK_UPDATES_READ_AT_ONCE),
  /** The highest `through` that the person was shown. */
  through: z.number().int().positive(),
});
export type MarkTaskUpdatesReadInput = z.infer<typeof markTaskUpdatesReadInputSchema>;

export const undoMarkTaskUpdatesReadInputSchema: z.ZodObject<
  { operationId: z.ZodString },
  z.core.$strict
> = z.strictObject({
  /** The id of the mutation that read them. */
  operationId: z.string().min(1).max(128),
});
export type UndoMarkTaskUpdatesReadInput = z.infer<typeof undoMarkTaskUpdatesReadInputSchema>;
