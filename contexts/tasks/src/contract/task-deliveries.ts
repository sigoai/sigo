import { z } from "zod";

import { TASK_FINDINGS } from "../domain/task-delivery.ts";
import { taskWorkSchema } from "../domain/task-work.ts";
import { taskIdSchema, taskRowSchema } from "./task-row.ts";

// Delivery revisions of a Workspace Task with their Published evidence and the decision of a person
// (ADR-0132, "Delivering and reviewing a Workspace Task").
//
// What is in a revision is all that leaves the computer. There is no field for a folder, a command, its
// output or the text of a change, so none of them can be sent by mistake.

export const TASK_DELIVERIES_COLLECTION = "task_deliveries";
export const DELIVER_TASK_MUTATION = "tasks.deliver";
export const DECIDE_TASK_DELIVERY_MUTATION = "tasks.decideDelivery";

export const TASK_DELIVERY_SUMMARY_LIMIT = 10_000;
export const TASK_DELIVERY_FEEDBACK_LIMIT = 10_000;
/** Changed files that are named. The totals count all of them. */
export const TASK_DELIVERY_CHANGED_FILE_LIMIT = 200;
export const TASK_DELIVERY_FILE_LIMIT = 10;
/** The whole report as JSON, in characters: a row of the store holds 2 MB. */
export const TASK_DELIVERY_REPORT_LIMIT: number = 512 * 1024;

function lineSchema(limit: number): z.ZodString {
  return z.string().trim().min(1).max(limit);
}

/** A link that an agent gave. Only the web, so that nothing opens an app or a local file. */
const linkSchema: z.ZodString = z
  .string()
  .max(2000)
  .refine((value) => value.startsWith("https://") && URL.canParse(value));

const findingSchema: z.ZodObject<{
  item: z.ZodString;
  finding: z.ZodEnum<{ met: "met"; not_met: "not_met"; not_verified: "not_verified" }>;
  note: z.ZodString;
}> = z
  .object({
    /** The item as the agent was given it, because the checklist can be edited later. */
    item: lineSchema(2000),
    finding: z.enum(TASK_FINDINGS),
    note: z.string().trim().max(2000),
  })
  .refine(({ finding, note }) => finding === "met" || note.length > 0);
export type TaskDeliveryFinding = z.infer<typeof findingSchema>;

const checkSchema: z.ZodObject<{
  name: z.ZodString;
  result: z.ZodEnum<{ passed: "passed"; failed: "failed"; skipped: "skipped" }>;
  url: z.ZodOptional<z.ZodString>;
}> = z.object({
  name: lineSchema(200),
  result: z.enum(["passed", "failed", "skipped"]),
  url: linkSchema.optional(),
});
export type TaskDeliveryCheck = z.infer<typeof checkSchema>;

const fileSchema: z.ZodObject<{
  id: z.ZodUUID;
  name: z.ZodString;
  contentType: z.ZodString;
  size: z.ZodNumber;
}> = z.object({
  /** The Workspace attachment that holds it, uploaded before the revision is written. */
  id: z.uuid(),
  name: z.string().min(1).max(128),
  contentType: z.string().min(1).max(128),
  size: z.number().int().positive(),
});
export type TaskDeliveryFile = z.infer<typeof fileSchema>;

const changedFileSchema: z.ZodObject<{
  path: z.ZodString;
  previousPath: z.ZodOptional<z.ZodString>;
  kind: z.ZodEnum<{
    added: "added";
    modified: "modified";
    deleted: "deleted";
    renamed: "renamed";
  }>;
  added: z.ZodOptional<z.ZodNumber>;
  removed: z.ZodOptional<z.ZodNumber>;
}> = z.object({
  /** From the top of the repository. */
  path: z.string().min(1).max(1024),
  previousPath: z.string().min(1).max(1024).optional(),
  kind: z.enum(["added", "modified", "deleted", "renamed"]),
  /** Lines. Absent for a file that is not text. */
  added: z.number().int().nonnegative().optional(),
  removed: z.number().int().nonnegative().optional(),
});
export type TaskDeliveryChangedFile = z.infer<typeof changedFileSchema>;

type SourceSchema = z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{
      kind: z.ZodLiteral<"recorded">;
      branch: z.ZodNullable<z.ZodString>;
      commit: z.ZodNullable<z.ZodString>;
      uncommitted: z.ZodBoolean;
      files: z.ZodArray<typeof changedFileSchema>;
      totalFiles: z.ZodNumber;
      added: z.ZodNumber;
      removed: z.ZodNumber;
    }>,
    z.ZodObject<{ kind: z.ZodLiteral<"no_repository"> }>,
    z.ZodObject<{ kind: z.ZodLiteral<"not_recorded"> }>,
  ],
  "kind"
>;
/** What Sigo read itself where the agent worked. */
const sourceSchema: SourceSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("recorded"),
    branch: z.string().min(1).max(255).nullable(),
    commit: z
      .string()
      .regex(/^[0-9a-f]{40,64}$/u)
      .nullable(),
    /** The folder holds changes that are not in `commit`. */
    uncommitted: z.boolean(),
    files: z.array(changedFileSchema).max(TASK_DELIVERY_CHANGED_FILE_LIMIT),
    totalFiles: z.number().int().nonnegative(),
    added: z.number().int().nonnegative(),
    removed: z.number().int().nonnegative(),
  }),
  z.object({ kind: z.literal("no_repository") }),
  z.object({ kind: z.literal("not_recorded") }),
]);
export type TaskDeliverySource = z.infer<typeof sourceSchema>;

