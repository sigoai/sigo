import {
  accountAcceptsRegistration,
  authenticateForPolicy,
  SESSION_OR_PAT_CREDENTIAL,
  type AccountService,
  type RateLimitRule,
} from "@sigo/accounts/server";
import type {
  PushCredentialAction,
  PushGatewayRoute,
  PushInstallationRoute,
} from "@sigo/notifications/contract";
import {
  handleAccountPushDevice,
  handleLiveActivityReport,
  handlePushCredential,
  handlePushGateway,
  handlePushInstallation,
  MAX_PUSH_GATEWAY_BODY,
  type ApnsClient,
  type PushCredentialOptions,
} from "@sigo/notifications/gateway";
import { findEnvironmentLink, verifyEnvironmentRequest } from "@sigo/relay/server";

import type { Database } from "./database.ts";

// Push gateway entrypoint: called directly by Host daemon (bypassing the Relay, no CORS), verifies signature using the Environment
// public key registered in EnvironmentLink before delegating to the notifications gateway. Unlinked environments or invalid signatures
// always receive 401 without revealing the reason.

/** Gateway requests per egress IP per minute; a single computer's notifications are well below this limit. */
const PUSH_RATE_LIMIT: RateLimitRule = { bucket: "push", max: 600, windowSeconds: 60 };

function reject(error: "invalid_request" | "invalid_signature" | "rate_limited", status: number) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function handlePushGatewayRequest(
  request: Request,
  route: PushGatewayRoute,
  db: Database,
  accounts: AccountService | undefined,
  expoAccessToken: string | undefined,
  apns: ApnsClient | undefined,
): Promise<Response> {
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_PUSH_GATEWAY_BODY)
    return reject("invalid_request", 413);
  const body = await request.text();
  if (body.length > MAX_PUSH_GATEWAY_BODY) return reject("invalid_request", 413);
  const link = await findEnvironmentLink(db, route.environmentId);
  const verified =
    link &&
    (await verifyEnvironmentRequest({
      publicKey: link.publicKey,
      method: request.method,
      path: new URL(request.url).pathname,
      authorization: request.headers.get("Authorization"),
      body,
    }));
  if (!link || !verified) return reject("invalid_signature", 401);
  if (accounts && !(await accounts.consumeRateLimit(request, PUSH_RATE_LIMIT)))
    return reject("rate_limited", 429);
  if (route.action === "live-activity")
    return handleLiveActivityReport(request, route.environmentId, link.accountId, body, {
      db,
      apns,
    });
  return handlePushGateway(request, route, body, { db, expoAccessToken });
}

/** Requests per IP per minute for mobile push-credential routes: called only on app launch or computer registration. */
const PUSH_INSTALLATION_RATE_LIMIT: RateLimitRule = {
  bucket: "push-installation",
  max: 60,
  windowSeconds: 60,
};

async function readBody(request: Request): Promise<string | undefined> {
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_PUSH_GATEWAY_BODY) return;
  const body = await request.text();
  return body.length > MAX_PUSH_GATEWAY_BODY ? undefined : body;
}

/**
 * Official app manages push installations with an installation key: fetches push credentials, registers Live Activity tokens, and deletes on sign-out (SIGO-83).
 * Does not require an Account session: a phone signed into a self-hosted Service has no Account on the official Service.
 */
export async function handlePushInstallationRequest(
  request: Request,
  route: PushInstallationRoute,
  options: PushCredentialOptions,
  accounts: AccountService | undefined,
): Promise<Response> {
  if (accounts && !(await accounts.consumeRateLimit(request, PUSH_INSTALLATION_RATE_LIMIT)))
    return reject("rate_limited", 429);
  const body = await readBody(request);
  if (body === undefined) return reject("invalid_request", 413);
  return handlePushInstallation(request, route, body, options);
}

/**
 * Requests per IP per minute on the credential route: blocks credential-stuffing sweeps before looking up credentials.
 * Multiple computers behind a self-hosted Service may share one egress IP, so this is much wider than the per-credential limit (120/min).
 */
const PUSH_CREDENTIAL_IP_RATE_LIMIT: RateLimitRule = {
  bucket: "push-credential",
  max: 600,
  windowSeconds: 60,
};

/** Self-hosted Host daemon forwards pushes with a push credential: gateway only validates and rate-limits by credential, regardless of origin server (SIGO-83). */
export async function handlePushCredentialRequest(
  request: Request,
  action: PushCredentialAction,
  options: PushCredentialOptions,
  accounts: AccountService | undefined,
): Promise<Response> {
  if (accounts && !(await accounts.consumeRateLimit(request, PUSH_CREDENTIAL_IP_RATE_LIMIT)))
    return reject("rate_limited", 429);
  const body = await readBody(request);
  if (body === undefined) return reject("invalid_request", 413);
  return handlePushCredential(request, action, body, options);
}

/**
 * Account-authenticated mobile push token registration (`PUT` / `DELETE /v1/push/account-devices/{device}`):
 * lets mobile-only accounts without linked computers receive Workspace invitation and ownership transfer pushes.
 */
export async function handleAccountPushDeviceRequest(
  request: Request,
  device: string,
  accounts: AccountService,
  db: Database,
): Promise<Response> {
  const headers = { "Cache-Control": "no-store" };
  if (request.method !== "PUT" && request.method !== "DELETE") {
    return new Response(null, { status: 405, headers });
  }
  const auth = await authenticateForPolicy(accounts, request, SESSION_OR_PAT_CREDENTIAL);
  if (!auth.ok) {
    return auth.reason === "forbidden"
      ? Response.json({ error: "credential_forbidden" }, { status: 403, headers })
      : Response.json({ error: "session_required" }, { status: 401, headers });
  }
  const accountId = auth.account.accountId;
  const body = await readBody(request);
  if (body === undefined) return reject("invalid_request", 413);
  return handleAccountPushDevice(
    request,
    { id: accountId, canRegister: accountAcceptsRegistration(db, accountId) },
    device,
    body,
    { db },
  );
}
