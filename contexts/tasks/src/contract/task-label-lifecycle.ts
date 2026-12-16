import { z } from "zod";

import {
  labelIdSchema,
  taskLabelChangesSchema,
  taskLabelNameSchema,
  taskLabelOperationIdSchema,
  taskLabelRowSchema,
} from "./task-labels.ts";

export const TASK_LABEL_RESTORE_WINDOW_MS: number = 30 * 24 * 60 * 60 * 1000;
export const ARCHIVE_TASK_LABEL_MUTATION = "taskLabels.archive";
export const DELETE_TASK_LABEL_MUTATION = "taskLabels.delete";
export const RESTORE_TASK_LABEL_MUTATION = "taskLabels.restore";
export const UNDO_TASK_LABEL_LIFECYCLE_MUTATION = "taskLabels.undoLifecycle";

export const taskLabelLifecycleInputSchema: z.ZodObject<{ id: z.ZodString }, z.core.$strict> =
  z.strictObject({ id: labelIdSchema });
export const restoreTaskLabelInputSchema: z.ZodObject<
  {
    id: z.ZodString;
    name: z.ZodOptional<typeof taskLabelNameSchema>;
    taskId: z.ZodOptional<typeof labelIdSchema>;
    labelOperationId: z.ZodOptional<typeof taskLabelOperationIdSchema>;
  },
  z.core.$strict
> = taskLabelLifecycleInputSchema.extend({
  name: taskLabelNameSchema.optional(),
  taskId: labelIdSchema.optional(),
  labelOperationId: taskLabelOperationIdSchema.optional(),
});
export const undoTaskLabelLifecycleInputSchema: z.ZodObject<
  {
    id: z.ZodString;
    operationId: z.ZodString;
  },
  z.core.$strict
> = taskLabelLifecycleInputSchema.extend({
  operationId: z.string().min(1).max(128),
});

export const taskLabelLifecycleResultSchema: z.ZodObject<{
  label: typeof taskLabelRowSchema;
  taskCount: z.ZodOptional<z.ZodNumber>;
  labelChanges: z.ZodOptional<typeof taskLabelChangesSchema>;
  restoredFromArchivedAt: z.ZodOptional<z.ZodNumber>;
}> = z.object({
  label: taskLabelRowSchema,
  taskCount: z.number().int().nonnegative().optional(),
  labelChanges: taskLabelChangesSchema.optional(),
  restoredFromArchivedAt: z.number().int().nonnegative().optional(),
});
export type TaskLabelLifecycleResult = z.infer<typeof taskLabelLifecycleResultSchema>;
