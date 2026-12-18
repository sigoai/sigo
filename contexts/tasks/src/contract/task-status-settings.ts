import { z } from "zod";

import {
  taskStatusCategorySchema,
  taskStatusColorSchema,
  taskStatusDescriptionSchema,
  taskStatusNameSchema,
  taskStatusRowSchema,
} from "../domain/statuses.ts";

// Workspace status settings mutations: create, rename/describe/recolor, move within a category,
// and Undo of those edits (ADR-0088, Design Decision 0154). Role moves and delete/merge join this
// module in SIGO-1078 and SIGO-1079.

export const CREATE_TASK_STATUS_MUTATION = "taskStatuses.create";
export const UPDATE_TASK_STATUS_MUTATION = "taskStatuses.update";
export const MOVE_TASK_STATUS_MUTATION = "taskStatuses.move";
export const UNDO_TASK_STATUS_MUTATION = "taskStatuses.undo";

export const WORKSPACE_TASK_STATUS_LIMIT_MESSAGE =
  "This Workspace has 50 statuses, the most it can have.";

const taskStatusIdSchema: z.ZodString = z.string().min(1).max(64);
export const taskStatusOperationIdSchema: z.ZodString = z.string().min(1).max(128);

export const createTaskStatusInputSchema: z.ZodObject<
  {
    id: z.ZodString;
    name: z.ZodString;
    description: z.ZodOptional<z.ZodString>;
    color: z.ZodOptional<typeof taskStatusColorSchema>;
    category: typeof taskStatusCategorySchema;
    position: z.ZodOptional<z.ZodNumber>;
  },
  z.core.$strict
> = z.strictObject({
  id: taskStatusIdSchema,
  name: taskStatusNameSchema,
  description: taskStatusDescriptionSchema.optional(),
  color: taskStatusColorSchema.optional(),
  category: taskStatusCategorySchema,
  position: z.number().int().min(0).optional(),
});
export type CreateTaskStatusInput = z.infer<typeof createTaskStatusInputSchema>;

export const updateTaskStatusInputSchema: z.ZodObject<
  {
    id: z.ZodString;
    name: z.ZodOptional<z.ZodString>;
    description: z.ZodOptional<z.ZodString>;
    color: z.ZodOptional<typeof taskStatusColorSchema>;
    position: z.ZodOptional<z.ZodNumber>;
  },
  z.core.$strict
> = z.strictObject({
  id: taskStatusIdSchema,
  name: taskStatusNameSchema.optional(),
  description: taskStatusDescriptionSchema.optional(),
  color: taskStatusColorSchema.optional(),
  position: z.number().int().min(0).optional(),
});
export type UpdateTaskStatusInput = z.infer<typeof updateTaskStatusInputSchema>;

export const moveTaskStatusInputSchema: z.ZodObject<
  {
    id: z.ZodString;
    position: z.ZodNumber;
  },
  z.core.$strict
> = z.strictObject({
  id: taskStatusIdSchema,
  position: z.number().int().min(0),
});
export type MoveTaskStatusInput = z.infer<typeof moveTaskStatusInputSchema>;

export const undoTaskStatusInputSchema: z.ZodObject<{ operationId: z.ZodString }, z.core.$strict> =
  z.strictObject({ operationId: taskStatusOperationIdSchema });
export type UndoTaskStatusInput = z.infer<typeof undoTaskStatusInputSchema>;

export const createTaskStatusResultSchema: z.ZodObject<{
  status: typeof taskStatusRowSchema;
}> = z.object({ status: taskStatusRowSchema });
export type CreateTaskStatusResult = z.infer<typeof createTaskStatusResultSchema>;

export const updateTaskStatusResultSchema: z.ZodObject<{
  status: typeof taskStatusRowSchema;
  statuses: z.ZodArray<typeof taskStatusRowSchema>;
}> = z.object({
  status: taskStatusRowSchema,
  statuses: z.array(taskStatusRowSchema),
});
export type UpdateTaskStatusResult = z.infer<typeof updateTaskStatusResultSchema>;

export const moveTaskStatusResultSchema: z.ZodObject<{
  status: typeof taskStatusRowSchema;
  statuses: z.ZodArray<typeof taskStatusRowSchema>;
}> = updateTaskStatusResultSchema;
export type MoveTaskStatusResult = z.infer<typeof moveTaskStatusResultSchema>;

export const undoTaskStatusResultSchema: z.ZodObject<{
  statuses: z.ZodArray<typeof taskStatusRowSchema>;
  deletedIds: z.ZodArray<z.ZodString>;
}> = z.object({
  statuses: z.array(taskStatusRowSchema),
  deletedIds: z.array(taskStatusIdSchema),
});
export type UndoTaskStatusResult = z.infer<typeof undoTaskStatusResultSchema>;
