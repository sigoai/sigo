import {
  authenticateForPolicy,
  readJsonBody,
  SESSION_OR_PAT_CREDENTIAL,
  WebCors,
  type AccountService,
  type AccountServiceConfig,
} from "@sigo/accounts/server";
import { CLOUD_ADMIN_SECRET_HEADER } from "@sigo/cloud-environments/contract";
import { emailTestRequestSchema, type EmailTestResponse } from "@sigo/notifications/contract";
import { renderBaseEmail, type EmailSender } from "@sigo/notifications/email";

import { timingSafeSecretMatch } from "./cloud-api.ts";

// Operator check of the outgoing email channel (ADR-0052): sends one email through the configured `EmailSender` so
// development and staging can prove delivery to a verified address. Gated like the Cloud plan admin route.

const MAX_BODY = 4096;

function json(body: unknown, status: number, headers: Record<string, string>): Response {
  return Response.json(body, { status, headers: { ...headers, "Cache-Control": "no-store" } });
}

export async function handleEmailTest(
  request: Request,
  deps: {
    accounts: AccountService;
    config: AccountServiceConfig;
    email: EmailSender;
    adminSecret: string | undefined;
  },
): Promise<Response> {
  const { accounts, config, email, adminSecret } = deps;
  const cors = new WebCors(config.webOrigin);
  const headers = cors.headers(request);
  if (request.method === "OPTIONS") {
    return cors.preflight(request, {
      methods: "POST",
      headers: `Authorization, Content-Type, ${CLOUD_ADMIN_SECRET_HEADER}`,
    });
  }
  if (request.method !== "POST") return new Response(null, { status: 405, headers });
  const auth = await authenticateForPolicy(accounts, request, SESSION_OR_PAT_CREDENTIAL);
  if (!auth.ok) {
    return auth.reason === "forbidden"
      ? json({ error: "credential_forbidden" }, 403, headers)
      : json({ error: "session_required" }, 401, headers);
  }
  const accountId = auth.account.accountId;

  const expected = adminSecret?.trim();
  const provided = request.headers.get(CLOUD_ADMIN_SECRET_HEADER)?.trim();
  if (!expected || !provided || !(await timingSafeSecretMatch(provided, expected))) {
    return json({ error: "admin_required" }, 403, headers);
  }

  const parsed = emailTestRequestSchema.safeParse(await readJsonBody(request, MAX_BODY));
  if (!parsed.success) return json({ error: "invalid_request" }, 400, headers);

  const openUrl = new URL("/", config.webOrigin ?? config.serviceOrigin).href;
  const content = renderBaseEmail({
    preview: "Your Sigo Service can send email.",
    heading: "Email delivery works",
    paragraphs: [`This test email confirms that ${config.serviceOrigin} can send email.`],
    action: { label: "Open Sigo", url: openUrl },
    footer: "You received this email because an operator of this Service sent a test.",
  });
  const result = await email.send({
    to: parsed.data.to.toLowerCase(),
    subject: "Sigo test email",
    ...content,
    initiator: accountId,
  });
  const body: EmailTestResponse =
    result.status === "sent"
      ? { status: "sent", messageId: result.messageId }
      : { status: result.status };
  return json(body, 200, headers);
}
