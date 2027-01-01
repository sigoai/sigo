import { z } from "zod";

import { formatRelationChanges, taskRelationsEventPayloadSchema } from "./task-relation-events.ts";
import { formatReviewDecision, reviewDecidedPayloadSchema } from "./task-review-events.ts";
import { taskWorkSchema, taskWorkOutcomeSchema } from "./task-work.ts";
import { taskWriteReasonSchema, taskWriteViaSchema } from "./task-write-attribution.ts";

// Task Activity system events and timeline collapse rules (Decision 0071, Decision 0072, Decision 0124).

export const MARKED_ACCEPTED_WITHOUT_REVIEW_NOTE = "marked accepted without review";
export const UNKNOWN_TASK_EVENT_ACTION = "made a change that this version of Sigo cannot show";

export const taskEventKindSchema: z.ZodEnum<{
  created: "created";
  title_changed: "title_changed";
  status_changed: "status_changed";
  priority_changed: "priority_changed";
  work_started: "work_started";
  work_ended: "work_ended";
  assigned: "assigned";
  unassigned: "unassigned";
  due_date_changed: "due_date_changed";
  project_changed: "project_changed";
  labels_changed: "labels_changed";
  parent_task_changed: "parent_task_changed";
  sub_tasks_added: "sub_tasks_added";
  relations_changed: "relations_changed";
  review_decided: "review_decided";
  mentioned: "mentioned";
  mentioned_in_document: "mentioned_in_document";
  deleted: "deleted";
  restored: "restored";
}> = z.enum([
  "created",
  "title_changed",
  "status_changed",
  "priority_changed",
  "work_started",
  "work_ended",
  "assigned",
  "unassigned",
  "due_date_changed",
  "project_changed",
  "labels_changed",
  "parent_task_changed",
  "sub_tasks_added",
  "relations_changed",
  "review_decided",
  "mentioned",
  "mentioned_in_document",
  "deleted",
  "restored",
]);
export type TaskEventKind = z.infer<typeof taskEventKindSchema>;

const parentSnapshotSchema: z.ZodObject<{
  number: z.ZodNumber;
  identifier: z.ZodString;
  title: z.ZodString;
}> = z.object({
  number: z.number().int().positive(),
  identifier: z.string(),
  title: z.string(),
});
export const taskParentEventPayloadSchema: z.ZodObject<{
  previousParent: z.ZodNullable<typeof parentSnapshotSchema>;
  nextParent: z.ZodNullable<typeof parentSnapshotSchema>;
}> = z.object({
  previousParent: parentSnapshotSchema.nullable(),
  nextParent: parentSnapshotSchema.nullable(),
});
export type TaskParentEventPayload = z.infer<typeof taskParentEventPayloadSchema>;

const taskAddedSubTaskSchema: z.ZodObject<{
  id: z.ZodString;
  title: z.ZodString;
  identifier: z.ZodString;
  depth: z.ZodNumber;
}> = z.object({
  id: z.string(),
  title: z.string(),
  identifier: z.string(),
  depth: z.number().int().nonnegative(),
});
const taskSubTasksAddedPayloadSchema: z.ZodObject<{
  subTasks: z.ZodArray<typeof taskAddedSubTaskSchema>;
}> = z.object({ subTasks: z.array(taskAddedSubTaskSchema).min(1) });
const taskLabelEventEntrySchema: z.ZodObject<{ id: z.ZodString; name: z.ZodString }> = z.object({
  id: z.string().min(1),
  name: z.string(),
});

const taskLabelEventPayloadSchema: z.ZodObject<{
  addedLabels: z.ZodArray<typeof taskLabelEventEntrySchema>;
  removedLabels: z.ZodArray<typeof taskLabelEventEntrySchema>;
}> = z.object({
  addedLabels: z.array(taskLabelEventEntrySchema),
  removedLabels: z.array(taskLabelEventEntrySchema),
});

