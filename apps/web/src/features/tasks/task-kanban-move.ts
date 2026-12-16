import { resolveTaskLabels, type TaskRow } from "@sigo/tasks/contract";

import type { WorkspaceTaskLabels } from "./task-label-controls.tsx";
import type { TaskLabelSection } from "./task-label-grouping.ts";

export function planLabelColumnMove(
  task: TaskRow,
  source: TaskLabelSection,
  target: TaskLabelSection,
  labels: WorkspaceTaskLabels,
  scopeId: string | undefined,
) {
  if (source.label?.id === target.label?.id || (target.label && target.label.archivedAt !== null))
    return;
  const assigned = resolveTaskLabels(task.labelIds, labels.byId, labels.groups);
  const current = source.label;
  if (current && !assigned.some(({ id }) => id === current.id)) return;
  const next = target.label;
  const exclusive = next?.groupId != null && labels.groups.get(next.groupId)?.selection === "one";
  const removed = assigned.filter(({ id, groupId }) => {
    if (id === next?.id) return false;
    if (id === current?.id) return true;
    return (
      (!next && scopeId !== undefined && groupId === scopeId) ||
      (exclusive && groupId === next?.groupId)
    );
  });
  const added = next && !assigned.some(({ id }) => id === next.id) ? [next.id] : [];
  if (added.length === 0 && removed.length === 0) return;
  const names = removed.map(({ name }) => name).join(", ");
  return {
    added,
    removed: removed.map(({ id }) => id),
    preview:
      next && added.length > 0
        ? removed.length
          ? `Swap ${names} for ${next.name}`
          : `Add ${next.name}`
        : `Remove ${names}`,
  };
}
