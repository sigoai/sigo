import { WebCors, type AccountService } from "@sigo/accounts/server";
import {
  RESOLVE_TASK_BY_NUMBER_QUERY,
  SEARCH_TASKS_QUERY,
  parseTaskIdentifier,
  parseTaskSearchRequest,
  resolveTaskByNumberResultSchema,
} from "@sigo/tasks/contract";
import { searchAcrossWorkspaces } from "@sigo/tasks/server";
import { findWorkspacesByKeyOrAlias, listMemberWorkspaceRosters } from "@sigo/workspaces/server";

import { authenticateAccountSyncToken, readBearerToken } from "./account-sync-auth.ts";
import type { Database } from "./database.ts";
import type { WorkspaceStore } from "./workspace-store.ts";
import { rateLimitedResponse, WORKSPACES_RATE_LIMIT } from "./workspaces-api-shared.ts";

// Cross-Workspace Task lookups for the Command palette: exact identifier resolution and bounded search,
// both fanned out through each Workspace's `WorkspaceStore`.

export async function handleResolveTaskApi(
  request: Request,
  deps: {
    db: Database;
    accounts: AccountService;
    workspaceStore: DurableObjectNamespace<WorkspaceStore>;
  },
  cors: WebCors,
): Promise<Response> {
  if (request.method !== "GET") {
    return cors.apply(request, new Response(null, { status: 405 }));
  }
  const { db, accounts, workspaceStore } = deps;
  if (!(await accounts.consumeRateLimit(request, WORKSPACES_RATE_LIMIT))) {
    return rateLimitedResponse(cors, request);
  }
  const token = readBearerToken(request);
  const accountId = token ? await authenticateAccountSyncToken(accounts, token) : undefined;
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
      const rawJson = await workspaceStore.getByName(candidate.id).queryJson({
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

/**
 * `GET /v1/workspaces/tasks/search?q=<query>&prefer=<id,id>` (SIGO-742): searches Task identifiers and titles in the
 * Workspaces the Account is an active member of, through each Workspace's `WorkspaceStore`, with a bounded fan-out.
 * Returns navigation metadata only. A query that is too short is refused before any Workspace is touched.
 */
export async function handleSearchTasksApi(
  request: Request,
  deps: {
    db: Database;
    accounts: AccountService;
    workspaceStore: DurableObjectNamespace<WorkspaceStore>;
  },
  cors: WebCors,
): Promise<Response> {
  const respond = (value: unknown, status: number) =>
    cors.apply(request, Response.json(value, { status, headers: { "Cache-Control": "no-store" } }));
  if (request.method !== "GET") {
    return cors.apply(request, new Response(null, { status: 405 }));
  }
  const { db, accounts, workspaceStore } = deps;
  if (!(await accounts.consumeRateLimit(request, WORKSPACES_RATE_LIMIT))) {
    return rateLimitedResponse(cors, request);
  }
  const token = readBearerToken(request);
  const accountId = token ? await authenticateAccountSyncToken(accounts, token) : undefined;
  if (!accountId) return respond({ error: "unauthorized" }, 401);

  const search = parseTaskSearchRequest(new URL(request.url).searchParams);
  if (!search) return respond({ error: "invalid_request" }, 400);
  const { query, preferredWorkspaceIds } = search;

  const result = await searchAcrossWorkspaces({
    workspaces: await listMemberWorkspaceRosters(db, accountId),
    preferredWorkspaceIds,
    query,
    searchWorkspace: async (workspace, input) =>
      JSON.parse(
        await workspaceStore.getByName(workspace.id).queryJson({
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
}
