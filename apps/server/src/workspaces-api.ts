import { DESKTOP_WORKBENCH_ORIGIN } from "@sigo/accounts/contract";
import {
  accountAcceptsRegistration,
  readAccountProfiles,
  readAccountProfilesByEmails,
  WebCors,
  type AccountService,
  type AccountServiceConfig,
  type RateLimitRule,
} from "@sigo/accounts/server";
import {
  DOCUMENT_EDIT_REQUEST_MAX_BYTES,
  COLLAB_ATTACHMENT_MAX_BYTES,
  COLLAB_ROOM_PROTOCOL,
  formatCollabRoomObjectName,
  isAllowedCollabAttachmentMimeType,
  parseCollabRoomId,
  readCollabRoomRoute,
  saveDocumentEditInputSchema,
  readWorkspaceAttachmentRoute,
  workspaceAttachmentPath,
  workspaceAttachmentR2Key,
  type CollabRoomRouteMatch,
  type WorkspaceAttachmentRouteMatch,
} from "@sigo/collab/schema";
import { renderWorkspaceInvitationEmail, type EmailSender } from "@sigo/notifications/email";
import { sendAccountPush } from "@sigo/notifications/gateway";
import {
  RESOLVE_TASK_BY_NUMBER_QUERY,
  SEARCH_TASKS_QUERY,
  TASKS_RESOLVE_PATH,
  TASKS_SEARCH_PATH,
  parseTaskSearchRequest,
  parseTaskIdentifier,
  resolveTaskByNumberResultSchema,
} from "@sigo/tasks/contract";
import { searchAcrossWorkspaces } from "@sigo/tasks/server";
import {
  parseProjectLinkReference,
  PROJECTS_RESOLVE_PATH,
  readWorkspaceSyncRoute,
  RESOLVE_PROJECT_LINK_QUERY,
  resolvedProjectLinkSchema,
  WORKSPACE_SYNC_PROTOCOL,
  workspaceKeySchema,
} from "@sigo/workspaces/contract";
import {
  findWorkspacesByKeyOrAlias,
  handleWorkspacesRequest,
  listMemberWorkspaceRosters,
  readWorkspaceRosterSnapshot,
  type SendInvitationEmail,
  type SendWorkspaceInvitationPush,
  type SendWorkspaceTransferPush,
  type WorkspaceEntitlement,
} from "@sigo/workspaces/server";

import type { CollabRoom } from "./collab-room.ts";
import type { Database } from "./database.ts";
import {
  authenticateWorkspaceToken,
  isAllowedWorkspaceOrigin,
  readBearerToken,
  readWebSocketCredential,
} from "./workspace-auth.ts";
import {
  createWorkspaceStorePort,
  WORKSPACE_STORE_HEADER_ACCOUNT_ID,
  WORKSPACE_STORE_HEADER_ROSTER_VERSION,
  WORKSPACE_STORE_HEADER_WORKSPACE_ID,
  type WorkspaceStore,
} from "./workspace-store.ts";

// Mounts the contract-first Workspace API (ADR-0044) and `WorkspaceStore` sync routes (ADR-0059) under `/v1/workspaces`:
// resolves the Account from the Bearer session or Desktop Account JWT, applies Web CORS and the per-IP rate limit,
// and hands requests to either the Workspace REST oRPC handler or the Workspace's `WorkspaceStore` Durable Object.

export const WORKSPACES_RATE_LIMIT: RateLimitRule = {
  bucket: "workspaces",
  max: 120,
  windowSeconds: 60,
};

const PREFLIGHT = {
  methods: "GET, POST, PUT, DELETE",
  headers: "Authorization, Content-Type, X-Filename",
};

function invitationJoinUrl(config: AccountServiceConfig, token: string): string {
  const url = new URL(
    `/join/${encodeURIComponent(token)}`,
    config.webOrigin ?? config.serviceOrigin,
  );
  url.searchParams.set("service", config.serviceOrigin);
  return url.href;
}

