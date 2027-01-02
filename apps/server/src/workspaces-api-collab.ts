import { WebCors, type AccountService, type AccountServiceConfig } from "@sigo/accounts/server";
import {
  COLLAB_CONTRACT_HEADER,
  COLLAB_CONTRACT_VERSION,
  COLLAB_ROOM_PROTOCOL,
  COLLAB_ROOM_SYNC_MAX_REQUEST_BYTES,
  DOCUMENT_EDIT_REQUEST_MAX_BYTES,
  collabRoomSyncRequestSchema,
  collabRevisionNameSchema,
  descriptionConversionRequestSchema,
  formatCollabRoomObjectName,
  parseCollabRoomId,
  saveDocumentEditInputSchema,
  type CollabRoomRouteMatch,
} from "@sigo/collab/schema";
import { readWorkspaceRosterSnapshot } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  bearerAuthRequest,
  isAllowedAccountSyncOrigin,
  readBearerToken,
  readWebSocketCredential,
} from "./account-sync-auth.ts";
import type { CollabRoom } from "./collab-room.ts";
import type { Database } from "./database.ts";
import { readBoundedJsonBody } from "./request-body.ts";
import { withWorkspaceRequest, type GrantNamespace } from "./workspace-admission.ts";
import type { WorkspaceStore } from "./workspace-store.ts";
import {
  rateLimitedResponse,
  rpcErrorResponse,
  WORKSPACES_RATE_LIMIT,
} from "./workspaces-api-shared.ts";

// Collab room routes: hibernating WebSocket admission for the editor, plus HTTP document edit reads/writes
// and revision list/restore. Membership is checked in D1 before any `CollabRoom` DO is instantiated.

// Recognize the retired address only to reject an installed editor at the WebSocket boundary.
const retiredRoomAddress = z.templateLiteral(["project-brief:", z.uuid()]);

function closeRetiredRoom(request: Request): Response {
  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();
  server.close(
    4404,
    "This text can no longer sync. Copy your draft first. Update Sigo, then save it as a Document.",
  );
  const offered = request.headers.get("Sec-WebSocket-Protocol")?.split(",");
  const headers = new Headers();
  if (offered?.some((protocol) => protocol.trim() === COLLAB_ROOM_PROTOCOL)) {
    headers.set("Sec-WebSocket-Protocol", COLLAB_ROOM_PROTOCOL);
  }
  return new Response(null, { status: 101, webSocket: client, headers });
}

const revisionCursor = z
  .string()
  .regex(/^[1-9]\d*$/)
  .transform(Number)
  .pipe(z.int())
  .optional();

// Legacy collaboration is admitted only on the proven original binding by withWorkspaceRequest.
function checkContract(request: Request, socket: boolean, revision = false): Response | null {
  const params = new URL(request.url).searchParams;
  const versions = socket
    ? params.getAll("collabContract")
    : [request.headers.get(COLLAB_CONTRACT_HEADER)];
  const current = versions.length === 1 && versions[0] === String(COLLAB_CONTRACT_VERSION);
  const stamped =
    params.has("recoveryGeneration") || request.headers.has("x-sigo-recovery-generation");
  const legacy = !stamped && versions.length <= 1 && (versions[0] == null || versions[0] === "1");
  if ((current && stamped) || (legacy && (!revision || versions[0] === "1"))) return null;
  return Response.json(
    { type: "upgrade_required", requiredVersion: COLLAB_CONTRACT_VERSION },
    { status: 426, headers: { "Cache-Control": "no-store" } },
  );
}

