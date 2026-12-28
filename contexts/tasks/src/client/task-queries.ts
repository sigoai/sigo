import type { WorkspaceSyncSession } from "@sigo/workspaces/client";

import {
  GET_DELETED_TASK_INFO_QUERY,
  LIST_PROJECT_TASK_COMPLETIONS_QUERY,
  LIST_TASK_EVENTS_QUERY,
  TASKS_RESOLVE_PATH,
  deletedTaskConflictDataSchema,
  getDeletedTaskInfoResultSchema,
  listProjectTaskCompletionsResultSchema,
  listTaskEventsResultSchema,
  resolvedTaskSchema,
  type DeletedTaskConflictData,
  type DeletedTaskInfo,
  type GetDeletedTaskInfoInput,
  type ProjectTaskCompletion,
  type ResolvedTask,
  type TaskActivityEntry,
} from "../contract.ts";
import {
  deletedTaskCommentConflictDataSchema,
  type DeletedTaskCommentConflictData,
} from "../contract/task-comments.ts";

/** Fetches the Activity system event timeline for one Task on demand. */
export async function listTaskEvents(
  session: WorkspaceSyncSession,
  taskId: string,
): Promise<readonly TaskActivityEntry[]> {
  const raw = await session.query({
    type: LIST_TASK_EVENTS_QUERY,
    payload: { taskId },
  });
  return listTaskEventsResultSchema.parse(raw).events;
}

/** Lists completed Task events for the current members of a Project. */
export async function listProjectTaskCompletions(
  session: WorkspaceSyncSession,
  projectId: string,
): Promise<readonly ProjectTaskCompletion[]> {
  const raw = await session.query({
    type: LIST_PROJECT_TASK_COMPLETIONS_QUERY,
    payload: { projectId },
  });
  return listProjectTaskCompletionsResultSchema.parse(raw).events;
}

/** Fetches deleted Task metadata (`<KEY>-<number> was deleted`, deleter, deadline, `canRestore`). */
export async function getDeletedTaskInfo(
  session: WorkspaceSyncSession,
  input: GetDeletedTaskInfoInput,
): Promise<DeletedTaskInfo> {
  const raw = await session.query({
    type: GET_DELETED_TASK_INFO_QUERY,
    payload: input,
  });
  return getDeletedTaskInfoResultSchema.parse(raw).deletedInfo;
}

export interface ResolveTaskByIdentifierOptions {
  readonly serviceOrigin: string;
  readonly getToken: () => string | Promise<string>;
  readonly identifier: string;
  readonly workspaceId?: string | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
}

/**
 * Resolves a Task identifier (`PAY-41` or former key `OLD-41`) via D1 key aliases + target `WorkspaceStore`.
 * Returns `null` for unknown Tasks, nonexistent Workspaces, and non-members alike.
 */
export async function resolveTaskByIdentifier(
  options: ResolveTaskByIdentifierOptions,
): Promise<ResolvedTask | null> {
  const token = await options.getToken();
  const url = new URL(TASKS_RESOLVE_PATH, options.serviceOrigin);
  url.searchParams.set("identifier", options.identifier);
  if (options.workspaceId !== undefined) {
    url.searchParams.set("workspaceId", options.workspaceId);
  }
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const response = await fetchImpl(url.href, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`Failed to resolve Task identifier (${String(response.status)})`);
  }
  const body: unknown = await response.json();
  return resolvedTaskSchema.parse(body);
}

/** The same for an edit that came too late for its comment. */
export function parseDeletedTaskCommentConflict(
  error: unknown,
): DeletedTaskCommentConflictData | null {
  if (!error || typeof error !== "object" || !("data" in error)) return null;
  return deletedTaskCommentConflictDataSchema.safeParse(error.data).data ?? null;
}

/**
 * Extracts structured deleted-Task conflict metadata from a rejected mutation error
 * (so UI can report `"PAY-41 was deleted by Mei"` without fragile string matching).
 */
export function parseDeletedTaskConflict(error: unknown): DeletedTaskConflictData | null {
  if (!error || typeof error !== "object") return null;
  const data = "data" in error ? error.data : undefined;
  const parsed = deletedTaskConflictDataSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}
