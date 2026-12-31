import { WebCors, type AccountServiceConfig, type RateLimitRule } from "@sigo/accounts/server";
import { COLLAB_CONTRACT_HEADER } from "@sigo/collab/schema";
import { renderWorkspaceInvitationEmail, type EmailSender } from "@sigo/notifications/email";
import {
  WORKSPACE_RECOVERY_HEADER,
  WORKSPACE_SYNC_CONTRACT_HEADER,
} from "@sigo/workspaces/contract";
import type { SendInvitationEmail } from "@sigo/workspaces/server";

// Shared rate-limit, CORS, and outbound-notification plumbing for the `/v1/workspaces` API router modules.

export const WORKSPACES_RATE_LIMIT: RateLimitRule = {
  bucket: "workspaces",
  max: 120,
  windowSeconds: 60,
};

export const PREFLIGHT = {
  methods: "GET, POST, PUT, PATCH, DELETE",
  headers: `Authorization, Content-Type, X-Filename, ${WORKSPACE_RECOVERY_HEADER}, ${WORKSPACE_SYNC_CONTRACT_HEADER}, ${COLLAB_CONTRACT_HEADER}`,
};

/** Builds the `429` response shared by every rate-limited Workspace route. */
export function rateLimitedResponse(cors: WebCors, request: Request): Response {
  return Response.json(
    { error: "rate_limited" },
    {
      status: 429,
      headers: { ...cors.headers(request), "Cache-Control": "no-store", "Retry-After": "60" },
    },
  );
}

export function invitationJoinUrl(config: AccountServiceConfig, token: string): string {
  const url = new URL(
    `/join/${encodeURIComponent(token)}`,
    config.webOrigin ?? config.serviceOrigin,
  );
  url.searchParams.set("service", config.serviceOrigin);
  return url.href;
}

export function invitationEmailSender(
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

export function rpcErrorResponse(
  code: "UNAUTHORIZED" | "NOT_FOUND" | "MEMBER_PAUSED",
  status: 401 | 404,
  message: string,
): Response {
  return Response.json(
    { json: { defined: true, code, status, message } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}