function invitationEmailSender(
  email: EmailSender,
  config: AccountServiceConfig,
): SendInvitationEmail {
  return async ({ to, workspaceName, inviterName, role, token, initiatorAccountId }) => {
    const rendered = renderWorkspaceInvitationEmail({
      workspaceName,
      inviterName,
      roleLabel: role === "guest" ? "Guest" : "Member",
      invitedEmail: to,
      joinUrl: invitationJoinUrl(config, token),
    });
    const delivery = await email.send({
      to,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      initiator: initiatorAccountId,
    });
    return delivery.status;
  };
}

function workspaceInvitationPushSender(
  db: Database,
  config: AccountServiceConfig,
  expoAccessToken: string | undefined,
): SendWorkspaceInvitationPush {
  return async ({
    recipientAccountId,
    workspaceId,
    workspaceName,
    inviterName,
    role,
    invitationId,
  }) => {
    const roleLabel = role === "guest" ? "Guest" : "Member";
    await sendAccountPush(
      { db, expoAccessToken },
      {
        accountId: recipientAccountId,
        title: workspaceName,
        body: `${inviterName} invited you to join ${workspaceName} as a ${roleLabel}`,
        data: {
          kind: "workspace_invitation",
          service: config.serviceOrigin,
          workspaceId,
          workspaceName,
          invitationId,
        },
        collapseId: `workspace-inv-${invitationId}`,
      },
    );
  };
}

function workspaceTransferPushSender(
  db: Database,
  config: AccountServiceConfig,
  expoAccessToken: string | undefined,
): SendWorkspaceTransferPush {
  return async ({ recipientAccountId, workspaceId, workspaceName, fromName, transferId }) => {
    await sendAccountPush(
      { db, expoAccessToken },
      {
        accountId: recipientAccountId,
        title: workspaceName,
        body: `${fromName} wants you to own ${workspaceName}`,
        data: {
          kind: "workspace_transfer",
          service: config.serviceOrigin,
          workspaceId,
          workspaceName,
          transferId,
        },
        collapseId: `workspace-trf-${transferId}`,
      },
    );
  };
}

function rpcErrorResponse(
  code: "UNAUTHORIZED" | "NOT_FOUND",
  status: 401 | 404,
  message: string,
): Response {
  return Response.json(
    { json: { defined: true, code, status, message } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

async function handleWorkspaceSyncApi(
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
    if (!isAllowedWorkspaceOrigin(config.webOrigin, request.headers.get("Origin"))) {
      return new Response(null, { status: 403 });
    }
    const token = readWebSocketCredential(request, WORKSPACE_SYNC_PROTOCOL);
    if (!token) return new Response(null, { status: 401 });
    const accountId = await authenticateWorkspaceToken(accounts, token);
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
    return Response.json(
      { error: "rate_limited" },
      {
        status: 429,
        headers: { ...cors.headers(request), "Cache-Control": "no-store", "Retry-After": "60" },
      },
    );
  }
  const token = readBearerToken(request);
  const accountId = token ? await authenticateWorkspaceToken(accounts, token) : undefined;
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

async function handleResolveTaskApi(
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
    return Response.json(
      { error: "rate_limited" },
      {
        status: 429,
        headers: { ...cors.headers(request), "Cache-Control": "no-store", "Retry-After": "60" },
      },
    );
  }
  const token = readBearerToken(request);
  const accountId = token ? await authenticateWorkspaceToken(accounts, token) : undefined;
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
async function handleSearchTasksApi(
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
    return Response.json(
      { error: "rate_limited" },
      {
        status: 429,
        headers: { ...cors.headers(request), "Cache-Control": "no-store", "Retry-After": "60" },
      },
    );
  }
  const token = readBearerToken(request);
  const accountId = token ? await authenticateWorkspaceToken(accounts, token) : undefined;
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

async function handleResolveProjectApi(
  request: Request,
  deps: {
    db: Database;
    accounts: AccountService;
    workspaceStore: DurableObjectNamespace<WorkspaceStore>;
  },
  cors: WebCors,
): Promise<Response> {
  const respond = (body: unknown, status: number, headers?: Record<string, string>) =>
    cors.apply(
      request,
      Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } }),
    );
  if (request.method !== "GET") return respond({ error: "method_not_allowed" }, 405);
  const { db, accounts, workspaceStore } = deps;
  if (!(await accounts.consumeRateLimit(request, WORKSPACES_RATE_LIMIT))) {
    return respond({ error: "rate_limited" }, 429, { "Retry-After": "60" });
  }
  const token = readBearerToken(request);
  const accountId = token ? await authenticateWorkspaceToken(accounts, token) : undefined;
  if (!accountId) return respond({ error: "unauthorized" }, 401);

  const { searchParams } = new URL(request.url);
  const key = workspaceKeySchema.safeParse(searchParams.get("key")?.toUpperCase());
  const lookup = parseProjectLinkReference(searchParams.get("project") ?? "");
  if (!key.success || !lookup) return respond({ error: "not_found" }, 404);

  const candidates = await findWorkspacesByKeyOrAlias(db, accountId, key.data);
  for (const candidate of candidates) {
    try {
      const rawJson = await workspaceStore.getByName(candidate.id).queryJson({
        workspaceId: candidate.id,
        accountId,
        type: RESOLVE_PROJECT_LINK_QUERY,
        payloadJson: JSON.stringify(lookup),
        expectedRosterVersion: candidate.rosterVersion,
      });
      const reference: unknown = JSON.parse(rawJson);
      if (reference === null) continue;
      const match = resolvedProjectLinkSchema.parse({ workspaceId: candidate.id, reference });
      return respond(match, 200);
    } catch {
      return respond({ error: "unavailable" }, 503);
    }
  }
  return respond({ error: "not_found" }, 404);
}

