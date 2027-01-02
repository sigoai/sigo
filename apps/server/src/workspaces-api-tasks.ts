import { WebCors, type AccountService } from "@sigo/accounts/server";
import {
  RESOLVE_TASK_BY_NUMBER_QUERY,
  SEARCH_TASKS_QUERY,
  SEARCH_TASK_LABELS_QUERY,
  TASK_SEARCH_RESULT_LIMIT,
  TASK_SEARCH_WORKSPACE_LIMIT,
  taskLabelSearchQuerySchema,
  workspaceLabelSearchResultSchema,
  parseTaskIdentifier,
  parseTaskSearchRequest,
  resolveTaskByNumberResultSchema,
} from "@sigo/tasks/contract";
import { compareTaskLabelHits, searchAcrossWorkspaces } from "@sigo/tasks/server";
import { findWorkspacesByKeyOrAlias, listMemberWorkspaceRosters } from "@sigo/workspaces/server";

import { bearerAuthRequest, readBearerToken } from "./account-sync-auth.ts";
import type { Database } from "./database.ts";
import { activeStore, type GrantNamespace } from "./workspace-admission.ts";
import type { WorkspaceStore } from "./workspace-store.ts";
import { rateLimitedResponse, WORKSPACES_RATE_LIMIT } from "./workspaces-api-shared.ts";

// Cross-Workspace Task lookups for the Command palette: exact identifier resolution and bounded search,
// both fanned out through each Workspace's `WorkspaceStore`.

export async function handleResolveTaskApi(
  request: Request,
  deps: {
    db: Database;
    grants: GrantNamespace;
    accounts: AccountService;
    workspaceStore: DurableObjectNamespace<WorkspaceStore>;
  },
  cors: WebCors,
): Promise<Response> {
  if (request.method !== "GET") {
    return cors.apply(request, new Response(null, { status: 405 }));
  }
  const { db, accounts, workspaceStore, grants } = deps;
  if (!(await accounts.consumeRateLimit(request, WORKSPACES_RATE_LIMIT))) {
    return rateLimitedResponse(cors, request);
  }
  const token = readBearerToken(request);
  const accountId = token
    ? (await accounts.authenticate(bearerAuthRequest(token)))?.accountId
    : undefined;
  if (!accountId) {
    return cors.apply(
      request,
      Response.json(
        { error: "unauthorized" },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      ),
    );
  }

  const notFound = (): Response =>
    cors.apply(
      request,
      Response.json(
        { error: "not_found" },
        { status: 404, headers: { "Cache-Control": "no-store" } },
      ),
    );

  const url = new URL(request.url);
  const rawIdentifier = url.searchParams.get("identifier");
  if (!rawIdentifier) return notFound();
  const parsed = parseTaskIdentifier(rawIdentifier);
  if (!parsed) return notFound();

  const preferredWorkspaceId = url.searchParams.get("workspaceId") ?? undefined;
  const candidates = await findWorkspacesByKeyOrAlias(
    db,
    accountId,
    parsed.key,
    preferredWorkspaceId,
  );
  if (candidates.length === 0) return notFound();

  for (const candidate of candidates) {
    try {
      const rawJson = await (
        await activeStore(workspaceStore, grants, candidate.id)
      ).queryJson({
        workspaceId: candidate.id,
        accountId,
        type: RESOLVE_TASK_BY_NUMBER_QUERY,
        payloadJson: JSON.stringify({ number: parsed.number }),
        expectedRosterVersion: candidate.rosterVersion,
      });
      const result = resolveTaskByNumberResultSchema.safeParse(JSON.parse(rawJson) as unknown);
      if (result.success && result.data.found) {
        return cors.apply(
          request,
          Response.json(result.data.resolved, {
            status: 200,
            headers: { "Cache-Control": "no-store" },
          }),
        );
      }
    } catch {
      // If membership changed concurrently or the Workspace became unavailable, keep checking other candidates or fall through to NOT_FOUND.
    }
  }

  return notFound();
}

type TaskSearchDependencies = Parameters<typeof handleResolveTaskApi>[1];