const taskWorkEventPayloadSchema: z.ZodObject<{
  work: typeof taskWorkSchema;
  outcome: z.ZodOptional<typeof taskWorkOutcomeSchema>;
  revision: z.ZodOptional<z.ZodNumber>;
}> = z.object({
  work: taskWorkSchema,
  outcome: taskWorkOutcomeSchema.optional(),
  /** The Delivery revision that the work ended with. */
  revision: z.number().int().positive().optional(),
});
type MentionFields = { title: z.ZodString; threadId: z.ZodString; commentId: z.ZodString };
const taskMentionedPayloadSchema: z.ZodObject<{
  mentionedIn: z.ZodUnion<
    [
      z.ZodObject<MentionFields & { taskId: z.ZodString; identifier: z.ZodString }>,
      z.ZodObject<MentionFields & { documentId: z.ZodString }>,
    ]
  >;
}> = z.object({
  mentionedIn: z.union([
    z.object({
      taskId: z.string(),
      identifier: z.string(),
      title: z.string(),
      threadId: z.string(),
      commentId: z.string(),
    }),
    z.object({
      documentId: z.string(),
      title: z.string(),
      threadId: z.string(),
      commentId: z.string(),
    }),
  ]),
});

export const taskEventPayloadSchema: z.ZodUnion<
  [
    typeof taskParentEventPayloadSchema,
    typeof taskSubTasksAddedPayloadSchema,
    typeof taskLabelEventPayloadSchema,
    typeof taskRelationsEventPayloadSchema,
    typeof taskWorkEventPayloadSchema,
    typeof reviewDecidedPayloadSchema,
    typeof taskMentionedPayloadSchema,
  ]
> = z.union([
  taskParentEventPayloadSchema,
  taskSubTasksAddedPayloadSchema,
  taskLabelEventPayloadSchema,
  taskRelationsEventPayloadSchema,
  taskWorkEventPayloadSchema,
  reviewDecidedPayloadSchema,
  taskMentionedPayloadSchema,
]);
export type TaskEventPayload = z.infer<typeof taskEventPayloadSchema>;
export type TaskAddedSubTask = z.infer<typeof taskAddedSubTaskSchema>;

const taskEventFields: z.ZodObject<{
  id: z.ZodString;
  taskId: z.ZodString;
  kind: typeof taskEventKindSchema;
  actorAccountId: z.ZodNullable<z.ZodString>;
  actorName: z.ZodNullable<z.ZodString>;
  via: z.ZodOptional<typeof taskWriteViaSchema>;
  reason: z.ZodOptional<typeof taskWriteReasonSchema>;
  fromValue: z.ZodNullable<z.ZodString>;
  toValue: z.ZodNullable<z.ZodString>;
  previousAssigneeName: z.ZodOptional<z.ZodNullable<z.ZodString>>;
  nextAssigneeName: z.ZodOptional<z.ZodNullable<z.ZodString>>;
  payload: z.ZodOptional<typeof taskEventPayloadSchema>;
  note: z.ZodNullable<z.ZodString>;
  createdAt: z.ZodNumber;
}> = z.object({
  id: z.string().min(1),
  taskId: z.string().min(1),
  kind: taskEventKindSchema,
  actorAccountId: z.string().nullable(),
  actorName: z.string().nullable(),
  via: taskWriteViaSchema.optional(),
  reason: taskWriteReasonSchema.optional(),
  fromValue: z.string().nullable(),
  toValue: z.string().nullable(),
  previousAssigneeName: z.string().nullable().optional(),
  nextAssigneeName: z.string().nullable().optional(),
  payload: taskEventPayloadSchema.optional(),
  note: z.string().nullable(),
  createdAt: z.number().int(),
});
export const taskEventSchema: typeof taskEventFields = taskEventFields.refine(
  ({ kind, payload }) => {
    if (kind === "mentioned" || kind === "mentioned_in_document")
      return (
        !!payload &&
        "mentionedIn" in payload &&
        (kind === "mentioned"
          ? "taskId" in payload.mentionedIn
          : "documentId" in payload.mentionedIn)
      );
    if (kind === "review_decided") return payload !== undefined && "decision" in payload;
    if (kind !== "work_started" && kind !== "work_ended") return true;
    return (
      payload !== undefined &&
      "work" in payload &&
      (kind === "work_ended" ? payload.outcome !== undefined : payload.outcome === undefined)
    );
  },
  { path: ["payload"], message: "Invalid Task event payload." },
);
export type TaskEvent = z.infer<typeof taskEventSchema>;