type ReportFields = {
  summary: z.ZodString;
  findings: z.ZodArray<typeof findingSchema>;
  checks: z.ZodArray<typeof checkSchema>;
  pullRequest: z.ZodNullable<z.ZodString>;
  files: z.ZodArray<typeof fileSchema>;
  source: SourceSchema;
};
/** Everything but `source` is what the agent says. */
const reportFields: ReportFields = {
  summary: z.string().trim().min(1).max(TASK_DELIVERY_SUMMARY_LIMIT),
  findings: z.array(findingSchema).max(500),
  checks: z.array(checkSchema).max(50),
  pullRequest: linkSchema.nullable(),
  files: z.array(fileSchema).max(TASK_DELIVERY_FILE_LIMIT),
  source: sourceSchema,
};

type Decided<Kind extends string> = {
  kind: z.ZodLiteral<Kind>;
  accountId: z.ZodString;
  name: z.ZodNullable<z.ZodString>;
  at: z.ZodNumber;
};
const decided = <Kind extends string>(kind: Kind): Decided<Kind> => ({
  kind: z.literal(kind),
  accountId: z.string().min(1).max(128),
  name: z.string().nullable(),
  at: z.number().int(),
});
export const taskDeliveryDecisionSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<Decided<"accepted">>,
    z.ZodObject<Decided<"changes_requested"> & { feedback: z.ZodString }>,
  ],
  "kind"
> = z.discriminatedUnion("kind", [
  z.object(decided("accepted")),
  z.object({
    ...decided("changes_requested"),
    feedback: z.string().min(1).max(TASK_DELIVERY_FEEDBACK_LIMIT),
  }),
]);
export type TaskDeliveryDecision = z.infer<typeof taskDeliveryDecisionSchema>;

/** One Delivery revision. Its `id` is the work that made it, so one work makes at most one. */
export const taskDeliveryRowSchema: z.ZodObject<
  ReportFields & {
    id: z.ZodString;
    taskId: z.ZodString;
    revision: z.ZodNumber;
    environmentName: z.ZodString;
    agentName: z.ZodString;
    deliveredBy: z.ZodString;
    deliveredByName: z.ZodNullable<z.ZodString>;
    deliveredAt: z.ZodNumber;
    decision: z.ZodNullable<typeof taskDeliveryDecisionSchema>;
  }
> = z.object({
  id: taskWorkSchema.shape.id,
  taskId: taskIdSchema,
  revision: z.number().int().positive(),
  environmentName: taskWorkSchema.shape.environmentName,
  agentName: taskWorkSchema.shape.agentName,
  /** The person whose agent it was. */
  deliveredBy: z.string().min(1).max(128),
  deliveredByName: z.string().nullable(),
  deliveredAt: z.number().int(),
  ...reportFields,
  /** Null while it waits, and for good when a newer revision came first. */
  decision: taskDeliveryDecisionSchema.nullable(),
});
export type TaskDeliveryRow = z.infer<typeof taskDeliveryRowSchema>;

/** Ends the work and puts its result before the person who has the Task, in one write. */
export const deliverTaskInputSchema: z.ZodObject<
  ReportFields & { taskId: z.ZodString; environmentId: z.ZodString; workId: z.ZodString }
> = z
  .strictObject({
    taskId: taskIdSchema,
    environmentId: taskWorkSchema.shape.environmentId,
    workId: taskWorkSchema.shape.id,
    ...reportFields,
  })
  .refine((report) => JSON.stringify(report).length <= TASK_DELIVERY_REPORT_LIMIT);
export type DeliverTaskInput = z.infer<typeof deliverTaskInputSchema>;

const decideFields: { taskId: z.ZodString; revision: z.ZodNumber } = {
  taskId: taskIdSchema,
  /** The revision that the person read. One that is no longer the newest is refused. */
  revision: z.number().int().positive(),
};
/** The most results below a Task that one `Accept` includes. Any more are asked about by themselves. */
export const TASK_DELIVERY_INCLUDES_LIMIT = 500;
const includesSchema: z.ZodOptional<z.ZodArray<z.ZodObject<typeof decideFields>>> = z
  .array(z.strictObject(decideFields))
  .max(TASK_DELIVERY_INCLUDES_LIMIT)
  .optional();

export const decideTaskDeliveryInputSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<
      typeof decideFields & { decision: z.ZodLiteral<"accepted">; includes: typeof includesSchema }
    >,
    z.ZodObject<
      typeof decideFields & { decision: z.ZodLiteral<"changes_requested">; feedback: z.ZodString }
    >,
  ],
  "decision"
> = z.discriminatedUnion("decision", [
  z.strictObject({
    ...decideFields,
    decision: z.literal("accepted"),
    /** The results of the Tasks below that the person saw and accepts with this one. */
    includes: includesSchema,
  }),
  z.strictObject({
    ...decideFields,
    decision: z.literal("changes_requested"),
    feedback: z.string().trim().min(1).max(TASK_DELIVERY_FEEDBACK_LIMIT),
  }),
]);
export type DecideTaskDeliveryInput = z.infer<typeof decideTaskDeliveryInputSchema>;

export const taskDeliveryResultSchema: z.ZodObject<{
  task: typeof taskRowSchema;
  delivery: typeof taskDeliveryRowSchema;
}> = z.object({ task: taskRowSchema, delivery: taskDeliveryRowSchema });
export type TaskDeliveryResult = z.infer<typeof taskDeliveryResultSchema>;

export function taskDeliveryState(
  delivery: Pick<TaskDeliveryRow, "decision">,
): "open" | "accepted" | "changes_requested" {
  return delivery.decision?.kind ?? "open";
}
