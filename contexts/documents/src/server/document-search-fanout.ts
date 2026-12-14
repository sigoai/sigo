import {
  DOCUMENT_SEARCH_RESULT_LIMIT,
  DOCUMENT_SEARCH_WORKSPACE_LIMIT,
  DOCUMENT_SEARCH_WORKSPACE_TIMEOUT_MS,
  compareDocumentHits,
  searchDocumentsResultSchema,
  type DocumentSearchHit,
  type DocumentSearchResponse,
  type SearchDocumentsInput,
  type WorkspaceDocumentHit,
} from "../document-search.ts";

// Bounded cross-Workspace fan-out for Document full-text search (ADR-0069, SIGO-797).
// Mirrors `@sigo/tasks` fan-out: preferred Workspaces first, per-Workspace timeout, skipped/timed-out
// Workspaces mark `incomplete`, and membership is re-checked after the fan-out completes.

/** A Workspace the Account is an active member of, as read before the search. */
export interface DocumentSearchWorkspace {
  readonly id: string;
  readonly rosterVersion: number;
  readonly joinedAt: number;
}

export interface SearchDocumentsAcrossWorkspacesOptions {
  readonly workspaces: readonly DocumentSearchWorkspace[];
  readonly preferredWorkspaceIds: readonly string[];
  readonly query: string;
  readonly searchWorkspace: (
    workspace: DocumentSearchWorkspace,
    input: SearchDocumentsInput,
  ) => Promise<unknown>;
  readonly currentMemberships: () => Promise<ReadonlySet<string>>;
  readonly workspaceLimit?: number | undefined;
  readonly timeoutMs?: number | undefined;
  readonly resultLimit?: number | undefined;
}

/** Workspaces to query, in order: preferred ones as given, then the most recently joined. */
export function orderDocumentSearchWorkspaces(
  workspaces: readonly DocumentSearchWorkspace[],
  preferredWorkspaceIds: readonly string[],
): DocumentSearchWorkspace[] {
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
  | { readonly kind: "hits"; readonly hits: readonly WorkspaceDocumentHit[] }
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

export async function searchDocumentsAcrossWorkspaces(
  options: SearchDocumentsAcrossWorkspacesOptions,
): Promise<DocumentSearchResponse> {
  const workspaceLimit = options.workspaceLimit ?? DOCUMENT_SEARCH_WORKSPACE_LIMIT;
  const timeoutMs = options.timeoutMs ?? DOCUMENT_SEARCH_WORKSPACE_TIMEOUT_MS;
  const resultLimit = options.resultLimit ?? DOCUMENT_SEARCH_RESULT_LIMIT;
  const ordered = orderDocumentSearchWorkspaces(options.workspaces, options.preferredWorkspaceIds);
  const queried = ordered.slice(0, workspaceLimit);
  const input: SearchDocumentsInput = { query: options.query, limit: resultLimit };

  const outcomes = await Promise.all(
    queried.map((workspace) =>
      withDeadline(async () => {
        try {
          const parsed = searchDocumentsResultSchema.safeParse(
            await options.searchWorkspace(workspace, input),
          );
          return parsed.success ? { kind: "hits", hits: parsed.data.hits } : { kind: "skipped" };
        } catch {
          // A Workspace that is unavailable or whose membership changed mid-search is skipped.
          return { kind: "skipped" };
        }
      }, timeoutMs),
    ),
  );

  const members = await options.currentMemberships();
  const hits: DocumentSearchHit[] = [];
  outcomes.forEach((outcome, index) => {
    const workspace = queried[index];
    if (!workspace || outcome.kind !== "hits" || !members.has(workspace.id)) return;
    for (const hit of outcome.hits) hits.push({ ...hit, workspaceId: workspace.id });
  });
  hits.sort(
    (a, b) =>
      compareDocumentHits(a, b) ||
      (a.workspaceId < b.workspaceId ? -1 : a.workspaceId > b.workspaceId ? 1 : 0),
  );

  return {
    hits: hits.slice(0, resultLimit),
    incomplete:
      ordered.length > queried.length || outcomes.some((outcome) => outcome.kind === "skipped"),
  };
}
