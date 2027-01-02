import {
  accountAcceptsRegistration,
  evaluateCredential,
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
import {
  WORKSPACE_RECOVERY_HEADER,
  PROJECT_PINS_PATH,
  readWorkspaceSyncRoute,
} from "@sigo/workspaces/contract";
import { handleWorkspacesRequest, type WorkspaceEntitlement } from "@sigo/workspaces/server";

import { LARK_SETTINGS_POLICIES } from "./api-route-policies.ts";
import type { CollabRoom } from "./collab-room.ts";
import { openDatabase, type Database } from "./database.ts";
import { companyProof } from "./lark-verification.ts";
import { activeStore } from "./workspace-admission.ts";
import { readRecoveryNotice } from "./workspace-recovery-notice.ts";
import { createWorkspaceStorePort, type WorkspaceStore } from "./workspace-store.ts";
import { handleWorkspaceAttachmentApi } from "./workspaces-api-attachments.ts";
import { handleCollabRoomApi } from "./workspaces-api-collab.ts";
import { handleSearchDocumentsApi } from "./workspaces-api-documents.ts";
import { larkSettings } from "./workspaces-api-lark-settings.ts";
import { handleProjectPinsApi } from "./workspaces-api-projects.ts";
import {
  invitationEmailSender,
  invitationJoinUrl,
  PREFLIGHT,
  rateLimitedResponse,
  WORKSPACES_RATE_LIMIT,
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
    larkEnabled: boolean;
    accounts: AccountService;
    config: AccountServiceConfig;
    entitlement: WorkspaceEntitlement;
    email: EmailSender;
    grants: DurableObjectNamespace<import("./workspace-grants.ts").WorkspaceGrants>;
    workspaceStore: DurableObjectNamespace<WorkspaceStore>;
    collabRooms: DurableObjectNamespace<CollabRoom>;
    cloudStorage: R2Bucket;
    archive?: import("./workspace-files.ts").FileArchive | undefined;
  },
): Promise<Response> {
  const { db, accounts, config, entitlement, email, workspaceStore, collabRooms, cloudStorage } =
    deps;
  const cors = new WebCors(config.webOrigin);
  if (request.method === "OPTIONS") return cors.preflight(request, PREFLIGHT);

  const pathname = new URL(request.url).pathname;
  if (pathname === TASKS_RESOLVE_PATH) {
    return handleResolveTaskApi(
      request,
      { db, accounts, workspaceStore, grants: deps.grants },
      cors,
    );
  }
  if (pathname === TASK_LABEL_SEARCH_PATH) {
    return handleSearchTaskLabelsApi(
      request,
      { db, accounts, workspaceStore, grants: deps.grants },
      cors,
    );
  }
  if (pathname === TASKS_SEARCH_PATH) {
    return handleSearchTasksApi(
      request,
      { db, accounts, workspaceStore, grants: deps.grants },
      cors,
    );
  }
  if (pathname === DOCUMENTS_SEARCH_PATH) {
    return handleSearchDocumentsApi(
      request,
      { db, accounts, workspaceStore, grants: deps.grants },
      cors,
    );
  }

  if (pathname === PROJECT_PINS_PATH) {
    return handleProjectPinsApi(
      request,
      { db, accounts, workspaceStore, grants: deps.grants },
      cors,
    );
  }

  const recoveryMatch = /^\/v1\/workspaces\/([^/]+)\/recovery$/.exec(pathname);
  if (request.method === "GET" && recoveryMatch?.[1]) {
    const id = recoveryMatch[1];
    if (!(await accounts.consumeRateLimit(request, WORKSPACES_RATE_LIMIT)))
      return rateLimitedResponse(cors, request);
    const session = await accounts.authenticate(request);
    if (!session) return cors.apply(request, new Response(null, { status: 401 }));
    const journal = deps.grants.getByName(id);
    const roster = await journal.roster(id);
    if (roster?.paused?.some((m) => m.accountId === session.accountId))
      return cors.apply(request, Response.json({ error: "member_paused" }, { status: 404 }));
    if (
      !roster ||
      roster.deletedAt !== null ||
      !roster.members.some((member) => member.accountId === session.accountId)
    )
      return cors.apply(request, new Response(null, { status: 404 }));
    const route = await journal.recovery(id, { type: "status" });
    return cors.apply(
      request,
      Response.json(
        route
          ? {
              version: 1,
              phase: route.phase,
              recoveryGeneration: route.recoveryGeneration,
              timeline: await readRecoveryNotice(db.$client, route),
            }
          : { error: "workspace_recovering" },
        { status: route ? 200 : 503, headers: { "Cache-Control": "no-store" } },
      ),
    );
  }

  const attachmentRoute = readWorkspaceAttachmentRoute(pathname);
  if (attachmentRoute) {
    return handleWorkspaceAttachmentApi(
      request,
      attachmentRoute,
      { db, accounts, cloudStorage, workspaceStore, archive: deps.archive, grants: deps.grants },
      cors,
    );
  }

  const roomRoute = readCollabRoomRoute(pathname);
  if (roomRoute) {
    return handleCollabRoomApi(
      request,
      roomRoute,
      { grants: deps.grants, db, accounts, config, workspaceStore, collabRooms },
      cors,
    );
  }

  const syncRoute = readWorkspaceSyncRoute(pathname);
  if (syncRoute) {
    return handleWorkspaceSyncApi(
      request,
      syncRoute,
      { grants: deps.grants, db, accounts, config, workspaceStore },
      cors,
    );
  }

  if (!(await accounts.consumeRateLimit(request, WORKSPACES_RATE_LIMIT))) {
    return rateLimitedResponse(cors, request);
  }
  const account = await accounts.authenticate(request);
  const response =
    (await handleWorkspacesRequest(request, {
      // The command handler holds an intent while reading its own unconfirmed D1 writes.
      db: Object.assign(openDatabase(db.$client), { larkProof: companyProof }),
      grants: (id) => {
        const journal = deps.grants.getByName(id);
        return {
          current: async (workspace, accountId) => {
            let roster = await journal.roster(workspace);
            if (!roster) {
              if ((await journal.evidence(workspace))?.phase === "intent") return "changing";
              // The change may have ended between the two reads.
              roster = await journal.roster(workspace);
            }
            if (!roster) return false;
            return roster.paused?.some((m) => m.accountId === accountId) ? "paused" : true;
          },
          begin: (workspace, operation, actor, subject) =>
            journal.begin(
              workspace,
              operation,
              actor,
              subject,
              request.headers.get(WORKSPACE_RECOVERY_HEADER) ?? "1",
            ),
          finish: (workspace, token, applied) => journal.finish(workspace, token, applied),
        };
      },
      accountId: account?.accountId,
      ...(deps.larkEnabled && {
        lark: async (owner: string) => {
          const policy =
            request.method === "GET" ? LARK_SETTINGS_POLICIES.read : LARK_SETTINGS_POLICIES.write;
          const check = evaluateCredential(account, policy.allow, policy);
          if (!check.ok || check.account.accountId !== owner) return;
          return larkSettings({ request, db, accounts, config, grants: deps.grants }, owner);
        },
      }),
      entitlement,
      memberProfiles: (accountIds) => readAccountProfiles(db, accountIds),
      memberProfilesByEmails: (emails) => readAccountProfilesByEmails(db, emails),
      sendInvitationEmail: invitationEmailSender(email, config),
      wakeMembershipAlerts: async (id) => {
        // The D1 action has committed. The periodic sweep recovers a missed wake-up.
        await activeStore(workspaceStore, deps.grants, id)
          .then((store) => store.wakeMembershipAlerts(id))
          .catch(() => undefined);
      },
      buildJoinUrl: (token) => invitationJoinUrl(config, token),
      workspaceStore: createWorkspaceStorePort(workspaceStore, deps.grants),
      refreshMentionSummary: async (workspaceId, accountId) =>
        (await activeStore(workspaceStore, deps.grants, workspaceId)).refreshMentionSummary(
          workspaceId,
          accountId,
        ),
      now: () => Date.now(),
      // Accounts exposes "exists and is not being deleted" under its registration name.
      accountNotDeleting: (accountId) => accountAcceptsRegistration(db, accountId),
    })) ?? new Response(null, { status: 404 });
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  return cors.apply(request, new Response(response.body, { status: response.status, headers }));
}
