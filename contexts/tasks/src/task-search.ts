import { normalizeQuery } from "@sigo/commands";
import { z } from "zod";

import { TASK_LABEL_COLORS } from "./contract/task-labels.ts";

// Account-wide Task search for the Command palette (ADR-0065, SIGO-742): the Workspace service searches the Tasks of
// every Workspace the Account is an active member of, including Workspaces this device has not opened. It matches the
// Task identifier, title and label names (the same words as local Palette items) and returns navigation metadata
// and the labels that a Task was found by: never descriptions, comments, Palette memory, or Favorites.

/** In-Workspace query run by each Workspace's `WorkspaceStore`. */
export const SEARCH_TASKS_QUERY = "tasks.search";

/** HTTP endpoint searching Tasks across the Account's Workspaces. */
export const TASKS_SEARCH_PATH = "/v1/workspaces/tasks/search";

/** Most Workspaces one search request queries; preferred (recently used) Workspaces go first. */
export const TASK_SEARCH_WORKSPACE_LIMIT = 10;

/** Time each Workspace gets to answer; slower Workspaces are skipped and the response is marked incomplete. */
export const TASK_SEARCH_WORKSPACE_TIMEOUT_MS = 2_000;

/** Most hits one response carries (and one Workspace contributes). */
export const TASK_SEARCH_RESULT_LIMIT = 50;

/** Most preferred Workspace ids a client may send as an ordering hint. */
export const TASK_SEARCH_PREFERRED_LIMIT = 5;

/** Longest query accepted, in UTF-16 units after normalization. */
export const TASK_SEARCH_QUERY_MAX_LENGTH = 200;

/** Same bounds as `taskIdSchema` in the Task contract. */
const taskIdSchema: z.ZodString = z.string().min(1).max(64);

const TASK_NUMBER_START = /^\d$/u;

/**
 * Whether a query is worth a remote Task search: at least 2 characters, or one digit (the start of a Task number).
 * Empty and single-letter queries stay local, so typing the first character starts no request.
 */
export function isTaskSearchQuery(query: string): boolean {
  const normalized = normalizeQuery(query);
  if (normalized.length > TASK_SEARCH_QUERY_MAX_LENGTH) return false;
  return normalized.length >= 2 || TASK_NUMBER_START.test(normalized);
}

export const searchTasksInputSchema: z.ZodObject<{
  query: z.ZodString;
  limit: z.ZodNumber;
}> = z.object({
  query: z.string().min(1).max(TASK_SEARCH_QUERY_MAX_LENGTH),
  limit: z.number().int().min(1).max(TASK_SEARCH_RESULT_LIMIT),
});
export type SearchTasksInput = z.infer<typeof searchTasksInputSchema>;

/** Bounds of a Workspace id, as `workspaceIdSchema` in the Workspace contract. */
const preferredWorkspaceIdSchema = z.string().min(1).max(64);

const taskSearchRequestSchema = z.object({
  q: searchTasksInputSchema.shape.query.refine(isTaskSearchQuery),
  prefer: z
    .string()
    .transform((value) => value.split(","))
    .pipe(z.array(preferredWorkspaceIdSchema).max(TASK_SEARCH_PREFERRED_LIMIT))
    .optional(),
});

/** A validated Task search request: the trimmed query and the preferred Workspace ids, in order. */
export interface TaskSearchRequest {
  readonly query: string;
  readonly preferredWorkspaceIds: readonly string[];
}

/**
 * Parses the query string of `GET TASKS_SEARCH_PATH?q=<query>&prefer=<id,id>`; undefined when the query is no Task
 * search (see `isTaskSearchQuery`) or `prefer` holds an empty or oversized id or more than
 * `TASK_SEARCH_PREFERRED_LIMIT` ids.
 */
export function parseTaskSearchRequest(params: URLSearchParams): TaskSearchRequest | undefined {
  const parsed = taskSearchRequestSchema.safeParse({
    q: params.get("q") ?? undefined,
    prefer: params.get("prefer") ?? undefined,
  });
  if (!parsed.success) return undefined;
  return { query: parsed.data.q.trim(), preferredWorkspaceIds: parsed.data.prefer ?? [] };
}

const matchTierSchema: z.ZodEnum<{
  exact: "exact";
  prefix: "prefix";
  "word-initial": "word-initial";
  fuzzy: "fuzzy";
}> = z.enum(["exact", "prefix", "word-initial", "fuzzy"]);

const taskSearchLabelsSchema: z.ZodArray<
  z.ZodObject<{
    name: z.ZodString;
    color: z.ZodEnum<{ [Color in (typeof TASK_LABEL_COLORS)[number]]: Color }>;
  }>
> = z.array(z.object({ name: z.string().min(1), color: z.enum(TASK_LABEL_COLORS) }));

const taskSearchParentSchema: z.ZodObject<{ title: z.ZodString; identifier: z.ZodString }> =
  z.object({
    title: z.string(),
    identifier: z.string().min(1),
  });

/** One hit inside a Workspace, with its match quality so the service can merge Workspaces by relevance. */
export const workspaceTaskHitSchema: z.ZodObject<{
  taskId: z.ZodString;
  number: z.ZodNumber;
  identifier: z.ZodString;
  title: z.ZodString;
  parent: z.ZodOptional<typeof taskSearchParentSchema>;
  labels: z.ZodOptional<typeof taskSearchLabelsSchema>;
  tier: typeof matchTierSchema;
  score: z.ZodNumber;
}> = z.object({
  taskId: taskIdSchema,
  number: z.number().int().positive(),
  identifier: z.string().min(1),
  title: z.string(),
  parent: taskSearchParentSchema.optional(),
  labels: taskSearchLabelsSchema.optional(),
  tier: matchTierSchema,
  score: z.number(),
});
export type WorkspaceTaskHit = z.infer<typeof workspaceTaskHitSchema>;

export const searchTasksResultSchema: z.ZodObject<{
  hits: z.ZodArray<typeof workspaceTaskHitSchema>;
}> = z.object({ hits: z.array(workspaceTaskHitSchema) });
export type SearchTasksResult = z.infer<typeof searchTasksResultSchema>;

/** Navigation metadata for one Task the Account may open. */
export const taskSearchHitSchema: z.ZodObject<{
  workspaceId: z.ZodString;
  taskId: z.ZodString;
  number: z.ZodNumber;
  identifier: z.ZodString;
  title: z.ZodString;
  parent: z.ZodOptional<typeof taskSearchParentSchema>;
  labels: z.ZodOptional<typeof taskSearchLabelsSchema>;
}> = z.object({
  workspaceId: z.string().min(1),
  taskId: taskIdSchema,
  number: z.number().int().positive(),
  identifier: z.string().min(1),
  title: z.string(),
  parent: taskSearchParentSchema.optional(),
  /** The labels that the Task was found by, when its identifier and title are not enough. */
  labels: taskSearchLabelsSchema.optional(),
});
export type TaskSearchHit = z.infer<typeof taskSearchHitSchema>;

/** Search response: best hits first, at most `TASK_SEARCH_RESULT_LIMIT`; `incomplete` when some Workspaces were skipped. */
export const taskSearchResponseSchema: z.ZodObject<{
  hits: z.ZodArray<typeof taskSearchHitSchema>;
  incomplete: z.ZodBoolean;
}> = z.object({
  hits: z.array(taskSearchHitSchema).max(TASK_SEARCH_RESULT_LIMIT),
  incomplete: z.boolean(),
});
export type TaskSearchResponse = z.infer<typeof taskSearchResponseSchema>;