// Only the Activity reader accepts future kinds. Never interpret their payload as a known action.
type UnknownTaskEvent = Omit<TaskEvent, "kind"> & { kind: "unknown" };
export const taskActivityEntrySchema: z.ZodType<TaskEvent | UnknownTaskEvent> = taskEventSchema.or(
  taskEventFields
    .pick({ id: true, taskId: true, actorAccountId: true, actorName: true, createdAt: true })
    .extend({
      kind: z
        .string()
        .min(1)
        .refine((kind) => !taskEventKindSchema.safeParse(kind).success),
    })
    .transform((event): UnknownTaskEvent => ({
      ...event,
      kind: "unknown",
      fromValue: null,
      toValue: null,
      note: null,
    })),
);
export type TaskActivityEntry = z.infer<typeof taskActivityEntrySchema>;

/** Canonical system note when a Task assignee leaves or is removed from the Workspace (Decision 0124). */
export function formatUnassignedNote(memberName: string, demoted = false): string {
  return `${memberName} ${demoted ? "became a Guest" : "left the Workspace"}, so the Task is unassigned`;
}

export function formatTaskWorkEvent(
  event: TaskActivityEntry,
  next?: TaskActivityEntry,
): { readonly agentName: string; readonly action: string } | undefined {
  if (event.kind !== "work_started" && event.kind !== "work_ended") return;
  const payload = event.payload;
  if (!payload || !("work" in payload)) return;
  const { agentName, environmentName } = payload.work;
  if (event.kind === "work_started") return { agentName, action: `started on ${environmentName}` };
  if (!payload.outcome) return;
  // The Service records cancellation immediately before the assignment in the same write.
  if (
    payload.outcome === "canceled" &&
    next &&
    next.createdAt === event.createdAt &&
    next.actorAccountId === event.actorAccountId
  ) {
    const reason =
      next.kind === "unassigned"
        ? "the Task was unassigned"
        : next.kind === "assigned" && next.nextAssigneeName
          ? `the Task went to ${next.nextAssigneeName}`
          : null;
    if (reason) return { agentName, action: `ended on ${environmentName} because ${reason}` };
  }
  const action = {
    completed: payload.revision
      ? `delivered r${String(payload.revision)} on ${environmentName}`
      : `finished on ${environmentName}`,
    abandoned: `could not finish on ${environmentName}`,
    // Its terminal closed, or another agent took the Task over.
    lost: `ended on ${environmentName} without a report`,
    canceled: `was ended on ${environmentName}${event.actorName ? ` by ${event.actorName}` : ""}`,
  }[payload.outcome];
  return { agentName, action };
}

