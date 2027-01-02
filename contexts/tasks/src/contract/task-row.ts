import { z } from "zod";

import { taskAssigneeSchema } from "../domain/assignee.ts";
import { taskDueDateSchema } from "../domain/due-date.ts";
import { taskPrioritySchema } from "../domain/priority.ts";
import { taskDeliverySummarySchema } from "../domain/task-delivery.ts";
import { taskWorkSchema } from "../domain/task-work.ts";
import { taskLabelIdsSchema } from "./task-labels.ts";
export const GET_TASK_CONTEXT_QUERY = "tasks.getContext";
export const taskIdSchema: z.ZodString = z.string().min(1).max(64);
export const taskStatusIdSchema: z.ZodString = z.string().min(1).max(64);
export const taskTitleSchema: z.ZodString = z.string().trim().min(1).max(500);
export const taskAccountIdSchema: z.ZodString = z.string().min(1).max(128);
export const taskProjectIdSchema: z.ZodString = z.string().min(1).max(64);

export const taskDescriptionSourceSchema: z.ZodEnum<{ client: "client"; markdown: "markdown" }> =
  z.enum(["client", "markdown"]);
export type TaskDescriptionSource = z.infer<typeof taskDescriptionSourceSchema>;

const assigneeRowSchema: typeof taskAssigneeSchema = z
  .discriminatedUnion("kind", [
    taskAssigneeSchema.unwrap().options[0].strip(),
    taskAssigneeSchema.unwrap().options[1].strip(),
  ])
  .nullable();

export const taskRowSchema: z.ZodObject<{
  id: z.ZodString;
  number: z.ZodNullable<z.ZodNumber>;
  identifier: z.ZodNullable<z.ZodString>;
  title: z.ZodString;
  statusId: z.ZodString;
  priority: typeof taskPrioritySchema;
  assignee: typeof taskAssigneeSchema;
  work: z.ZodOptional<typeof taskWorkSchema>;
  delivery: z.ZodOptional<typeof taskDeliverySummarySchema>;
  dueDate: z.ZodNullable<z.ZodString>;
  descriptionMarkdown: z.ZodString;
  descriptionSource: typeof taskDescriptionSourceSchema;
  projectId: z.ZodNullable<z.ZodString>;
  outcomeId: z.ZodNullable<z.ZodUUID>;
  parentTaskId: z.ZodNullable<z.ZodString>;
  subTaskOrderKey: z.ZodNullable<z.ZodString>;
  manualOrderKey: z.ZodString;
  labelIds: z.ZodDefault<typeof taskLabelIdsSchema>;
  createdBy: z.ZodString;
  createdAt: z.ZodNumber;
  updatedAt: z.ZodNumber;
  deletedAt: z.ZodNullable<z.ZodNumber>;
  deletedBy: z.ZodNullable<z.ZodString>;
}> = z.object({
  id: taskIdSchema,
  number: z.number().int().positive().nullable(),
  identifier: z.string().nullable(),
  title: z.string(),
  statusId: taskStatusIdSchema,
  priority: taskPrioritySchema,
  assignee: assigneeRowSchema,
  work: taskWorkSchema.optional(),
  /** The newest Delivery revision, when an agent delivered one. */
  delivery: taskDeliverySummarySchema.optional(),
  dueDate: taskDueDateSchema.nullable(),
  descriptionMarkdown: z.string(),
  descriptionSource: taskDescriptionSourceSchema,
  projectId: taskProjectIdSchema.nullable(),
  outcomeId: z.uuid().nullable(),
  parentTaskId: taskIdSchema.nullable(),
  subTaskOrderKey: z.string().min(1).nullable(),
  manualOrderKey: z.string().min(1),
  labelIds: taskLabelIdsSchema.default(() => []),
  createdBy: z.string(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  deletedAt: z.number().int().nullable(),
  deletedBy: taskAccountIdSchema.nullable(),
});
export type TaskRow = z.infer<typeof taskRowSchema>;
