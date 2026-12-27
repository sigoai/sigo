import { z } from "zod";

import { taskViewDefinitionSchema, type TaskViewDefinition } from "../domain/task-view.ts";

// Saved Task views of a Workspace (ADR-0111, Design Decision 0214).

export const TASK_VIEWS_COLLECTION = "task_views";
export const CREATE_TASK_VIEW_MUTATION = "taskViews.create";
export const UPDATE_TASK_VIEW_MUTATION = "taskViews.update";
export const DELETE_TASK_VIEW_MUTATION = "taskViews.delete";
export const RESTORE_TASK_VIEW_MUTATION = "taskViews.restore";

export const TASK_VIEW_NAME_LIMIT = 50;
/** Shared Views one Workspace can have, and private Views one member can have in it. */
export const TASK_VIEW_LIMIT = 50;
/** Days a deleted View can be restored before it is removed for good. */
export const TASK_VIEW_RESTORE_WINDOW_DAYS = 30;

/** `private` is seen by its creator alone, `workspace` by every member and Guest. */
export type TaskViewVisibility = "private" | "workspace";

/** A type alias, not an interface: a synced row must be assignable to `Record<string, unknown>`. */
export type TaskViewRow = {
  readonly id: string;
  readonly name: string;
  readonly visibility: TaskViewVisibility;
  readonly definition: TaskViewDefinition;
  readonly sortKey: string;
  readonly createdBy: string;
  readonly updatedBy: string;
  readonly createdAt: number;
  readonly updatedAt: number;
};

const viewId = z.string().min(1).max(64);
const visibility = z.enum(["private", "workspace"]);
const sortKey = z.string().min(1).max(256);
export const taskViewNameSchema: z.ZodType<string> = z
  .string()
  .trim()
  .min(1)
  .refine((value) => Array.from(value).length <= TASK_VIEW_NAME_LIMIT);

export const taskViewRowSchema: z.ZodType<TaskViewRow> = z.object({
  id: viewId,
  name: taskViewNameSchema,
  visibility,
  definition: taskViewDefinitionSchema,
  sortKey,
  createdBy: z.string().min(1),
  updatedBy: z.string().min(1),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});

export type CreateTaskViewInput = Pick<
  TaskViewRow,
  "id" | "name" | "visibility" | "definition" | "sortKey"
>;
export const createTaskViewInputSchema: z.ZodType<CreateTaskViewInput> = z.strictObject({
  id: viewId,
  name: taskViewNameSchema,
  visibility,
  definition: taskViewDefinitionSchema,
  sortKey,
});

export interface UpdateTaskViewInput {
  readonly id: string;
  readonly name?: string | undefined;
  readonly visibility?: TaskViewVisibility | undefined;
  readonly definition?: TaskViewDefinition | undefined;
  readonly sortKey?: string | undefined;
}
export const updateTaskViewInputSchema: z.ZodType<UpdateTaskViewInput> = z.strictObject({
  id: viewId,
  name: taskViewNameSchema.optional(),
  visibility: visibility.optional(),
  definition: taskViewDefinitionSchema.optional(),
  sortKey: sortKey.optional(),
});

export const taskViewIdInputSchema: z.ZodType<{ readonly id: string }> = z.strictObject({
  id: viewId,
});

/** Shared Views first, then private ones, each in the order people gave them. */
export function compareTaskViews(left: TaskViewRow, right: TaskViewRow): number {
  if (left.visibility !== right.visibility) return left.visibility === "workspace" ? -1 : 1;
  if (left.sortKey !== right.sortKey) return left.sortKey < right.sortKey ? -1 : 1;
  return left.id < right.id ? -1 : Number(left.id !== right.id);
}
