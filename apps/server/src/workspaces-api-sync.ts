import { WebCors, type AccountService, type AccountServiceConfig } from "@sigo/accounts/server";
import { WORKSPACE_SYNC_PROTOCOL } from "@sigo/workspaces/contract";
import { readWorkspaceRosterSnapshot } from "@sigo/workspaces/server";

import {
  bearerAuthRequest,
  isAllowedAccountSyncOrigin,
  readBearerToken,
  readWebSocketCredential,
} from "./account-sync-auth.ts";
import type { Database } from "./database.ts";
import {
  WORKSPACE_STORE_HEADER_ACCOUNT_ID,
  WORKSPACE_STORE_HEADER_ROSTER_VERSION,
  WORKSPACE_STORE_HEADER_WORKSPACE_ID,
  type WorkspaceStore,
} from "./workspace-store.ts";
import {
  rateLimitedResponse,
  rpcErrorResponse,
  WORKSPACES_RATE_LIMIT,
} from "./workspaces-api-shared.ts";

// Workspace sync routes (ADR-0059): the hibernating WebSocket upgrade and the HTTP oRPC fallback both
// delegate to the Workspace's `WorkspaceStore` Durable Object after membership is checked in D1.

export async function handleWorkspaceSyncApi(
  request: Request,
  route: { readonly workspaceId: string; readonly mode: "ws" | "rpc" },
  deps: {
    db: Database;
    accounts: AccountService;
    config: AccountServiceConfig;
    workspaceStore: DurableObjectNamespace<WorkspaceStore>;
  },
  cors: WebCors,
): Promise<Response> {
  const { db, accounts, config, workspaceStore } = deps;

  if (route.mode === "ws") {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response(null, { status: 426 });
    }
    if (!isAllowedAccountSyncOrigin(config.webOrigin, request.headers.get("Origin"))) {
      return new Response(null, { status: 403 });
    }
    const token = readWebSocketCredential(request, WORKSPACE_SYNC_PROTOCOL);
    if (!token) return new Response(null, { status: 401 });
    const accountId = (await accounts.authenticate(bearerAuthRequest(token)))?.accountId;
    if (!accountId) return new Response(null, { status: 401 });

    // Non-members and deleted/nonexistent Workspaces get the exact same 404 response without instantiating a DO.
    const snapshot = await readWorkspaceRosterSnapshot(db, route.workspaceId);
    if (
      !snapshot ||
      snapshot.deletedAt !== null ||
      !snapshot.members.some((member) => member.accountId === accountId)
    ) {
      return new Response(null, { status: 404 });
    }

    const forwardHeaders = new Headers(request.headers);
    forwardHeaders.set(WORKSPACE_STORE_HEADER_WORKSPACE_ID, route.workspaceId);
    forwardHeaders.set(WORKSPACE_STORE_HEADER_ACCOUNT_ID, accountId);
    forwardHeaders.set(WORKSPACE_STORE_HEADER_ROSTER_VERSION, String(snapshot.rosterVersion));
    return workspaceStore
      .getByName(route.workspaceId)
      .fetch(new Request(request, { headers: forwardHeaders }));
  }

  // HTTP oRPC sync route (`/v1/workspaces/:id/sync/rpc/*`).
  if (!(await accounts.consumeRateLimit(request, WORKSPACES_RATE_LIMIT))) {
    return rateLimitedResponse(cors, request);
  }
  const token = readBearerToken(request);
  const accountId = token
    ? (await accounts.authenticate(bearerAuthRequest(token)))?.accountId
    : undefined;
  if (!accountId) {
    return cors.apply(request, rpcErrorResponse("UNAUTHORIZED", 401, "session_required"));
  }

  const snapshot = await readWorkspaceRosterSnapshot(db, route.workspaceId);
  if (
    !snapshot ||
    snapshot.deletedAt !== null ||
    !snapshot.members.some((member) => member.accountId === accountId)
  ) {
    return cors.apply(request, rpcErrorResponse("NOT_FOUND", 404, "Workspace not found."));
  }

  const forwardHeaders = new Headers(request.headers);
  forwardHeaders.set(WORKSPACE_STORE_HEADER_WORKSPACE_ID, route.workspaceId);
  forwardHeaders.set(WORKSPACE_STORE_HEADER_ACCOUNT_ID, accountId);
  forwardHeaders.set(WORKSPACE_STORE_HEADER_ROSTER_VERSION, String(snapshot.rosterVersion));
  const response = await workspaceStore
    .getByName(route.workspaceId)
    .fetch(new Request(request, { headers: forwardHeaders }));
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  return cors.apply(request, new Response(response.body, { status: response.status, headers }));
}