async function withTaskSearchAccess(
  request: Request,
  accounts: AccountService,
  cors: WebCors,
  search: (
    accountId: string,
    respond: (value: unknown, status: number) => Response,
  ) => Promise<Response>,
): Promise<Response> {
  if (request.method !== "GET") return cors.apply(request, new Response(null, { status: 405 }));
  if (!(await accounts.consumeRateLimit(request, WORKSPACES_RATE_LIMIT))) {
    return rateLimitedResponse(cors, request);
  }
  const respond = (value: unknown, status: number) =>
    cors.apply(request, Response.json(value, { status, headers: { "Cache-Control": "no-store" } }));
  const token = readBearerToken(request);
  const accountId = token
    ? (await accounts.authenticate(bearerAuthRequest(token)))?.accountId
    : undefined;
  return accountId ? search(accountId, respond) : respond({ error: "unauthorized" }, 401);
}

/**
 * `GET /v1/workspaces/tasks/search?q=<query>&prefer=<id,id>` (SIGO-742): searches Task identifiers, titles and
 * label names in the Workspaces the Account is an active member of, through each Workspace's `WorkspaceStore`, with a
 * bounded fan-out. Returns navigation metadata and the labels that a Task was found by, never a description. A query
 * that is too short is refused before any Workspace is touched.
 */
export function handleSearchTasksApi(
  request: Request,
  { db, accounts, workspaceStore, grants }: TaskSearchDependencies,
  cors: WebCors,
): Promise<Response> {
  return withTaskSearchAccess(request, accounts, cors, async (accountId, respond) => {
    const search = parseTaskSearchRequest(new URL(request.url).searchParams);
    if (!search) return respond({ error: "invalid_request" }, 400);
    const { query, preferredWorkspaceIds } = search;

    const result = await searchAcrossWorkspaces({
      workspaces: await listMemberWorkspaceRosters(db, accountId),
      preferredWorkspaceIds,
      query,
      searchWorkspace: async (workspace, input) =>
        JSON.parse(
          await (
            await activeStore(workspaceStore, grants, workspace.id)
          ).queryJson({
            workspaceId: workspace.id,
            accountId,
            type: SEARCH_TASKS_QUERY,
            payloadJson: JSON.stringify(input),
            expectedRosterVersion: workspace.rosterVersion,
          }),
        ) as unknown,
      currentMemberships: async () =>
        new Set((await listMemberWorkspaceRosters(db, accountId)).map(({ id }) => id)),
    });
    return respond(result, 200);
  });
}

/** Search active label names across the caller's current Workspaces through their individual roster gates. */
export function handleSearchTaskLabelsApi(
  request: Request,
  { db, accounts, workspaceStore, grants }: TaskSearchDependencies,
  cors: WebCors,
): Promise<Response> {
  return withTaskSearchAccess(request, accounts, cors, async (accountId, respond) => {
    const query = taskLabelSearchQuerySchema.safeParse(new URL(request.url).searchParams.get("q"));
    if (!query.success) return respond({ error: "invalid_request" }, 400);
    const workspaces = await listMemberWorkspaceRosters(db, accountId);
    const hits = [];
    for (let start = 0; start < workspaces.length; start += TASK_SEARCH_WORKSPACE_LIMIT) {
      const settled = await Promise.allSettled(
        workspaces.slice(start, start + TASK_SEARCH_WORKSPACE_LIMIT).map(async (workspace) => {
          const raw = await (
            await activeStore(workspaceStore, grants, workspace.id)
          ).queryJson({
            workspaceId: workspace.id,
            accountId,
            type: SEARCH_TASK_LABELS_QUERY,
            payloadJson: JSON.stringify(query.data),
            expectedRosterVersion: workspace.rosterVersion,
          });
          return workspaceLabelSearchResultSchema.parse(JSON.parse(raw) as unknown).map((hit) => ({
            labelId: hit.labelId,
            name: hit.name,
            color: hit.color,
            groupName: hit.groupName,
            openCount: hit.openCount,
            tier: hit.tier,
            score: hit.score,
            workspaceId: workspace.id,
            workspaceName: workspace.name,
          }));
        }),
      );
      for (const response of settled)
        if (response.status === "fulfilled") hits.push(...response.value);
    }
    const current = new Set((await listMemberWorkspaceRosters(db, accountId)).map(({ id }) => id));
    return respond(
      {
        hits: hits
          .filter(({ workspaceId }) => current.has(workspaceId))
          .sort(compareTaskLabelHits)
          .slice(0, TASK_SEARCH_RESULT_LIMIT)
          .map(({ score: _score, tier: _tier, ...hit }) => hit),
      },
      200,
    );
  });
}
