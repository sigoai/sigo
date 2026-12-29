import {
  accountAcceptsRegistration,
  readAccountProfiles,
  readAccountProfilesByEmails,
  WebCors,
  type AccountService,
  type AccountServiceConfig,
} from "@sigo/accounts/server";
import { readCollabRoomRoute, readWorkspaceAttachmentRoute } from "@sigo/collab/schema";
import { DOCUMENTS_SEARCH_PATH } from "@sigo/documents/contract";
import type { EmailSender } from "@sigo/notifications/email";
import {
  TASKS_RESOLVE_PATH,
  TASKS_SEARCH_PATH,
  TASK_LABEL_SEARCH_PATH,
} from "@sigo/tasks/contract";
import { PROJECTS_RESOLVE_PATH, readWorkspaceSyncRoute } from "@sigo/workspaces/contract";
import { handleWorkspacesRequest, type WorkspaceEntitlement } from "@sigo/workspaces/server";

import type { CollabRoom } from "./collab-room.ts";
import { openDatabase, type Database } from "./database.ts";
import { createWorkspaceStorePort, type WorkspaceStore } from "./workspace-store.ts";
import { handleWorkspaceAttachmentApi } from "./workspaces-api-attachments.ts";
import { handleCollabRoomApi } from "./workspaces-api-collab.ts";
import { handleSearchDocumentsApi } from "./workspaces-api-documents.ts";
import { handleResolveProjectApi } from "./workspaces-api-projects.ts";
import {
  invitationEmailSender,
  invitationJoinUrl,
  PREFLIGHT,
  rateLimitedResponse,
  WORKSPACES_RATE_LIMIT,
  workspaceInvitationPushSender,
  workspaceTransferPushSender,
} from "./workspaces-api-shared.ts";
import { handleWorkspaceSyncApi } from "./workspaces-api-sync.ts";
import {
  handleResolveTaskApi,
  handleSearchTaskLabelsApi,
  handleSearchTasksApi,
} from "./workspaces-api-tasks.ts";

// Mounts the contract-first Workspace API (ADR-0044) and `WorkspaceStore` sync routes (ADR-0059) under `/v1/workspaces`:
// resolves the Account from the Bearer session or Desktop Account JWT, applies Web CORS and the per-IP rate limit,
// and hands requests to either the Workspace REST oRPC handler or the Workspace's `WorkspaceStore` Durable Object.

export { WORKSPACES_RATE_LIMIT } from "./workspaces-api-shared.ts";

export async function handleWorkspacesApi(
  request: Request,
  deps: {
    db: Database;
    accounts: AccountService;
    config: AccountServiceConfig;
    entitlement: WorkspaceEntitlement;
    email: EmailSender;
    grants: DurableObjectNamespace<import("./workspace-grants.ts").WorkspaceGrants>;
    workspaceStore: DurableObjectNamespace<WorkspaceStore>;
    collabRooms: DurableObjectNamespace<CollabRoom>;
    cloudStorage: R2Bucket;
    archive?: import("./workspace-files.ts").FileArchive | undefined;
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
  const cors = new WebCors(config.webOrigin);
  if (request.method === "OPTIONS") return cors.preflight(request, PREFLIGHT);

  const pathname = new URL(request.url).pathname;
  if (pathname === TASKS_RESOLVE_PATH) {
    return handleResolveTaskApi(request, { db, accounts, workspaceStore }, cors);
  }
  if (pathname === TASK_LABEL_SEARCH_PATH) {
    return handleSearchTaskLabelsApi(request, { db, accounts, workspaceStore }, cors);
  }
  if (pathname === TASKS_SEARCH_PATH) {
    return handleSearchTasksApi(request, { db, accounts, workspaceStore }, cors);
  }
  if (pathname === DOCUMENTS_SEARCH_PATH) {
    return handleSearchDocumentsApi(request, { db, accounts, workspaceStore }, cors);
  }

  if (pathname === PROJECTS_RESOLVE_PATH) {
    return handleResolveProjectApi(request, { db, accounts, workspaceStore }, cors);
  }

  const attachmentRoute = readWorkspaceAttachmentRoute(pathname);
  if (attachmentRoute) {
    return handleWorkspaceAttachmentApi(
      request,
      attachmentRoute,
      { db, accounts, cloudStorage, workspaceStore, archive: deps.archive },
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
    return rateLimitedResponse(cors, request);
  }
  const response =
    (await handleWorkspacesRequest(request, {
      // The command handler holds an intent while reading its own unconfirmed D1 writes.
      db: openDatabase(db.$client),
      grants: (id) => deps.grants.getByName(id),
      accountId: (await accounts.authenticate(request))?.accountId,
      entitlement,
      memberProfiles: (accountIds) => readAccountProfiles(db, accountIds),
      memberProfilesByEmails: (emails) => readAccountProfilesByEmails(db, emails),
      sendInvitationEmail: invitationEmailSender(email, config),
      notifyInvitationPush: workspaceInvitationPushSender(db, config, expoAccessToken),
      notifyTransferPush: workspaceTransferPushSender(db, config, expoAccessToken),
      buildJoinUrl: (token) => invitationJoinUrl(config, token),
      workspaceStore: createWorkspaceStorePort(workspaceStore, deps.grants),
      refreshMentionSummary: (workspaceId, accountId) =>
        workspaceStore.getByName(workspaceId).refreshMentionSummary(workspaceId, accountId),
      now: () => Date.now(),
      // Accounts exposes "exists and is not being deleted" under its registration name.
      accountNotDeleting: (accountId) => accountAcceptsRegistration(db, accountId),
    })) ?? new Response(null, { status: 404 });
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  return cors.apply(request, new Response(response.body, { status: response.status, headers }));
}
