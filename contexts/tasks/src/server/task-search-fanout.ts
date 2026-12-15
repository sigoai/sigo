import {
  searchTasksResultSchema,
  TASK_SEARCH_RESULT_LIMIT,
  TASK_SEARCH_WORKSPACE_LIMIT,
  TASK_SEARCH_WORKSPACE_TIMEOUT_MS,
  type SearchTasksInput,
  type TaskSearchHit,
  type TaskSearchResponse,
  type WorkspaceTaskHit,
} from "../task-search.ts";
import { compareTaskHits } from "./task-search-query.ts";

// Fan-out of the account-wide Task search (SIGO-742). Each Workspace is its own `WorkspaceStore` Durable Object, so one
// request queries a bounded number of them (preferred ones first), gives each a deadline, skips Workspaces that fail
// or time out, and says so with `incomplete`. Membership is re-read after the fan-out: a Workspace the Account left
// while the search ran contributes nothing.

/** A Workspace the Account is an active member of, as read before the search. */
export interface TaskSearchWorkspace {
  readonly id: string;
  readonly rosterVersion: number;
  /** When the Account joined; later joins are searched first after the preferred Workspaces. */
  readonly joinedAt: number;
}

export interface SearchAcrossWorkspacesOptions {
  readonly workspaces: readonly TaskSearchWorkspace[];
  /** Client ordering hint (recently used Workspaces); ids the Account is not a member of are ignored. */
  readonly preferredWorkspaceIds: readonly string[];
  readonly query: string;
  /** Runs `tasks.search` in one Workspace's store; resolves to the raw query result. */
  readonly searchWorkspace: (
    workspace: TaskSearchWorkspace,
    input: SearchTasksInput,
  ) => Promise<unknown>;
  /** Ids of the Workspaces the Account is still an active member of, read after the fan-out. */
  readonly currentMemberships: () => Promise<ReadonlySet<string>>;
  readonly workspaceLimit?: number | undefined;
  readonly timeoutMs?: number | undefined;
  readonly resultLimit?: number | undefined;
}

/** Workspaces to query, in order: preferred ones as given, then the most recently joined. */
export function orderTaskSearchWorkspaces(
  workspaces: readonly TaskSearchWorkspace[],
  preferredWorkspaceIds: readonly string[],
): TaskSearchWorkspace[] {
  const byId = new Map(workspaces.map((workspace) => [workspace.id, workspace]));
  const preferred = [...new Set(preferredWorkspaceIds)].flatMap((id) => {
    const workspace = byId.get(id);
    return workspace ? [workspace] : [];
  });
  const picked = new Set(preferred.map(({ id }) => id));
  const rest = workspaces
    .filter(({ id }) => !picked.has(id))
    .toSorted((a, b) => b.joinedAt - a.joinedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return [...preferred, ...rest];
}

type WorkspaceOutcome =
  | { readonly kind: "hits"; readonly hits: readonly WorkspaceTaskHit[] }
  | { readonly kind: "skipped" };

async function withDeadline(
  run: () => Promise<WorkspaceOutcome>,
  timeoutMs: number,
): Promise<WorkspaceOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<WorkspaceOutcome>((resolve) => {
    timer = setTimeout(() => resolve({ kind: "skipped" }), timeoutMs);
  });
  try {
    return await Promise.race([run(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export async function searchAcrossWorkspaces(
  options: SearchAcrossWorkspacesOptions,
): Promise<TaskSearchResponse> {
  const workspaceLimit = options.workspaceLimit ?? TASK_SEARCH_WORKSPACE_LIMIT;
  const timeoutMs = options.timeoutMs ?? TASK_SEARCH_WORKSPACE_TIMEOUT_MS;
  const resultLimit = options.resultLimit ?? TASK_SEARCH_RESULT_LIMIT;
  const ordered = orderTaskSearchWorkspaces(options.workspaces, options.preferredWorkspaceIds);
  const queried = ordered.slice(0, workspaceLimit);
  const input: SearchTasksInput = { query: options.query, limit: resultLimit };

  const outcomes = await Promise.all(
    queried.map((workspace) =>
      withDeadline(async () => {
        try {
          const parsed = searchTasksResultSchema.safeParse(
            await options.searchWorkspace(workspace, input),
          );
          return parsed.success ? { kind: "hits", hits: parsed.data.hits } : { kind: "skipped" };
        } catch {
          // A Workspace that is unavailable or whose membership changed mid-search is skipped; the rest still answer.
          return { kind: "skipped" };
        }
      }, timeoutMs),
    ),
  );

  const members = await options.currentMemberships();
  const hits: Array<WorkspaceTaskHit & { readonly workspaceId: string }> = [];
  outcomes.forEach((outcome, index) => {
    const workspace = queried[index];
    if (!workspace || outcome.kind !== "hits" || !members.has(workspace.id)) return;
    for (const hit of outcome.hits) hits.push({ ...hit, workspaceId: workspace.id });
  });
  hits.sort(
    (a, b) =>
      compareTaskHits(a, b) ||
      (a.workspaceId < b.workspaceId ? -1 : a.workspaceId > b.workspaceId ? 1 : 0),
  );

  const result: TaskSearchHit[] = [];
  for (const { workspaceId, taskId, number, identifier, title, parent } of hits.slice(
    0,
    resultLimit,
  )) {
    result.push({ workspaceId, taskId, number, identifier, title, ...(parent && { parent }) });
  }
  return {
    hits: result,
    incomplete:
      ordered.length > queried.length || outcomes.some((outcome) => outcome.kind === "skipped"),
  };
}