async function readDocumentEditBody(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  let length = 0;
  const parts: string[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > DOCUMENT_EDIT_REQUEST_MAX_BYTES) {
        await reader.cancel();
        return;
      }
      parts.push(decoder.decode(value, { stream: true }));
    }
    parts.push(decoder.decode());
    return JSON.parse(parts.join(""));
  } catch {
    await reader.cancel().catch(() => undefined);
    return undefined;
  } finally {
    reader.releaseLock();
  }
}

async function handleCollabRoomApi(
  request: Request,
  route: CollabRoomRouteMatch,
  deps: {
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
  if (!parsedRoom) {
    return route.mode === "ws"
      ? new Response(null, { status: 404 })
      : cors.apply(request, new Response(null, { status: 404 }));
  }

  const objectName = formatCollabRoomObjectName(route.workspaceId, route.roomId);

  if (route.mode === "ws") {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response(null, { status: 426 });
    }
    if (!isAllowedWorkspaceOrigin(config.webOrigin, request.headers.get("Origin"))) {
      return new Response(null, { status: 403 });
    }
    const token = readWebSocketCredential(request, COLLAB_ROOM_PROTOCOL);
    if (!token) return new Response(null, { status: 401 });
    const accountId = await authenticateWorkspaceToken(accounts, token);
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

    // ADR-0060: CollabRoom still verifies the Account session itself and asks WorkspaceStore for role & body state.
    return collabRooms.getByName(objectName).fetch(request);
  }

  if (!(await accounts.consumeRateLimit(request, WORKSPACES_RATE_LIMIT))) {
    return Response.json(
      { error: "rate_limited" },
      {
        status: 429,
        headers: { ...cors.headers(request), "Cache-Control": "no-store", "Retry-After": "60" },
      },
    );
  }

  const token = readBearerToken(request);
  const accountId = token ? await authenticateWorkspaceToken(accounts, token) : undefined;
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

  const store = workspaceStore.getByName(route.workspaceId);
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
      const parsed = saveDocumentEditInputSchema.safeParse(await readDocumentEditBody(request));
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

  if (parsedRoom.entityType === "document") {
    return cors.apply(request, new Response(null, { status: 405 }));
  }

  if (route.mode === "list_revisions" && request.method === "GET") {
    const revisions = await store.listCollabRevisions(route.workspaceId, route.roomId);
    return cors.apply(
      request,
      Response.json({ revisions }, { headers: { "Cache-Control": "no-store" } }),
    );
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

  if (route.mode === "restore_revision" && request.method === "POST") {
    if (admission.role === "guest") {
      return cors.apply(
        request,
        Response.json(
          { error: "guest_read_only", message: "Guests have read-only access." },
          { status: 403, headers: { "Cache-Control": "no-store" } },
        ),
      );
    }
    const restored = await collabRooms.getByName(objectName).restoreRevision({
      revisionId: route.revisionId,
      actorAccountId: accountId,
      ...(admission.displayName !== undefined && { actorName: admission.displayName }),
    });
    if (!restored.ok) {
      const status =
        restored.code === "not_found" ? 404 : restored.code === "size_limit_exceeded" ? 413 : 400;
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
        { revision: restored.revision, markdown: restored.markdown },
        { headers: { "Cache-Control": "no-store" } },
      ),
    );
  }

  return cors.apply(request, new Response(null, { status: 405 }));
}

