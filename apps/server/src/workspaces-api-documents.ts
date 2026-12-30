import { WebCors, type AccountService } from "@sigo/accounts/server";
import { SEARCH_DOCUMENTS_QUERY, parseDocumentSearchRequest } from "@sigo/documents/contract";
import { searchDocumentsAcrossWorkspaces } from "@sigo/documents/server";
import { listMemberWorkspaceRosters } from "@sigo/workspaces/server";

import { bearerAuthRequest, readBearerToken } from "./account-sync-auth.ts";
import type { Database } from "./database.ts";
import { activeStore, type GrantNamespace } from "./workspace-admission.ts";
import type { WorkspaceStore } from "./workspace-store.ts";
import { rateLimitedResponse, WORKSPACES_RATE_LIMIT } from "./workspaces-api-shared.ts";

// Cross-Workspace Document full-text search for the Command palette (ADR-0069, SIGO-797):
// `GET /v1/workspaces/documents/search?q=<query>&prefer=<id,id>` fans out `documents.search`
// across the Account's active Workspaces with per-Workspace deadlines and post-fanout membership recheck.

export async function handleSearchDocumentsApi(
  request: Request,
  deps: {
    db: Database;
    grants: GrantNamespace;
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
  const { db, accounts, workspaceStore, grants } = deps;
  if (!(await accounts.consumeRateLimit(request, WORKSPACES_RATE_LIMIT))) {
    return rateLimitedResponse(cors, request);
  }
  const token = readBearerToken(request);
  const accountId = token
    ? (await accounts.authenticate(bearerAuthRequest(token)))?.accountId
    : undefined;
  if (!accountId) return respond({ error: "unauthorized" }, 401);

  const search = parseDocumentSearchRequest(new URL(request.url).searchParams);
  if (!search) return respond({ error: "invalid_request" }, 400);
  const { query, preferredWorkspaceIds } = search;

  const result = await searchDocumentsAcrossWorkspaces({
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
          type: SEARCH_DOCUMENTS_QUERY,
          payloadJson: JSON.stringify(input),
          expectedRosterVersion: workspace.rosterVersion,
        }),
      ) as unknown,
    currentMemberships: async () =>
      new Set((await listMemberWorkspaceRosters(db, accountId)).map(({ id }) => id)),
  });
  return respond(result, 200);
}