/** Human-readable single-line summary for an Activity system event. */
export function formatTaskEventSummary(
  event: TaskActivityEntry,
  options?: {
    readonly statusNames?: ReadonlyMap<string, string>;
    readonly memberNames?: ReadonlyMap<string, string>;
  },
): string {
  const actor = event.actorName ?? event.actorAccountId ?? "System";
  const statusLabel = (id: string | null): string =>
    id === null ? "None" : (options?.statusNames?.get(id) ?? id);
  const memberLabel = (id: string | null): string =>
    id === null ? "Unassigned" : (options?.memberNames?.get(id) ?? id);

  switch (event.kind) {
    case "unknown":
      return `${actor} ${UNKNOWN_TASK_EVENT_ACTION}`;
    case "created":
      return `${actor} created this Task`;
    case "title_changed":
      return `${actor} renamed this Task`;
    case "status_changed":
      if (event.note) {
        return `${actor} ${event.note}`;
      }
      return `${actor} moved from ${statusLabel(event.fromValue)} to ${statusLabel(event.toValue)}`;
    case "priority_changed":
      return `${actor} set priority to ${event.toValue ?? "none"}`;
    case "work_started":
    case "work_ended": {
      const work = formatTaskWorkEvent(event);
      return work ? `${work.agentName} ${work.action}` : `${actor} ${UNKNOWN_TASK_EVENT_ACTION}`;
    }
    case "review_decided":
      return `${actor} ${formatReviewDecision(event.payload && "decision" in event.payload ? event.payload : undefined)}`;
    case "assigned":
      return `${actor} assigned it to ${event.nextAssigneeName ?? memberLabel(event.toValue)}`;
    case "unassigned":
      return (
        event.note ??
        `${actor} unassigned ${event.previousAssigneeName ?? memberLabel(event.fromValue)}`
      );
    case "due_date_changed":
      return event.toValue === null
        ? `${actor} cleared due date`
        : `${actor} set due date to ${event.toValue}`;
    case "project_changed":
      if (event.toValue === null) return `${actor} removed from Project`;
      return event.note ? `${actor} moved to ${event.note}` : `${actor} moved to another Project`;
    case "labels_changed": {
      const labels = event.payload && "addedLabels" in event.payload ? event.payload : undefined;
      const list = new Intl.ListFormat("en");
      const changes: string[] = [];
      if (labels?.addedLabels.length)
        changes.push("added " + list.format(labels.addedLabels.map(({ name }) => name)));
      if (labels?.removedLabels.length)
        changes.push("removed " + list.format(labels.removedLabels.map(({ name }) => name)));
      return changes.length
        ? actor + " " + changes.join(", ")
        : actor + (labels ? " made no lasting label changes" : " changed labels");
    }
    case "parent_task_changed": {
      if (event.note) return event.note;
      const parents = event.payload && "nextParent" in event.payload ? event.payload : undefined;
      const { previousParent, nextParent } = parents ?? {};
      if (previousParent && nextParent) {
        return `${actor} moved this sub-task from ${previousParent.identifier} to ${nextParent.identifier}`;
      }
      if (nextParent) return `${actor} made this a sub-task of ${nextParent.identifier}`;
      if (previousParent) return `${actor} removed it from ${previousParent.identifier}`;
      return event.toValue === null ? `${actor} removed parent Task` : `${actor} set parent Task`;
    }
    case "sub_tasks_added": {
      const count =
        event.payload && "subTasks" in event.payload ? event.payload.subTasks.length : 0;
      return `${actor} added ${count} sub-task${count === 1 ? "" : "s"}`;
    }
    case "relations_changed": {
      const changes =
        event.payload && "addedRelations" in event.payload
          ? formatRelationChanges(event.payload)
          : "";
      return `${actor} ${changes || "changed relations"}`;
    }
    case "mentioned_in_document":
    case "mentioned": {
      const source =
        event.payload && "mentionedIn" in event.payload ? event.payload.mentionedIn : undefined;
      return `Mentioned in ${source ? ("identifier" in source ? source.identifier : source.title) : "another Task"} by ${actor}`;
    }
    case "deleted":
      return `${actor} deleted this Task`;
    case "restored":
      return `${actor} restored this Task`;
  }
}

export type CollapsedTimelineItem<T extends { readonly id: string }> =
  | { readonly kind: "event"; readonly event: T }
  | { readonly kind: "collapsed"; readonly label: string; readonly events: readonly T[] };

export interface CollapseTimelineOptions<T> {
  /** Maximum consecutive collapsible system events shown without folding (Decision 0072: 3). */
  readonly maxVisible?: number | undefined;
  /** Number of trailing events kept visible when a run collapses (default: 2). */
  readonly keepVisible?: number | undefined;
  /** Predicate selecting collapsible system lines (comments/reviews/revisions return false). */
  readonly isCollapsible?: ((event: T) => boolean) | undefined;
}

/**
 * Collapses runs of more than 3 consecutive system events into a single `"Show N earlier events"`
 * entry while leaving non-collapsible items untouched (Decision 0072).
 */
export function collapseTaskTimeline<T extends { readonly id: string }>(
  events: readonly T[],
  options?: CollapseTimelineOptions<T>,
): readonly CollapsedTimelineItem<T>[] {
  const maxVisible = options?.maxVisible ?? 3;
  const keepVisible = Math.min(options?.keepVisible ?? 2, maxVisible);
  const isCollapsible = options?.isCollapsible ?? (() => true);

  const output: CollapsedTimelineItem<T>[] = [];
  let run: T[] = [];

  const flushRun = (): void => {
    if (run.length === 0) return;
    if (run.length <= maxVisible) {
      for (const event of run) output.push({ kind: "event", event });
    } else {
      const splitIndex = run.length - keepVisible;
      const hidden = run.slice(0, splitIndex);
      const visible = run.slice(splitIndex);
      output.push({
        kind: "collapsed",
        label: `Show ${String(hidden.length)} earlier events`,
        events: hidden,
      });
      for (const event of visible) output.push({ kind: "event", event });
    }
    run = [];
  };

  for (const event of events) {
    if (isCollapsible(event)) {
      run.push(event);
    } else {
      flushRun();
      output.push({ kind: "event", event });
    }
  }
  flushRun();

  return output;
}
