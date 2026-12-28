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

const actor = {
  actorId: taskAccountIdSchema,
  actorName: z.string().nullable(),
  via: z.string().nullable(),
};

/** The latest thing that is new, or the latest mention while one waits. */
export type TaskNews = {
  readonly actorId: string;
  readonly actorName: string | null;
  readonly via: string | null;
} & (
  | { readonly kind: "comment"; readonly commentId: string; readonly excerpt: string }
  /** It has the status that the Task has now. */
  | { readonly kind: "status" }
  /** The Task was given to the person. */
  | { readonly kind: "owner" }
);

// A type and not an interface, because a row of a collection is a plain record.
export type TaskUpdate = {
  /** The Task. */
  readonly id: string;
  /** Since when somebody waits who named the person. Null when nobody does. */
  readonly mentionedAt: number | null;
  readonly news: TaskNews;
  /** When the news came. */
  readonly at: number;
  /** The first unread comment in the order of the discussion. Null when no comment is new. */
  readonly firstCommentId: string | null;
  /** Everything that is new so far. What comes later has a higher number, so reading never covers it. */
  readonly through: number;
};

export const taskUpdateSchema: z.ZodType<TaskUpdate> = z.object({
  id: taskIdSchema,
  mentionedAt: z.number().int().nonnegative().nullable(),
  news: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("comment"),
      ...actor,
      commentId: taskCommentIdSchema,
      excerpt: z.string(),
    }),
    z.object({ kind: z.literal("status"), ...actor }),
    z.object({ kind: z.literal("owner"), ...actor }),
  ]),
  at: z.number().int().nonnegative(),
  firstCommentId: taskCommentIdSchema.nullable(),
  through: z.number().int().positive(),
});

const isId = (value: unknown, longest = 64) =>
  typeof value === "string" && value.length > 0 && value.length <= longest;
const isNullableText = (value: unknown) => value === null || typeof value === "string";
const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;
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

export interface MarkTaskUpdatesReadInput {
  readonly taskIds: readonly string[];
  /** The highest `through` that the person was shown. */
  readonly through: number;
}

export const markTaskUpdatesReadInputSchema: z.ZodType<MarkTaskUpdatesReadInput> = z.strictObject({
  taskIds: z.array(taskIdSchema).min(1).max(MAX_TASK_UPDATES_READ_AT_ONCE),
  through: z.number().int().positive(),
});

export interface UndoMarkTaskUpdatesReadInput {
  /** The id of the mutation that read them. */
  readonly operationId: string;
}

export const undoMarkTaskUpdatesReadInputSchema: z.ZodType<UndoMarkTaskUpdatesReadInput> =
  z.strictObject({ operationId: z.string().min(1).max(128) });
