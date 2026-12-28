import { z } from "zod";

import { taskAccountIdSchema, taskIdSchema } from "./tasks.ts";

// Who follows a Task (ADR-0112, decision 0215). Members and Guests see it, and hear about the Task.

export const TASK_FOLLOWERS_COLLECTION = "task_followers";
export const SET_TASK_FOLLOWING_MUTATION = "tasks.setFollowing";

/** One person who follows one Task. Someone who stopped has no row: that is only for the Service to know. */
export const taskFollowerSchema: z.ZodObject<{
  id: z.ZodString;
  taskId: z.ZodString;
  accountId: z.ZodString;
}> = z.object({
  /** `taskFollowerId` of the other two. */
  id: z.string().min(1),
  taskId: taskIdSchema,
  accountId: taskAccountIdSchema,
});
export type TaskFollower = z.infer<typeof taskFollowerSchema>;

/** The same on every device and in the Service, so that following twice is one row. */
export function taskFollowerId(taskId: string, accountId: string): string {
  return `${taskId}:${accountId}`;
}

/** Follows a Task, or stops. A person who stopped is not made to follow it again by anything but this. */
export const setTaskFollowingInputSchema: z.ZodObject<
  { taskId: z.ZodString; following: z.ZodBoolean },
  z.core.$strict
> = z.strictObject({ taskId: taskIdSchema, following: z.boolean() });
export type SetTaskFollowingInput = z.infer<typeof setTaskFollowingInputSchema>;

export const setTaskFollowingResultSchema: z.ZodObject<{ following: z.ZodBoolean }> = z.object({
  following: z.boolean(),
});
export type SetTaskFollowingResult = z.infer<typeof setTaskFollowingResultSchema>;
