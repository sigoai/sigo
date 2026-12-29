import type { WorkspaceSyncStoredRows } from "@sigo/workspaces/client";

import { TASKS_COLLECTION } from "../contract/tasks.ts";
/**
 * The partition to read before a session shows its first page, when that page is a Task. `taskKey` is the
 * identifier or the id of the Task, as an address holds it.
 */
export function discussionOfLinkedTask(
  stored: WorkspaceSyncStoredRows,
  taskKey: string,
): string | undefined {
  const identifier = taskKey.toUpperCase();
  const task = stored[TASKS_COLLECTION]?.find(
    (row) => row["identifier"] === identifier || row["id"] === taskKey,
  );
  return typeof task?.["id"] === "string" ? task["id"] : undefined;
}
