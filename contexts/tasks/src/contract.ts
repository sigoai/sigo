import { z } from "zod";

// Minimal tracer-bullet Task contract for SIGO-649 (expanded with full Task domain rules in SIGO-652).

export const TASKS_COLLECTION = "tasks";
export const CREATE_TASK_MUTATION = "tasks.create";
export const DELETE_TASK_MUTATION = "tasks.delete";

export const taskIdSchema: z.ZodString = z.string().min(1).max(64);
export const taskTitleSchema: z.ZodString = z.string().trim().min(1).max(500);

export const createTaskInputSchema: z.ZodObject<{
  id: z.ZodString;
  title: z.ZodString;
}> = z.object({
  id: taskIdSchema,
  title: taskTitleSchema,
});
export type CreateTaskInput = z.infer<typeof createTaskInputSchema>;

export const deleteTaskInputSchema: z.ZodObject<{
  id: z.ZodString;
}> = z.object({
  id: taskIdSchema,
});
export type DeleteTaskInput = z.infer<typeof deleteTaskInputSchema>;

export const taskRowSchema: z.ZodObject<{
  id: z.ZodString;
  number: z.ZodNullable<z.ZodNumber>;
  identifier: z.ZodNullable<z.ZodString>;
  title: z.ZodString;
  createdBy: z.ZodString;
  createdAt: z.ZodNumber;
  updatedAt: z.ZodNumber;
  deletedAt: z.ZodNullable<z.ZodNumber>;
}> = z.object({
  id: taskIdSchema,
  number: z.number().int().positive().nullable(),
  identifier: z.string().nullable(),
  title: z.string(),
  createdBy: z.string(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  deletedAt: z.number().int().nullable(),
});
export type TaskRow = z.infer<typeof taskRowSchema>;

export const createTaskResultSchema: z.ZodObject<{
  task: typeof taskRowSchema;
}> = z.object({
  task: taskRowSchema,
});
export type CreateTaskResult = z.infer<typeof createTaskResultSchema>;

/** Formats a confirmed Task's canonical identifier (`<KEY>-<number>`). */
export function formatTaskIdentifier(workspaceKey: string, number: number): string {
  return `${workspaceKey}-${String(number)}`;
}
