import { resolveTaskStatus, type TaskStatusRow } from "@sigo/tasks/contract";

/** Resolves a stored Task status id through deleted-status merge chains, keeping unknown ids. */
export function resolvedTaskStatusId(
  statusId: string,
  statusById: ReadonlyMap<string, TaskStatusRow>,
): string {
  return resolveTaskStatus(statusId, statusById)?.id ?? statusId;
}

export function resolvedTaskStatusChange(
  statusId: string,
  statusById: ReadonlyMap<string, TaskStatusRow>,
): { readonly id: string; readonly name: string } {
  const target = resolveTaskStatus(statusId, statusById);
  return { id: target?.id ?? statusId, name: target?.name ?? statusId };
}