function sanitizeAttachmentFilename(raw: string | null | undefined, contentType: string): string {
  const trimmed = (raw ?? "").trim();
  let decoded = trimmed;
  if (trimmed.length > 0) {
    try {
      decoded = decodeURIComponent(trimmed);
    } catch {
      decoded = trimmed;
    }
  }
  const base = decoded
    .replace(/^.*[\\/]/, "")
    .replace(/[\r\n\0]/g, "")
    .trim();
  if (base.length > 0) return base.slice(0, 128);
  const ext = (contentType.split("/")[1] ?? "png").replace(/[^a-z0-9]/gi, "").toLowerCase();
  return `image.${ext || "png"}`;
}

async function readAttachmentUploadBody(request: Request): Promise<
  | {
      readonly ok: true;
      readonly bytes: Uint8Array;
      readonly contentType: string;
      readonly filename: string;
    }
  | {
      readonly ok: false;
      readonly status: 400 | 413;
      readonly error: string;
      readonly message: string;
    }
> {
  const headerContentType = (request.headers.get("Content-Type") ?? "").trim();
  const normalizedHeaderType = (headerContentType.split(";")[0] ?? "").trim().toLowerCase();

  if (normalizedHeaderType === "multipart/form-data") {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return {
        ok: false,
        status: 400,
        error: "invalid_attachment",
        message: "Malformed multipart attachment upload.",
      };
    }
    const entry = form.get("file");
    if (!entry || typeof entry === "string") {
      return {
        ok: false,
        status: 400,
        error: "invalid_attachment",
        message: "Attachment file is required.",
      };
    }
    const fileBlob = entry as Blob & { readonly name?: string };
    const mime = (fileBlob.type.split(";")[0] ?? "").trim().toLowerCase();
    if (!isAllowedCollabAttachmentMimeType(mime)) {
      return {
        ok: false,
        status: 400,
        error: "unsupported_media_type",
        message: "Only PNG, JPEG, GIF, WebP, and AVIF images are supported.",
      };
    }
    if (fileBlob.size === 0) {
      return {
        ok: false,
        status: 400,
        error: "invalid_attachment",
        message: "Attachment file is empty.",
      };
    }
    if (fileBlob.size > COLLAB_ATTACHMENT_MAX_BYTES) {
      return {
        ok: false,
        status: 413,
        error: "attachment_too_large",
        message: "Image attachment exceeds the 10 MB limit.",
      };
    }
    const bytes = new Uint8Array(await fileBlob.arrayBuffer());
    return {
      ok: true,
      bytes,
      contentType: mime,
      filename: sanitizeAttachmentFilename(
        fileBlob.name || request.headers.get("X-Filename"),
        mime,
      ),
    };
  }

  if (!isAllowedCollabAttachmentMimeType(normalizedHeaderType)) {
    return {
      ok: false,
      status: 400,
      error: "unsupported_media_type",
      message: "Only PNG, JPEG, GIF, WebP, and AVIF images are supported.",
    };
  }

  const contentLength = Number.parseInt(request.headers.get("Content-Length") ?? "", 10);
  if (Number.isFinite(contentLength) && contentLength > COLLAB_ATTACHMENT_MAX_BYTES) {
    return {
      ok: false,
      status: 413,
      error: "attachment_too_large",
      message: "Image attachment exceeds the 10 MB limit.",
    };
  }

  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength === 0) {
    return {
      ok: false,
      status: 400,
      error: "invalid_attachment",
      message: "Attachment body is empty.",
    };
  }
  if (bytes.byteLength > COLLAB_ATTACHMENT_MAX_BYTES) {
    return {
      ok: false,
      status: 413,
      error: "attachment_too_large",
      message: "Image attachment exceeds the 10 MB limit.",
    };
  }

  return {
    ok: true,
    bytes,
    contentType: normalizedHeaderType,
    filename: sanitizeAttachmentFilename(request.headers.get("X-Filename"), normalizedHeaderType),
  };
}

