import type { TaskRow } from "../contract/tasks.ts";

type SubTaskDefaults = Pick<TaskRow, "projectId" | "priority" | "ownerId">;

/** Resolve the parent-relative defaults shared by capture and WorkspaceStore. */
export function resolveSubTaskDefaults(
  parent: SubTaskDefaults,
  siblingOwnerIds: readonly (string | null)[],
  actorAccountId: string | null,
): SubTaskDefaults {
  const { projectId, priority, ownerId } = parent;
  const inheritOwner =
    ownerId === actorAccountId ||
    (siblingOwnerIds.length > 0 && siblingOwnerIds.every((id) => id === ownerId));

  return { projectId, priority, ownerId: inheritOwner ? ownerId : null };
}
