import { z } from "zod";

import {
  taskStatusCategorySchema,
  taskStatusColorSchema,
  taskStatusDescriptionSchema,
  taskStatusNameSchema,
  taskStatusRoleSchema,
  taskStatusRowSchema,
} from "../domain/statuses.ts";

// Workspace status settings mutations: create, rename/describe/recolor, move within a category,
// delete/merge, and Undo of those actions (ADR-0088, Design Decision 0154). Role moves live in
// the same module under SIGO-1078.

export const CREATE_TASK_STATUS_MUTATION = "taskStatuses.create";
export const UPDATE_TASK_STATUS_MUTATION = "taskStatuses.update";
export const MOVE_TASK_STATUS_MUTATION = "taskStatuses.move";
export const UNDO_TASK_STATUS_MUTATION = "taskStatuses.undo";
export const MOVE_TASK_STATUS_ROLE_MUTATION = "taskStatuses.moveRole";
export const UNDO_TASK_STATUS_ROLE_MOVE_MUTATION = "taskStatuses.undoRoleMove";
export const DELETE_TASK_STATUS_MUTATION = "taskStatuses.delete";
export const UNDO_TASK_STATUS_DELETE_MUTATION = "taskStatuses.undoDelete";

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

export const moveTaskStatusRoleInputSchema: z.ZodObject<
  {
    role: typeof taskStatusRoleSchema;
    statusId: z.ZodString;
  },
  z.core.$strict
> = z.strictObject({
  role: taskStatusRoleSchema,
  statusId: taskStatusIdSchema,
});
export type MoveTaskStatusRoleInput = z.infer<typeof moveTaskStatusRoleInputSchema>;

export const undoTaskStatusRoleMoveInputSchema: z.ZodObject<
  { operationId: z.ZodString },
  z.core.$strict
> = z.strictObject({ operationId: taskStatusOperationIdSchema });
export type UndoTaskStatusRoleMoveInput = z.infer<typeof undoTaskStatusRoleMoveInputSchema>;

export const taskStatusRoleChangeResultSchema: z.ZodObject<{
  role: typeof taskStatusRoleSchema;
  statusId: z.ZodString;
  statuses: z.ZodArray<typeof taskStatusRowSchema>;
}> = z.object({
  role: taskStatusRoleSchema,
  statusId: taskStatusIdSchema,
  statuses: z.array(taskStatusRowSchema),
});
export type TaskStatusRoleChangeResult = z.infer<typeof taskStatusRoleChangeResultSchema>;
export type MoveTaskStatusRoleResult = TaskStatusRoleChangeResult;
export type UndoTaskStatusRoleMoveResult = TaskStatusRoleChangeResult;

export const deleteTaskStatusInputSchema: z.ZodObject<
  {
    id: z.ZodString;
    targetId: z.ZodOptional<z.ZodString>;
  },
  z.core.$strict
> = z.strictObject({
  id: taskStatusIdSchema,
  targetId: taskStatusIdSchema.optional(),
});
export type DeleteTaskStatusInput = z.infer<typeof deleteTaskStatusInputSchema>;

export const undoTaskStatusDeleteInputSchema: z.ZodObject<
  { operationId: z.ZodString },
  z.core.$strict
> = z.strictObject({ operationId: taskStatusOperationIdSchema });
export type UndoTaskStatusDeleteInput = z.infer<typeof undoTaskStatusDeleteInputSchema>;

export const deleteTaskStatusResultSchema: z.ZodObject<{
  status: typeof taskStatusRowSchema;
  target: z.ZodOptional<typeof taskStatusRowSchema>;
  taskCount: z.ZodNumber;
}> = z.object({
  status: taskStatusRowSchema,
  target: taskStatusRowSchema.optional(),
  taskCount: z.number().int().nonnegative(),
});
export type DeleteTaskStatusResult = z.infer<typeof deleteTaskStatusResultSchema>;

export const undoTaskStatusDeleteResultSchema: z.ZodObject<{
  status: typeof taskStatusRowSchema;
  target: z.ZodOptional<typeof taskStatusRowSchema>;
}> = z.object({
  status: taskStatusRowSchema,
  target: taskStatusRowSchema.optional(),
});
export type UndoTaskStatusDeleteResult = z.infer<typeof undoTaskStatusDeleteResultSchema>;
