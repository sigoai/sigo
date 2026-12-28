import type { TaskRow } from "../contract.ts";

type SubTaskDefaults = Pick<TaskRow, "projectId" | "priority" | "assignee">;

export function resolveSubTaskDefaults(parent: SubTaskDefaults): SubTaskDefaults {
  const { projectId, priority, assignee } = parent;
  return { projectId, priority, assignee };
}
