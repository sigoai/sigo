import {
  useWorkspaceSyncCollection,
  type UseWorkspaceSyncCollectionResult,
  type WorkspaceSyncSession,
} from "@sigo/workspaces/headless";

import { tasksCollectionDescriptor } from "../client.ts";
import type { TaskRow } from "../contract.ts";

export {
  createTaskOptimistically,
  deleteTaskOptimistically,
  tasksCollectionDescriptor,
  type CreateTaskOptimisticallyHandle,
  type CreateTaskOptimisticallyInput,
} from "../client.ts";

/** Live-updating list of Tasks in `session`, backed by `@sigo/workspaces`'s sync client. */
export function useWorkspaceTasks(
  session: WorkspaceSyncSession,
): UseWorkspaceSyncCollectionResult<TaskRow> {
  return useWorkspaceSyncCollection(session, tasksCollectionDescriptor);
}