export async function handleCollabRoomApi(
  request: Request,
  route: CollabRoomRouteMatch,
  deps: {
    grants: GrantNamespace;
    db: Database;
    accounts: AccountService;
    config: AccountServiceConfig;
    workspaceStore: DurableObjectNamespace<WorkspaceStore>;
    collabRooms: DurableObjectNamespace<CollabRoom>;
  },
  cors: WebCors,
): Promise<Response> {
  const { db, accounts, config, workspaceStore, collabRooms } = deps;
  const parsedRoom = parseCollabRoomId(route.roomId);
  if (route.mode === "ws") {
    if (!parsedRoom && !retiredRoomAddress.safeParse(route.roomId).success) {
      return new Response(null, { status: 404 });
    }
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response(null, { status: 426 });
    }
    if (!isAllowedAccountSyncOrigin(config.webOrigin, request.headers.get("Origin"))) {
      return new Response(null, { status: 403 });
    }
    const token = readWebSocketCredential(request, COLLAB_ROOM_PROTOCOL);
    if (!token) return new Response(null, { status: 401 });
    const accountId = (await accounts.authenticate(bearerAuthRequest(token)))?.accountId;
    if (!accountId) return new Response(null, { status: 401 });

    // Pre-check D1 existence & active membership BEFORE instantiating any DO so forged workspaceIds
    // never allocate Durable Object SQLite storage (SIGO-647 #15, SIGO-651).
    const snapshot = await readWorkspaceRosterSnapshot(db, route.workspaceId);
    if (
      !snapshot ||
      snapshot.deletedAt !== null ||
      !snapshot.members.some((member) => member.accountId === accountId)
    ) {
      return new Response(null, { status: 404 });
    }

    const claimed = new URL(request.url).searchParams.getAll("accountId");
    if (claimed.length > 1 || (claimed.length === 1 && claimed[0] !== accountId))
      return new Response(null, { status: 403 });
    const incompatible = checkContract(request, true);
    if (incompatible) return incompatible;
    return withWorkspaceRequest(
      deps.grants,
      request,
      cors,
      route.workspaceId,
      async (bindingId) => {
        if (!parsedRoom) return closeRetiredRoom(request);
        // ADR-0060: CollabRoom still verifies the Account session and asks WorkspaceStore for role & body state.
        return collabRooms
          .getByName(formatCollabRoomObjectName(bindingId, route.roomId))
          .fetch(request);
      },
    );
  }

  if (!parsedRoom) return cors.apply(request, new Response(null, { status: 404 }));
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

  // Pre-check D1 existence & active membership before touching WorkspaceStore / CollabRoom DOs.
  const snapshot = await readWorkspaceRosterSnapshot(db, route.workspaceId);
  if (
    !snapshot ||
    snapshot.deletedAt !== null ||
    !snapshot.members.some((member) => member.accountId === accountId)
  ) {
    return cors.apply(request, rpcErrorResponse("NOT_FOUND", 404, "Room not found."));
  }

  const incompatible = checkContract(request, false, route.mode.includes("revision"));
  if (incompatible) return cors.apply(request, incompatible);
  return withWorkspaceRequest(deps.grants, request, cors, route.workspaceId, async (bindingId) => {
    const objectName = formatCollabRoomObjectName(bindingId, route.roomId);
    const store = workspaceStore.getByName(bindingId);
    const admission = await store.getCollabAdmission(
      route.workspaceId,
      accountId,
      parsedRoom.entityType,
      parsedRoom.entityId,
      parsedRoom.bodyKind,
    );
    if (!admission.allowed) {
      return cors.apply(request, rpcErrorResponse("NOT_FOUND", 404, "Room not found."));
    }

    if (route.mode === "document" && parsedRoom.entityType === "document") {
      const room = collabRooms.getByName(objectName);
      const respond = (value: unknown, status: number) =>
        cors.apply(
          request,
          Response.json(value, { status, headers: { "Cache-Control": "no-store" } }),
        );
      if (request.method === "GET") {
        const snapshot = await room.readDocumentEdit(accountId);
        return snapshot ? respond(snapshot, 200) : respond({ error: "not_found" }, 404);
      }
      if (request.method === "POST") {
        if (admission.role === "guest") return respond({ error: "guest_read_only" }, 403);
        const parsed = saveDocumentEditInputSchema.safeParse(
          await readBoundedJsonBody(request, DOCUMENT_EDIT_REQUEST_MAX_BYTES),
        );
        if (!parsed.success) return respond({ error: "invalid_edit" }, 400);
        const result = await room.saveDocumentEdit(accountId, parsed.data);
        if (result.kind === "saved") return respond(result, 200);
        if (result.kind === "conflict") return respond(result, 409);
        const statuses = {
          not_found: 404,
          read_only: 403,
          invalid_edit: 400,
          size_limit_exceeded: 413,
        };
        return respond(result, statuses[result.code]);
      }
    }

    if (
      route.mode === "description-conversion" &&
      parsedRoom.entityType === "task" &&
      request.method === "POST"
    ) {
      const respond = (value: unknown, status: number) =>
        cors.apply(
          request,
          Response.json(value, { status, headers: { "Cache-Control": "no-store" } }),
        );
      if (admission.role === "guest") {
        return respond(
          {
            kind: "rejected",
            code: "guest_read_only",
            message: "Guests have read-only access.",
          },
          403,
        );
      }
      const parsed = descriptionConversionRequestSchema.safeParse(
        await readBoundedJsonBody(request, 2048),
      );
      if (!parsed.success)
        return respond(
          {
            kind: "rejected",
            code: "invalid_request",
            message: "Invalid description conversion.",
          },
          400,
        );
      const result = await collabRooms
        .getByName(objectName)
        .changeTaskDescriptionConversion(accountId, parsed.data);
      return respond(result, 200);
    }

    if (route.mode === "sync" && request.method === "POST") {
      const respond = (value: unknown, status: number) =>
        cors.apply(
          request,
          Response.json(value, { status, headers: { "Cache-Control": "no-store" } }),
        );
      const parsed = collabRoomSyncRequestSchema.safeParse(
        await readBoundedJsonBody(request, COLLAB_ROOM_SYNC_MAX_REQUEST_BYTES),
      );
      if (!parsed.success) {
        return respond({ error: "invalid_request", message: "Invalid offline sync request." }, 400);
      }
      const result = await collabRooms
        .getByName(objectName)
        .syncOfflineState(accountId, parsed.data);
      if (result.ok) {
        return respond(result.response, 200);
      }
      const statuses = {
        not_found: 404,
        read_only: 403,
        invalid_request: 400,
        size_limit_exceeded: 413,
        write_unavailable: 503,
      };
      return respond({ error: result.code, message: result.message }, statuses[result.code]);
    }

    if (
      route.mode !== "list_revisions" &&
      route.mode !== "get_revision" &&
      route.mode !== "name_revision" &&
      route.mode !== "restore_revision"
    ) {
      return cors.apply(request, new Response(null, { status: 405 }));
    }

    if (route.mode === "list_revisions" && request.method === "GET") {
      const before = revisionCursor.safeParse(
        new URL(request.url).searchParams.get("before") ?? undefined,
      );
      if (!before.success) {
        return cors.apply(
          request,
          Response.json(
            { error: "invalid_cursor", message: "Use a positive revision number." },
            { status: 400 },
          ),
        );
      }
      const page = await store.listCollabRevisions(route.workspaceId, route.roomId, before.data);
      return cors.apply(request, Response.json(page, { headers: { "Cache-Control": "no-store" } }));
    }

    if (route.mode === "get_revision" && request.method === "GET") {
      const revision = await store.getCollabRevision(
        route.workspaceId,
        route.revisionId,
        route.roomId,
      );
      if (!revision) {
        return cors.apply(request, rpcErrorResponse("NOT_FOUND", 404, "Revision not found."));
      }
      return cors.apply(
        request,
        Response.json({ revision }, { headers: { "Cache-Control": "no-store" } }),
      );
    }

    if (
      (route.mode === "name_revision" || route.mode === "restore_revision") &&
      request.method === "POST"
    ) {
      if (admission.role === "guest") {
        return cors.apply(
          request,
          Response.json(
            { error: "guest_read_only", message: "Guests have read-only access." },
            { status: 403, headers: { "Cache-Control": "no-store" } },
          ),
        );
      }
      if (route.mode === "name_revision") {
        const parsed = z
          .object({ name: collabRevisionNameSchema })
          .safeParse(await readBoundedJsonBody(request, 4096));
        if (!parsed.success)
          return cors.apply(
            request,
            Response.json(
              { error: "invalid_request", message: "Use up to 80 characters." },
              { status: 400 },
            ),
          );
        const revision = await collabRooms
          .getByName(objectName)
          .nameRevision(
            route.revisionId === "now" ? null : route.revisionId,
            parsed.data.name || null,
          );
        if (!revision)
          return cors.apply(request, rpcErrorResponse("NOT_FOUND", 404, "Revision not found."));
        return cors.apply(
          request,
          Response.json({ revision }, { headers: { "Cache-Control": "no-store" } }),
        );
      }
      const restored = await collabRooms.getByName(objectName).restoreRevision({
        revisionId: route.revisionId,
        actorAccountId: accountId,
        ...(admission.displayName !== undefined && { actorName: admission.displayName }),
      });
      if (!restored.ok) {
        const status = {
          not_found: 404,
          size_limit_exceeded: 413,
          invalid_room: 400,
          write_unavailable: 503,
        }[restored.code];
        return cors.apply(
          request,
          Response.json(
            { error: restored.code, message: restored.message },
            { status, headers: { "Cache-Control": "no-store" } },
          ),
        );
      }
      return cors.apply(
        request,
        Response.json(
          { revision: restored.revision, undoRevisionId: restored.undoRevisionId },
          { headers: { "Cache-Control": "no-store" } },
        ),
      );
    }

    return cors.apply(request, new Response(null, { status: 405 }));
  });
}
