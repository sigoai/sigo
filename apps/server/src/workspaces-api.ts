import {
  accountAcceptsRegistration,
  readAccountProfiles,
  readAccountProfilesByEmails,
  WebCors,
  type AccountService,
  type AccountServiceConfig,
  type RateLimitRule,
} from "@sigo/accounts/server";
import { renderWorkspaceInvitationEmail, type EmailSender } from "@sigo/notifications/email";
import { sendAccountPush } from "@sigo/notifications/gateway";
import {
  handleWorkspacesRequest,
  type SendInvitationEmail,
  type SendWorkspaceInvitationPush,
  type SendWorkspaceTransferPush,
  type WorkspaceEntitlement,
} from "@sigo/workspaces/server";

import type { Database } from "./database.ts";

// Mounts the contract-first Workspace API (ADR-0044) under `/v1/workspaces`: resolves the Account from the Bearer session,
// applies Web CORS and the per-IP rate limit, and hands the request to the oRPC handler in `@sigo/workspaces/server`.

export const WORKSPACES_RATE_LIMIT: RateLimitRule = {
  bucket: "workspaces",
  max: 120,
  windowSeconds: 60,
};

const PREFLIGHT = { methods: "GET, POST, PUT, DELETE", headers: "Authorization, Content-Type" };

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

export async function handleWorkspacesApi(
  request: Request,
  deps: {
    db: Database;
    accounts: AccountService;
    config: AccountServiceConfig;
    entitlement: WorkspaceEntitlement;
    email: EmailSender;
    expoAccessToken?: string | undefined;
  },
): Promise<Response> {
  const { db, accounts, config, entitlement, email, expoAccessToken } = deps;
  const cors = new WebCors(config.webOrigin);
  if (request.method === "OPTIONS") return cors.preflight(request, PREFLIGHT);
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
      now: () => Date.now(),
      // Accounts exposes "exists and is not being deleted" under its registration name.
      accountNotDeleting: (accountId) => accountAcceptsRegistration(db, accountId),
    })) ?? new Response(null, { status: 404 });
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  return cors.apply(request, new Response(response.body, { status: response.status, headers }));
}
