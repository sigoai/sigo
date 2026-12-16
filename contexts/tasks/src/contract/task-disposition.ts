import { z } from "zod";

import { skippedTaskLabelsSchema } from "./task-labels.ts";
import { taskIdSchema, taskRowSchema, updateTaskInputSchema } from "./tasks.ts";

export const UPDATE_MANY_TASKS_MUTATION = "tasks.updateMany";
export const UNDO_TASK_DISPOSITION_MUTATION = "tasks.undoDisposition";
export const TASK_UPDATE_MANY_LIMIT = 500;

export const taskBatchIdsSchema: z.ZodArray<z.ZodString> = z
  .array(taskIdSchema)
  .min(1)
  .max(TASK_UPDATE_MANY_LIMIT);
const operationIdSchema: z.ZodString = z.string().min(1).max(128);
const parentOperationSchema: z.ZodObject<{
  id: z.ZodString;
  operationId: z.ZodString;
}> = z.strictObject({
  id: taskIdSchema,
  operationId: operationIdSchema,
});

export const updateManyTasksInputSchema: z.ZodObject<{
  ids: typeof taskBatchIdsSchema;
  patch: z.ZodObject<Omit<typeof updateTaskInputSchema.shape, "id">>;
  undoable: z.ZodOptional<z.ZodLiteral<true>>;
  closeDescendantsOf: z.ZodOptional<typeof parentOperationSchema>;
}> = z.strictObject({
  ids: taskBatchIdsSchema,
  patch: updateTaskInputSchema.omit({ id: true }),
  undoable: z.literal(true).optional(),
  closeDescendantsOf: parentOperationSchema.optional(),
});

const descendantsOperationSchema: z.ZodObject<{
  ids: typeof taskBatchIdsSchema;
  operationId: z.ZodString;
}> = z.strictObject({ ids: taskBatchIdsSchema, operationId: operationIdSchema });

export const undoTaskDispositionInputSchema: z.ZodObject<{
  parent: typeof parentOperationSchema;
  descendants: z.ZodOptional<typeof descendantsOperationSchema>;
}> = z.strictObject({
  parent: parentOperationSchema,
  descendants: descendantsOperationSchema.optional(),
});

export const taskBatchUpdateResultSchema: z.ZodObject<{
  tasks: z.ZodArray<typeof taskRowSchema>;
  skippedLabels: z.ZodOptional<typeof skippedTaskLabelsSchema>;
}> = z.object({ tasks: z.array(taskRowSchema), skippedLabels: skippedTaskLabelsSchema.optional() });

export type TaskBatchUpdateResult = z.infer<typeof taskBatchUpdateResultSchema>;

export type UpdateManyTasksInput = z.infer<typeof updateManyTasksInputSchema>;
export type UndoTaskDispositionInput = z.infer<typeof undoTaskDispositionInputSchema>;