async function handleWorkspaceAttachmentApi(
  request: Request,
  route: WorkspaceAttachmentRouteMatch,
  deps: {
    db: Database;
    accounts: AccountService;
    cloudStorage: R2Bucket;
  },
  cors: WebCors,
): Promise<Response> {
  const { db, accounts, cloudStorage } = deps;

  if (!(await accounts.consumeRateLimit(request, WORKSPACES_RATE_LIMIT))) {
    return Response.json(
      { error: "rate_limited" },
      {
        status: 429,
        headers: { ...cors.headers(request), "Cache-Control": "no-store", "Retry-After": "60" },
      },
    );
  }

  const token = readBearerToken(request);
  const accountId = token ? await authenticateWorkspaceToken(accounts, token) : undefined;
  if (!accountId) {
    return cors.apply(request, rpcErrorResponse("UNAUTHORIZED", 401, "session_required"));
  }

  const snapshot = await readWorkspaceRosterSnapshot(db, route.workspaceId);
  const member =
    snapshot && snapshot.deletedAt === null
      ? snapshot.members.find((entry) => entry.accountId === accountId)
      : undefined;
  if (!member) {
    // Non-members and deleted/nonexistent Workspaces get the exact same 404 (ADR-0044 / ADR-0060).
    return cors.apply(request, rpcErrorResponse("NOT_FOUND", 404, "Workspace not found."));
  }

  if (route.mode === "upload" && request.method === "POST") {
    if (member.role === "guest") {
      return cors.apply(
        request,
        Response.json(
          { error: "guest_read_only", message: "Guests have read-only access." },
          { status: 403, headers: { "Cache-Control": "no-store" } },
        ),
      );
    }

    const parsed = await readAttachmentUploadBody(request);
    if (!parsed.ok) {
      return cors.apply(
        request,
        Response.json(
          { error: parsed.error, message: parsed.message },
          { status: parsed.status, headers: { "Cache-Control": "no-store" } },
        ),
      );
    }

    const attachmentId = crypto.randomUUID();
    const r2Key = workspaceAttachmentR2Key(route.workspaceId, attachmentId);
    await cloudStorage.put(r2Key, parsed.bytes, {
      httpMetadata: { contentType: parsed.contentType },
      customMetadata: {
        filename: parsed.filename,
        uploadedBy: accountId,
      },
    });

    return cors.apply(
      request,
      Response.json(
        {
          id: attachmentId,
          workspaceId: route.workspaceId,
          url: workspaceAttachmentPath(route.workspaceId, attachmentId),
          contentType: parsed.contentType,
          byteLength: parsed.bytes.byteLength,
          filename: parsed.filename,
        },
        { status: 201, headers: { "Cache-Control": "no-store" } },
      ),
    );
  }

  if (route.mode === "get" && request.method === "GET") {
    const r2Key = workspaceAttachmentR2Key(route.workspaceId, route.attachmentId);
    const object = await cloudStorage.get(r2Key);
    if (!object) {
      return cors.apply(request, rpcErrorResponse("NOT_FOUND", 404, "Attachment not found."));
    }
    const headers = new Headers();
    headers.set("Content-Type", object.httpMetadata?.contentType ?? "application/octet-stream");
    headers.set("Cache-Control", "private, max-age=3600");
    headers.set("X-Content-Type-Options", "nosniff");
    return cors.apply(request, new Response(object.body, { status: 200, headers }));
  }

  return cors.apply(request, new Response(null, { status: 405 }));
}

