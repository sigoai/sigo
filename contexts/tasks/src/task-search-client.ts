import {
  TASK_LABEL_SEARCH_PATH,
  taskLabelSearchResponseSchema,
  type TaskLabelSearchHit,
} from "./task-label-search.ts";
import {
  TASK_SEARCH_PREFERRED_LIMIT,
  TASKS_SEARCH_PATH,
  taskSearchResponseSchema,
  type TaskSearchResponse,
} from "./task-search.ts";

// Client of the account-wide Task search (SIGO-742). The caller's transport authenticates the request; the response
// is validated here because the palette treats it as untrusted input.

export interface SearchWorkspaceTasksOptions {
  /** Account Service origin. */
  readonly origin: string;
  /** Authenticated Account transport (adds the Bearer, or tunnels through the Desktop main process). */
  readonly fetch: (request: Request) => Promise<Response>;
  readonly query: string;
  /** Workspace ids to search first (for example the recently used ones); ids only, never names or memory. */
  readonly preferredWorkspaceIds?: readonly string[] | undefined;
  readonly signal?: AbortSignal | undefined;
}

/** Thrown for any non-success search response; the palette keeps its local results. */
export class TaskSearchError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`Task search failed (${String(status)})`);
    this.name = "TaskSearchError";
    this.status = status;
  }
}

export async function searchWorkspaceTasks(
  options: SearchWorkspaceTasksOptions,
): Promise<TaskSearchResponse> {
  const url = new URL(TASKS_SEARCH_PATH, options.origin);
  url.searchParams.set("q", options.query);
  const preferred = options.preferredWorkspaceIds?.slice(0, TASK_SEARCH_PREFERRED_LIMIT) ?? [];
  if (preferred.length > 0) url.searchParams.set("prefer", preferred.join(","));
  const response = await options.fetch(
    new Request(url.href, { method: "GET", ...(options.signal && { signal: options.signal }) }),
  );
  if (!response.ok) throw new TaskSearchError(response.status);
  return taskSearchResponseSchema.parse(await response.json());
}

export async function searchWorkspaceTaskLabels({
  origin,
  fetch,
  query,
  signal,
}: SearchWorkspaceTasksOptions): Promise<{ hits: TaskLabelSearchHit[] }> {
  const url = new URL(TASK_LABEL_SEARCH_PATH, origin);
  url.searchParams.set("q", query);
  const response = await fetch(new Request(url, { ...(signal && { signal }) }));
  if (!response.ok) throw new TaskSearchError(response.status);
  return taskLabelSearchResponseSchema.parse(await response.json());
}
