import { z } from "zod";

import {
  PLAN_MAX_TASKS,
  PLAN_TASK_MAX_CHARS,
  type ConversationEntry,
} from "../../../contract/entry.ts";

// An ACP `plan` session update as a plan entry (decision 0117). The protocol sends the whole plan each time, and the
// client replaces what it had; entries have no ids, so a task's place in the list is its key.

type PlanTask = Extract<ConversationEntry, { kind: "plan" }>["tasks"][number];

const planUpdateSchema = z.looseObject({
  entries: z.array(
    z.looseObject({
      content: z.string(),
      status: z.enum(["pending", "in_progress", "completed"]),
    }),
  ),
});

/** The tasks of a `plan` update, in order and cut to fit a plan entry; undefined when the update is not one. */
export function acpPlanTasks(update: unknown): PlanTask[] | undefined {
  const plan = planUpdateSchema.safeParse(update);
  if (!plan.success) return undefined;
  return plan.data.entries.slice(0, PLAN_MAX_TASKS).map((task, index) => ({
    key: String(index + 1),
    text: task.content.slice(0, PLAN_TASK_MAX_CHARS),
    status: task.status,
  }));
}
