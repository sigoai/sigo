import type { ConversationEntry } from "../contract.ts";
import type { ChatEntry, ChatPlanTask } from "../display/chat-view-types.ts";

type Plan = Extract<ConversationEntry, { kind: "plan" }>;

/** Applies a plan change: the whole plan, or tasks by key, keeping a task's wording when the change does not name it. */
export function applyPlan(plan: Map<string, ChatPlanTask>, { replace, tasks }: Plan): void {
  if (replace) plan.clear();
  for (const { key, text, active, status } of tasks) {
    const before = plan.get(key);
    const wording = active ?? before?.active;
    plan.set(key, {
      key,
      text: text ?? before?.text ?? `Task #${key}`,
      ...(wording !== undefined && { active: wording }),
      status,
    });
  }
}

/** The task in progress as it reads while the agent works on it (decision 0117). */
export function currentTask(tasks: Iterable<ChatPlanTask>): string | undefined {
  for (const task of tasks) if (task.status === "in_progress") return task.active ?? task.text;
  return undefined;
}

const taskCount = (n: number) => `${n} ${n === 1 ? "task" : "tasks"}`;

/** The plan as the turn left it (decision 0117), or nothing when it has no tasks. */
export function planRow(
  id: string,
  plan: ReadonlyMap<string, ChatPlanTask>,
  finished: boolean,
): ChatEntry | undefined {
  const tasks = [...plan.values()];
  if (tasks.length === 0) return undefined;
  const done = tasks.filter(({ status }) => status === "completed").length;
  const current = currentTask(tasks);
  const label = !finished
    ? `Tasks ${done}/${tasks.length}`
    : done === tasks.length
      ? `Completed ${taskCount(done)}`
      : `Completed ${done} of ${taskCount(tasks.length)}`;
  return {
    kind: "plan",
    id,
    label,
    tasks,
    ...(!finished && { running: true }),
    ...(!finished && current && { current }),
  };
}
