import { z } from "zod";

import { taskWorkOutcomeSchema, taskWorkSchema } from "../domain/task-work.ts";
import { taskIdSchema, taskRowSchema } from "./tasks.ts";

export const START_TASK_WORK_MUTATION = "tasks.startWork";
export const END_TASK_WORK_MUTATION = "tasks.endWork";

// The client-generated mutationId identifies the work for its entire lifetime.
export const startTaskWorkInputSchema: z.ZodObject<{
  taskId: z.ZodString;
  environmentId: z.ZodString;
  agentName: z.ZodString;
  startedAt: z.ZodNumber;
}> = z.strictObject({
  taskId: taskIdSchema,
  environmentId: taskWorkSchema.shape.environmentId,
  agentName: taskWorkSchema.shape.agentName,
  startedAt: taskWorkSchema.shape.startedAt,
});
export type StartTaskWorkInput = z.infer<typeof startTaskWorkInputSchema>;

export const endTaskWorkInputSchema: z.ZodObject<{
  taskId: z.ZodString;
  environmentId: z.ZodString;
  workId: z.ZodString;
  outcome: typeof taskWorkOutcomeSchema;
}> = z.strictObject({
  taskId: taskIdSchema,
  environmentId: taskWorkSchema.shape.environmentId,
  workId: taskWorkSchema.shape.id,
  outcome: taskWorkOutcomeSchema,
});
export type EndTaskWorkInput = z.infer<typeof endTaskWorkInputSchema>;

export const taskWorkResultSchema: z.ZodObject<{ task: typeof taskRowSchema }> = z.object({
  task: taskRowSchema,
});
export type TaskWorkResult = z.infer<typeof taskWorkResultSchema>;