export async function handleWorkspacesApi(
  request: Request,
  deps: {
    db: Database;
    accounts: AccountService;
    config: AccountServiceConfig;
    entitlement: WorkspaceEntitlement;
    email: EmailSender;
    workspaceStore: DurableObjectNamespace<WorkspaceStore>;
    collabRooms: DurableObjectNamespace<CollabRoom>;
    cloudStorage: R2Bucket;
    expoAccessToken?: string | undefined;
  },
): Promise<Response> {
  const {
    db,
    accounts,
    config,
    entitlement,
    email,
    workspaceStore,
    collabRooms,
    cloudStorage,
    expoAccessToken,
  } = deps;
  // The secure Desktop renderer connects directly to WorkspaceStore using its scoped Account token.
  const corsOrigin =
    request.headers.get("Origin") === DESKTOP_WORKBENCH_ORIGIN
      ? DESKTOP_WORKBENCH_ORIGIN
      : config.webOrigin;
  const cors = new WebCors(corsOrigin);
  if (request.method === "OPTIONS") return cors.preflight(request, PREFLIGHT);

  const pathname = new URL(request.url).pathname;
  if (pathname === TASKS_RESOLVE_PATH) {
    return handleResolveTaskApi(request, { db, accounts, workspaceStore }, cors);
  }
  if (pathname === TASKS_SEARCH_PATH) {
    return handleSearchTasksApi(request, { db, accounts, workspaceStore }, cors);
  }

  if (pathname === PROJECTS_RESOLVE_PATH) {
    return handleResolveProjectApi(request, { db, accounts, workspaceStore }, cors);
  }

  const attachmentRoute = readWorkspaceAttachmentRoute(pathname);
  if (attachmentRoute) {
    return handleWorkspaceAttachmentApi(
      request,
      attachmentRoute,
      { db, accounts, cloudStorage },
      cors,
    );
  }

  const roomRoute = readCollabRoomRoute(pathname);
  if (roomRoute) {
    return handleCollabRoomApi(
      request,
      roomRoute,
      { db, accounts, config, workspaceStore, collabRooms },
      cors,
    );
  }

  const syncRoute = readWorkspaceSyncRoute(pathname);
  if (syncRoute) {
    return handleWorkspaceSyncApi(
      request,
      syncRoute,
      { db, accounts, config, workspaceStore },
      cors,
    );
  }

  if (!(await accounts.consumeRateLimit(request, WORKSPACES_RATE_LIMIT))) {
    return Response.json(
      { error: "rate_limited" },
      {
        status: 429,
        headers: { ...cors.headers(request), "Cache-Control": "no-store", "Retry-After": "60" },
      },
    );
  }
  const response =
    (await handleWorkspacesRequest(request, {
      db,
      accountId: await accounts.authenticate(request),
      entitlement,
      memberProfiles: (accountIds) => readAccountProfiles(db, accountIds),
      memberProfilesByEmails: (emails) => readAccountProfilesByEmails(db, emails),
      sendInvitationEmail: invitationEmailSender(email, config),
      notifyInvitationPush: workspaceInvitationPushSender(db, config, expoAccessToken),
      notifyTransferPush: workspaceTransferPushSender(db, config, expoAccessToken),
      buildJoinUrl: (token) => invitationJoinUrl(config, token),
      workspaceStore: createWorkspaceStorePort(workspaceStore),
      now: () => Date.now(),
      // Accounts exposes "exists and is not being deleted" under its registration name.
      accountNotDeleting: (accountId) => accountAcceptsRegistration(db, accountId),
    })) ?? new Response(null, { status: 404 });
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  return cors.apply(request, new Response(response.body, { status: response.status, headers }));
}
