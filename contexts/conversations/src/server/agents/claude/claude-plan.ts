import { z } from "zod";

import {
  PLAN_MAX_TASKS,
  PLAN_TASK_MAX_CHARS,
  type ConversationEntry,
} from "../../../contract/entry.ts";

// Claude Code's task list as plan entries (decision 0117). Its plan tools draw no tool rows. TodoWrite sends the whole
// list as its input. The task tools change one task at a time, and each result record says what changed in its
// `toolUseResult` (Claude Code 2.1.229): TaskCreate gives the new task's id and subject, TaskUpdate the status it moved
// to. The text of the result must agree, so another tool's result never reads as a task change.

type PlanEntry = Extract<ConversationEntry, { kind: "plan" }>;

/** Claude Code's tools that read or change its task list. */
export const CLAUDE_PLAN_TOOLS: ReadonlySet<string> = new Set([
  "TodoWrite",
  "TaskCreate",
  "TaskUpdate",
  "TaskList",
  "TaskGet",
]);

const statusSchema = z.enum(["pending", "in_progress", "completed"]);
const keySchema = z.string().min(1).max(64);
const todoWriteSchema = z.looseObject({
  todos: z.array(
    z.looseObject({ content: z.string(), activeForm: z.string().optional(), status: statusSchema }),
  ),
});
const createdSchema = z.looseObject({
  task: z.looseObject({ id: keySchema, subject: z.string() }),
});
// shortcut: a task deleted through TaskUpdate (status `deleted`) is not read and stays in the plan; read it once a
// transcript shows its shape.
// shortcut: TaskCreate's `activeForm` is in its call, not its result, so these tasks have no `active` wording and the
// status line reads the subject instead; carry the call's input over to its result if the wording matters.
const updatedSchema = z.looseObject({
  success: z.literal(true),
  taskId: keySchema,
  statusChange: z.looseObject({ to: statusSchema }),
});

/** The whole list a TodoWrite call sets, in order; a list's place is its key, as TodoWrite gives no ids. */
export function claudeTodoPlan(
  id: string,
  input: Record<string, unknown>,
  at: string | undefined,
): PlanEntry | undefined {
  const todo = todoWriteSchema.safeParse(input);
  if (!todo.success) return undefined;
  const tasks = todo.data.todos.slice(0, PLAN_MAX_TASKS).map((task, index) => ({
    key: String(index + 1),
    text: task.content.slice(0, PLAN_TASK_MAX_CHARS),
    active: task.activeForm?.slice(0, PLAN_TASK_MAX_CHARS),
    status: task.status,
  }));
  return { id, kind: "plan", replace: true, tasks, ...(at && { at }) };
}

/** The plan change a task tool's result reports; undefined for any other result, or an update that moved no status. */
export function claudePlanEntry(
  id: string,
  content: string,
  toolUseResult: unknown,
  at: string | undefined,
): PlanEntry | undefined {
  const created = createdSchema.safeParse(toolUseResult);
  if (created.success && content.startsWith(`Task #${created.data.task.id} created`)) {
    const { id: key, subject } = created.data.task;
    return {
      id,
      kind: "plan",
      replace: false,
      tasks: [{ key, text: subject.slice(0, PLAN_TASK_MAX_CHARS), status: "pending" }],
      ...(at && { at }),
    };
  }
  const updated = updatedSchema.safeParse(toolUseResult);
  if (updated.success && content.startsWith(`Updated task #${updated.data.taskId}`)) {
    const { taskId: key, statusChange } = updated.data;
    return {
      id,
      kind: "plan",
      replace: false,
      tasks: [{ key, status: statusChange.to }],
      ...(at && { at }),
    };
  }
  return undefined;
}
