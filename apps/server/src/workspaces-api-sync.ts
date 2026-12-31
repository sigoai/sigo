import { WebCors, type AccountService, type AccountServiceConfig } from "@sigo/accounts/server";
import {
  readOfferedSyncProtocol,
  readServedSyncContractVersion,
  WORKSPACE_SYNC_CONTRACT_HEADER,
  WORKSPACE_SYNC_CONTRACT_VERSION,
  WORKSPACE_SYNC_MISMATCH_CLOSE_CODE,
  WORKSPACE_SYNC_MISMATCH_REASON,
  WORKSPACE_SYNC_PROTOCOL,
  type WorkspaceUpgradeRequired,
} from "@sigo/workspaces/contract";
import { readWorkspaceRosterSnapshot } from "@sigo/workspaces/server";

import {
  bearerAuthRequest,
  isAllowedAccountSyncOrigin,
  readBearerToken,
  readWebSocketCredential,
} from "./account-sync-auth.ts";
import type { Database } from "./database.ts";
import { withWorkspaceRequest, type GrantNamespace } from "./workspace-admission.ts";
import {
  WORKSPACE_STORE_HEADER_ACCOUNT_ID,
  WORKSPACE_STORE_HEADER_CONTRACT_VERSION,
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

const UPGRADE_REQUIRED: WorkspaceUpgradeRequired = {
  type: "upgrade_required",
  requiredVersion: WORKSPACE_SYNC_CONTRACT_VERSION,
};

/**
 * Tells a client whose contract version is not served to update, without opening the `WorkspaceStore`.
 * Browsers fail a handshake that does not select an offered subprotocol and would never see the
 * reason, so the client's own version is echoed back before the socket closes.
 */
function rejectSyncSocket(offeredProtocol: string | undefined): Response {
  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();
  server.send(JSON.stringify(UPGRADE_REQUIRED));
  server.close(WORKSPACE_SYNC_MISMATCH_CLOSE_CODE, WORKSPACE_SYNC_MISMATCH_REASON);
  return new Response(null, {
    status: 101,
    webSocket: client,
    ...(offeredProtocol && { headers: { "Sec-WebSocket-Protocol": offeredProtocol } }),
  });
}

export async function handleWorkspaceSyncApi(
  request: Request,
  route: { readonly workspaceId: string; readonly mode: "ws" | "rpc" },
  deps: {
    grants: GrantNamespace;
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
    const offeredProtocol = readOfferedSyncProtocol(request.headers.get("Sec-WebSocket-Protocol"));
    const token = readWebSocketCredential(request, offeredProtocol ?? WORKSPACE_SYNC_PROTOCOL);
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
    // Checked after membership, so the answer never reveals whether a Workspace exists.
    const contractVersion = readServedSyncContractVersion(offeredProtocol);
    if (contractVersion === undefined) return rejectSyncSocket(offeredProtocol);

    const admitted = await withWorkspaceRequest(
      deps.grants,
      request,
      cors,
      route.workspaceId,
      async (bindingId) => {
        const forwardHeaders = new Headers(request.headers);
        forwardHeaders.set(WORKSPACE_STORE_HEADER_WORKSPACE_ID, route.workspaceId);
        forwardHeaders.set(WORKSPACE_STORE_HEADER_ACCOUNT_ID, accountId);
        forwardHeaders.set(WORKSPACE_STORE_HEADER_ROSTER_VERSION, String(snapshot.rosterVersion));
        forwardHeaders.set(WORKSPACE_STORE_HEADER_CONTRACT_VERSION, String(contractVersion));
        return workspaceStore
          .getByName(bindingId)
          .fetch(new Request(request, { headers: forwardHeaders }));
      },
      contractVersion,
    );
    return admitted.status === 426 ? rejectSyncSocket(offeredProtocol) : admitted;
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
    if (
      snapshot?.paused?.some((m) => m.accountId === accountId) &&
      request.headers.get(WORKSPACE_SYNC_CONTRACT_HEADER) ===
        String(WORKSPACE_SYNC_CONTRACT_VERSION)
    )
      return cors.apply(
        request,
        rpcErrorResponse("MEMBER_PAUSED", 404, "Workspace access paused."),
      );
    return cors.apply(request, rpcErrorResponse("NOT_FOUND", 404, "Workspace not found."));
  }
  const contractVersion = readServedSyncContractVersion(
    request.headers.get(WORKSPACE_SYNC_CONTRACT_HEADER),
  );
  if (contractVersion === undefined) {
    return cors.apply(
      request,
      Response.json(UPGRADE_REQUIRED, { status: 426, headers: { "Cache-Control": "no-store" } }),
    );
  }

  const admitted = await withWorkspaceRequest(
    deps.grants,
    request,
    cors,
    route.workspaceId,
    async (bindingId) => {
      const forwardHeaders = new Headers(request.headers);
      forwardHeaders.set(WORKSPACE_STORE_HEADER_WORKSPACE_ID, route.workspaceId);
      forwardHeaders.set(WORKSPACE_STORE_HEADER_ACCOUNT_ID, accountId);
      forwardHeaders.set(WORKSPACE_STORE_HEADER_ROSTER_VERSION, String(snapshot.rosterVersion));
      forwardHeaders.set(WORKSPACE_STORE_HEADER_CONTRACT_VERSION, String(contractVersion));
      const response = await workspaceStore
        .getByName(bindingId)
        .fetch(new Request(request, { headers: forwardHeaders }));
      const headers = new Headers(response.headers);
      headers.set("Cache-Control", "no-store");
      return cors.apply(request, new Response(response.body, { status: response.status, headers }));
    },
    contractVersion,
  );
  return admitted.status === 426
    ? cors.apply(
        request,
        Response.json(UPGRADE_REQUIRED, { status: 426, headers: { "Cache-Control": "no-store" } }),
      )
    : admitted;
}
