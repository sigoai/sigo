import { z } from "zod";

import { taskIdSchema, taskRowSchema } from "./tasks.ts";

/** Structured conflict payload attached when a write targets a soft-deleted Task (Decision 0124). */
export const deletedTaskConflictDataSchema: z.ZodObject<{
  reason: z.ZodLiteral<"task_deleted">;
  taskId: z.ZodString;
  identifier: z.ZodString;
  deletedBy: z.ZodString;
  deletedByName: z.ZodString;
  deletedAt: z.ZodNumber;
}> = z.object({
  reason: z.literal("task_deleted"),
  taskId: taskIdSchema,
  identifier: z.string(),
  deletedBy: z.string(),
  deletedByName: z.string(),
  deletedAt: z.number().int(),
});
export type DeletedTaskConflictData = z.infer<typeof deletedTaskConflictDataSchema>;

const deletionRootSchema: z.ZodObject<{
  taskId: z.ZodString;
  identifier: z.ZodString;
  subTaskCount: z.ZodNumber;
  title: z.ZodString;
}> = z.object({
  taskId: taskIdSchema,
  identifier: z.string(),
  subTaskCount: z.number().int().nonnegative(),
  title: z.string(),
});

/** Metadata rendered on the Deleted Task page (`<KEY>-<number> was deleted`, Decision 0124). */
export const deletedTaskInfoSchema: z.ZodObject<{
  taskId: z.ZodString;
  number: z.ZodNumber;
  identifier: z.ZodString;
  title: z.ZodString;
  deletedBy: z.ZodString;
  deletedByName: z.ZodString;
  deletedAt: z.ZodNumber;
  restoreDeadline: z.ZodNumber;
  canRestore: z.ZodBoolean;
  deletionRoot: z.ZodOptional<typeof deletionRootSchema>;
}> = z.object({
  taskId: taskIdSchema,
  number: z.number().int().positive(),
  identifier: z.string(),
  title: z.string(),
  deletedBy: z.string(),
  deletedByName: z.string(),
  deletedAt: z.number().int(),
  restoreDeadline: z.number().int(),
  canRestore: z.boolean(),
  deletionRoot: deletionRootSchema.optional(),
});
export type DeletedTaskInfo = z.infer<typeof deletedTaskInfoSchema>;

export const getDeletedTaskInfoInputSchema: z.ZodObject<{
  taskId: z.ZodOptional<z.ZodString>;
  number: z.ZodOptional<z.ZodNumber>;
}> = z.object({
  taskId: taskIdSchema.optional(),
  number: z.number().int().positive().optional(),
});
export type GetDeletedTaskInfoInput = z.infer<typeof getDeletedTaskInfoInputSchema>;

export const getDeletedTaskInfoResultSchema: z.ZodObject<{
  deletedInfo: typeof deletedTaskInfoSchema;
}> = z.object({
  deletedInfo: deletedTaskInfoSchema,
});
export type GetDeletedTaskInfoResult = z.infer<typeof getDeletedTaskInfoResultSchema>;

export const resolveTaskByNumberInputSchema: z.ZodObject<{
  number: z.ZodNumber;
}> = z.object({
  number: z.number().int().positive(),
});
export type ResolveTaskByNumberInput = z.infer<typeof resolveTaskByNumberInputSchema>;

export const resolvedTaskSchema: z.ZodObject<{
  workspaceId: z.ZodString;
  workspaceKey: z.ZodString;
  taskId: z.ZodString;
  number: z.ZodNumber;
  identifier: z.ZodString;
  status: z.ZodEnum<{ active: "active"; deleted: "deleted" }>;
  task: z.ZodNullable<typeof taskRowSchema>;
  deletedInfo: z.ZodNullable<typeof deletedTaskInfoSchema>;
}> = z.object({
  workspaceId: z.string().min(1),
  workspaceKey: z.string().min(1),
  taskId: taskIdSchema,
  number: z.number().int().positive(),
  identifier: z.string().min(1),
  status: z.enum(["active", "deleted"]),
  task: taskRowSchema.nullable(),
  deletedInfo: deletedTaskInfoSchema.nullable(),
});
export type ResolvedTask = z.infer<typeof resolvedTaskSchema>;

export const resolveTaskByNumberResultSchema: z.ZodDiscriminatedUnion<
  readonly [
    z.ZodObject<{ found: z.ZodLiteral<false> }>,
    z.ZodObject<{
      found: z.ZodLiteral<true>;
      resolved: typeof resolvedTaskSchema;
    }>,
  ],
  "found"
> = z.discriminatedUnion("found", [
  z.object({ found: z.literal(false) }),
  z.object({ found: z.literal(true), resolved: resolvedTaskSchema }),
]);
export type ResolveTaskByNumberResult = z.infer<typeof resolveTaskByNumberResultSchema>;
