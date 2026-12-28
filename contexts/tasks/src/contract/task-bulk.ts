import { z } from "zod";

import { taskBatchIdsSchema } from "./task-disposition.ts";
import {
  taskIdSchema,
  taskRowSchema,
  taskStatusMoveNoticeSchema,
  updateTaskInputSchema,
} from "./tasks.ts";

export const UNDO_TASK_BULK_MUTATION = "tasks.undoBulk";
export const DELETE_MANY_TASKS_MUTATION = "tasks.deleteMany";

export const taskBulkPatchSchema: z.ZodObject<
  Pick<typeof updateTaskInputSchema.shape, "statusId" | "priority" | "assignee">,
  z.core.$strict
> = updateTaskInputSchema.pick({
  statusId: true,
  priority: true,
  assignee: true,
});
export type TaskBulkPatch = z.infer<typeof taskBulkPatchSchema>;
export type TaskBulkField = keyof TaskBulkPatch;

export const taskBulkInverseSchema: z.ZodObject<{
  id: typeof taskIdSchema;
  patch: typeof taskBulkPatchSchema;
}> = z.object({ id: taskIdSchema, patch: taskBulkPatchSchema });
export const taskBulkUpdateResultSchema: z.ZodObject<{
  tasks: z.ZodArray<typeof taskRowSchema>;
  inverse: z.ZodArray<typeof taskBulkInverseSchema>;
  statusMoves: z.ZodOptional<z.ZodArray<typeof taskStatusMoveNoticeSchema>>;
}> = z.object({
  tasks: z.array(taskRowSchema),
  inverse: z.array(taskBulkInverseSchema),
  statusMoves: z.array(taskStatusMoveNoticeSchema).optional(),
});
export const taskBulkDeleteInputSchema: z.ZodObject<
  { ids: typeof taskBatchIdsSchema },
  z.core.$strict
> = z.strictObject({ ids: taskBatchIdsSchema });
export const taskBulkDeleteResultSchema: z.ZodObject<{
  deletedTaskIds: z.ZodArray<typeof taskIdSchema>;
}> = z.object({ deletedTaskIds: z.array(taskIdSchema) });
export const undoTaskBulkInputSchema: z.ZodObject<{ operationId: z.ZodString }, z.core.$strict> =
  z.strictObject({ operationId: z.string().min(1).max(128) });
export type TaskBulkUpdateResult = z.infer<typeof taskBulkUpdateResultSchema>;
export type TaskBulkDeleteResult = z.infer<typeof taskBulkDeleteResultSchema>;
