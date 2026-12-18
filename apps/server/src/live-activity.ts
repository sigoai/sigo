import {
  accountAcceptsRegistration,
  authenticateForPolicy,
  SESSION_OR_PAT_CREDENTIAL,
  type AccountService,
} from "@sigo/accounts/server";
import {
  ApnsClient,
  handleLiveActivityInstallation,
  MAX_LIVE_ACTIVITY_BODY,
  type LiveActivityGatewayOptions,
} from "@sigo/notifications/gateway";

import type { Database } from "./database.ts";

// Lock-screen Live Activity entrypoint: mobile registers an installation using its Account session (Bearer); APNs config for the gateway is also read from Worker bindings here.
// Mobile is not a browser, so CORS is disabled.

export interface ApnsBindings {
  APNS_KEY_ID?: string;
  APNS_TEAM_ID?: string;
  /** Raw `.p8` key contents (PEM), set via `wrangler secret put` and never committed to the repo. */
  APNS_PRIVATE_KEY?: string;
  /** Defaults to sh.sigo.app. */
  APNS_BUNDLE_ID?: string;
  /** Local verification only: local HTTP/2 forwarder (local workerd only supports HTTP/1.1). */
  APNS_ORIGIN?: string;
}

/** Undefined when keys are missing: the gateway still tracks registrations without sending Live Activity pushes. */
export function readApns(env: ApnsBindings): ApnsClient | undefined {
  if (!env.APNS_KEY_ID || !env.APNS_TEAM_ID || !env.APNS_PRIVATE_KEY) return;
  return new ApnsClient({
    keyId: env.APNS_KEY_ID,
    teamId: env.APNS_TEAM_ID,
    privateKey: env.APNS_PRIVATE_KEY,
    bundleId: env.APNS_BUNDLE_ID ?? "sh.sigo.app",
    origin: env.APNS_ORIGIN,
  });
}

export async function handleLiveActivityInstallationRequest(
  request: Request,
  installation: string,
  accounts: AccountService,
  options: LiveActivityGatewayOptions,
): Promise<Response> {
  const headers = { "Cache-Control": "no-store" };
  if (request.method !== "PUT" && request.method !== "DELETE")
    return new Response(null, { status: 405, headers });
  const auth = await authenticateForPolicy(accounts, request, SESSION_OR_PAT_CREDENTIAL);
  if (!auth.ok) {
    return auth.reason === "forbidden"
      ? Response.json({ error: "credential_forbidden" }, { status: 403, headers })
      : Response.json({ error: "session_required" }, { status: 401, headers });
  }
  const accountId = auth.account.accountId;
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_LIVE_ACTIVITY_BODY)
    return Response.json({ error: "invalid_request" }, { status: 413, headers });
  const body = await request.text();
  if (body.length > MAX_LIVE_ACTIVITY_BODY)
    return Response.json({ error: "invalid_request" }, { status: 413, headers });
  return handleLiveActivityInstallation(
    request,
    { id: accountId, canRegister: accountAcceptsRegistration(options.db, accountId) },
    installation,
    body,
    options,
  );
}

export type { Database };
