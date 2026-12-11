import {
  accountAcceptsRegistration,
  readAccountProfiles,
  readAccountProfilesByEmails,
  WebCors,
  type AccountService,
  type AccountServiceConfig,
  type RateLimitRule,
} from "@sigo/accounts/server";
import { renderSpaceInvitationEmail, type EmailSender } from "@sigo/notifications/email";
import { sendAccountPush } from "@sigo/notifications/gateway";
import {
  handleSpacesRequest,
  type SendInvitationEmail,
  type SendSpaceInvitationPush,
  type SendSpaceTransferPush,
  type SpaceEntitlement,
} from "@sigo/spaces/server";

import type { Database } from "./database.ts";

// Mounts the contract-first Space API (ADR-0044) under `/v1/spaces`: resolves the Account from the Bearer session,
// applies Web CORS and the per-IP rate limit, and hands the request to the oRPC handler in `@sigo/spaces/server`.

export const SPACES_RATE_LIMIT: RateLimitRule = { bucket: "spaces", max: 120, windowSeconds: 60 };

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
  return async ({ to, spaceName, inviterName, role, token, initiatorAccountId }) => {
    const rendered = renderSpaceInvitationEmail({
      spaceName,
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

function spaceInvitationPushSender(
  db: Database,
  config: AccountServiceConfig,
  expoAccessToken: string | undefined,
): SendSpaceInvitationPush {
  return async ({ recipientAccountId, spaceId, spaceName, inviterName, role, invitationId }) => {
    const roleLabel = role === "guest" ? "Guest" : "Member";
    await sendAccountPush(
      { db, expoAccessToken },
      {
        accountId: recipientAccountId,
        title: spaceName,
        body: `${inviterName} invited you to join ${spaceName} as a ${roleLabel}`,
        data: {
          kind: "space_invitation",
          service: config.serviceOrigin,
          spaceId,
          spaceName,
          invitationId,
        },
        collapseId: `space-inv-${invitationId}`,
      },
    );
  };
}

function spaceTransferPushSender(
  db: Database,
  config: AccountServiceConfig,
  expoAccessToken: string | undefined,
): SendSpaceTransferPush {
  return async ({ recipientAccountId, spaceId, spaceName, fromName, transferId }) => {
    await sendAccountPush(
      { db, expoAccessToken },
      {
        accountId: recipientAccountId,
        title: spaceName,
        body: `${fromName} wants you to own ${spaceName}`,
        data: {
          kind: "space_transfer",
          service: config.serviceOrigin,
          spaceId,
          spaceName,
          transferId,
        },
        collapseId: `space-trf-${transferId}`,
      },
    );
  };
}

export async function handleSpacesApi(
  request: Request,
  deps: {
    db: Database;
    accounts: AccountService;
    config: AccountServiceConfig;
    entitlement: SpaceEntitlement;
    email: EmailSender;
    expoAccessToken?: string | undefined;
  },
): Promise<Response> {
  const { db, accounts, config, entitlement, email, expoAccessToken } = deps;
  const cors = new WebCors(config.webOrigin);
  if (request.method === "OPTIONS") return cors.preflight(request, PREFLIGHT);
  if (!(await accounts.consumeRateLimit(request, SPACES_RATE_LIMIT))) {
    return Response.json(
      { error: "rate_limited" },
      {
        status: 429,
        headers: { ...cors.headers(request), "Cache-Control": "no-store", "Retry-After": "60" },
      },
    );
  }
  const response =
    (await handleSpacesRequest(request, {
      db,
      accountId: await accounts.authenticate(request),
      entitlement,
      memberProfiles: (accountIds) => readAccountProfiles(db, accountIds),
      memberProfilesByEmails: (emails) => readAccountProfilesByEmails(db, emails),
      sendInvitationEmail: invitationEmailSender(email, config),
      notifyInvitationPush: spaceInvitationPushSender(db, config, expoAccessToken),
      notifyTransferPush: spaceTransferPushSender(db, config, expoAccessToken),
      buildJoinUrl: (token) => invitationJoinUrl(config, token),
      now: () => Date.now(),
      // Accounts exposes "exists and is not being deleted" under its registration name.
      accountNotDeleting: (accountId) => accountAcceptsRegistration(db, accountId),
    })) ?? new Response(null, { status: 404 });
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  return cors.apply(request, new Response(response.body, { status: response.status, headers }));
}
