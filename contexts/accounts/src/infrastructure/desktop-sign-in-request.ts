import { sql } from "drizzle-orm";

import {
  type DesktopSignInAccount,
  DESKTOP_SIGN_IN_REQUEST_PARAM,
  DESKTOP_SIGN_IN_REQUEST_VERSION,
  DESKTOP_SIGN_IN_REQUESTS_PATH,
  desktopSignInRequestIdSchema,
  desktopSignInApprovalSchema,
  desktopSignInProofSchema,
  desktopSignInStartSchema,
  type DesktopSignInState,
} from "../contract.ts";
import { publicEmail } from "./account-profiles.ts";
import type { AccountsDatabase, AccountServiceConfig, AuthRuntime } from "./auth.ts";
import { desktopSignInBrowser, desktopSignInStatusPage } from "./desktop-sign-in-browser.ts";
import { encodeBase64Url } from "./encoding.ts";
import { readBearer, readJsonBody, WebCors } from "./http.ts";
import { consumeRateLimit } from "./rate-limit.ts";

const LIFETIME_MS = 5 * 60_000;
const ENDED_RETENTION_MS = 60 * 60_000;
const PRIVATE_HEADERS = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

function randomSecret(): string {
  return encodeBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

function json(value: unknown, status = 200): Response {
  return Response.json(value, { status, headers: PRIVATE_HEADERS });
}

export async function pruneDesktopSignInRequests(db: AccountsDatabase): Promise<void> {
  const now = Date.now();
  await db.run(sql`
    UPDATE desktop_sign_in_requests SET pending_token = NULL
    WHERE expires_at <= ${now} AND pending_token IS NOT NULL
  `);
  await db.run(sql`
    DELETE FROM desktop_sign_in_requests WHERE expires_at <= ${now - ENDED_RETENTION_MS}
  `);
}

async function start(db: AccountsDatabase, config: AccountServiceConfig, request: Request) {
  if (request.method !== "POST") return json({ code: "method_not_allowed" }, 405);
  const value = await readJsonBody(request, 2_048);
  if (
    value &&
    typeof value === "object" &&
    "version" in value &&
    value.version !== DESKTOP_SIGN_IN_REQUEST_VERSION
  ) {
    return json({ code: "unsupported_version", version: DESKTOP_SIGN_IN_REQUEST_VERSION }, 426);
  }
  const input = desktopSignInStartSchema.safeParse(value);
  if (!input.success) return json({ code: "invalid_request" }, 400);
  if (
    !(await consumeRateLimit(db, request, {
      bucket: "desktop_sign_in",
      windowSeconds: 60,
      max: 10,
    }))
  )
    return json({ code: "rate_limited" }, 429);
  const requestId = randomSecret();
  const expiresAt = Date.now() + LIFETIME_MS;
  await db.run(sql`
    INSERT INTO desktop_sign_in_requests (id, service_origin, challenge, computer, expires_at)
    VALUES (${requestId}, ${config.serviceOrigin}, ${input.data.challenge}, ${input.data.computer ?? null}, ${expiresAt})
  `);
  const browser = new URL(
    `${DESKTOP_SIGN_IN_REQUESTS_PATH}/${requestId}/browser`,
    config.serviceOrigin,
  );
  return json(
    { version: DESKTOP_SIGN_IN_REQUEST_VERSION, requestId, browserUrl: browser.href, expiresAt },
    201,
  );
}

function stateAt(row: { state: DesktopSignInState; expires_at: number }): DesktopSignInState {
  if (row.state === "complete" || row.state === "canceled") return row.state;
  return row.expires_at <= Date.now() ? "expired" : row.state;
}

async function finish(db: AccountsDatabase, key: ReturnType<typeof sql>, action: string) {
  const now = Date.now();
  const live = sql`${key} AND expires_at > ${now}`;
  if (action === "claim") {
    const row = await db.get<{ pending_token: string; account_id: string }>(sql`
      UPDATE desktop_sign_in_requests SET pending_token = COALESCE(pending_token, ${randomSecret()})
      WHERE ${live} AND state = 'approved'
        AND EXISTS (SELECT 1 FROM accounts WHERE accounts.id = account_id AND deleting = 0)
      RETURNING pending_token, account_id
    `);
    if (row) {
      const account = await db.get<DesktopSignInAccount>(sql`
        SELECT id, name, email, image FROM accounts WHERE id = ${row.account_id} AND deleting = 0
      `);
      if (account)
        return json({
          state: "claimed",
          bearer: row.pending_token,
          account: { ...account, email: publicEmail(account.email) },
        });
    }
  }
  if (action === "confirm") {
    await db.run(sql`
      UPDATE desktop_sign_in_requests SET state = 'complete', pending_token = NULL, completed_at = ${now}
      WHERE ${live} AND state = 'approved' AND pending_token IS NOT NULL
        AND EXISTS (SELECT 1 FROM accounts WHERE accounts.id = account_id AND deleting = 0)
    `);
  }
  if (action === "cancel") {
    await db.run(sql`
      UPDATE desktop_sign_in_requests SET state = 'canceled', pending_token = NULL, account_id = NULL
      WHERE ${live} AND state IN ('waiting', 'approved')
    `);
  }
  const row = await db.get<{ state: DesktopSignInState; expires_at: number }>(sql`
    SELECT state, expires_at FROM desktop_sign_in_requests WHERE ${key}
  `);
  return row ? json({ state: stateAt(row) }) : json({ code: "not_found" }, 404);
}

async function approve(db: AccountsDatabase, key: ReturnType<typeof sql>, accountId: string) {
  const approved = await db.get<{ state: "approved" }>(sql`
    UPDATE desktop_sign_in_requests SET state = 'approved', account_id = ${accountId}
    WHERE ${key} AND state = 'waiting' AND expires_at > ${Date.now()}
      AND EXISTS (SELECT 1 FROM accounts WHERE accounts.id = ${accountId} AND deleting = 0)
    RETURNING state
  `);
  return Boolean(approved);
}

async function dispatch(
  db: AccountsDatabase,
  config: AccountServiceConfig,
  auth: () => Promise<AuthRuntime>,
  request: Request,
  rest: string,
) {
  if (!rest) return start(db, config, request);
  const [reference, action, extra, trailing] = rest.split("/");
  const id = desktopSignInRequestIdSchema.safeParse(reference);
  if (!id.success || (extra !== undefined && action !== "browser") || trailing !== undefined)
    return json({ code: "not_found" }, 404);
  const key = sql`id = ${id.data} AND service_origin = ${config.serviceOrigin}`;
  if (request.method === "GET" && action === "browser" && extra === undefined && config.webOrigin) {
    const target = new URL("/desktop/connected", config.webOrigin);
    target.searchParams.set("service", config.serviceOrigin);
    target.searchParams.set(DESKTOP_SIGN_IN_REQUEST_PARAM, id.data);
    return new Response(null, {
      status: 302,
      headers: { ...PRIVATE_HEADERS, Location: target.href },
    });
  }
  if (
    (request.method === "GET" && action === undefined) ||
    (action === "browser" && !config.webOrigin)
  ) {
    const row = await db.get<{
      state: DesktopSignInState;
      expires_at: number;
      computer: string | null;
    }>(sql`
      SELECT state, expires_at, computer FROM desktop_sign_in_requests WHERE ${key}
    `);
    if (!row) {
      if (action === "browser" && request.method === "GET")
        return desktopSignInStatusPage("expired", 404);
      return json({ code: "not_found" }, 404);
    }
    const state = stateAt(row);
    if (action === "browser") {
      return desktopSignInBrowser(
        db,
        config,
        auth,
        request,
        {
          path: `${DESKTOP_SIGN_IN_REQUESTS_PATH}/${id.data}/browser`,
          state,
          computer: row.computer,
        },
        extra,
        (accountId) => approve(db, key, accountId),
      );
    }
    return json({ state, ...(row.computer && { computer: row.computer }) });
  }
  if (request.method !== "POST") return json({ code: "not_found" }, 404);
  if (action === "approve") {
    const token = readBearer(request.headers);
    const account = token
      ? await (await auth()).authenticate(new Headers({ Authorization: `Bearer ${token}` }))
      : undefined;
    if (account?.credentialClass !== "session" || !account.appSession)
      return json({ code: "session_required" }, 401);
    const approval = desktopSignInApprovalSchema.safeParse(await readJsonBody(request, 1_024));
    if (!approval.success) return json({ code: "invalid_request" }, 400);
    if (approval.data.accountId !== account.accountId)
      return json({ code: "account_changed" }, 409);
    return (await approve(db, key, account.accountId))
      ? json({ state: "approved" })
      : json({ code: "request_unavailable" }, 409);
  }
  if (action !== "claim" && action !== "confirm" && action !== "cancel")
    return json({ code: "not_found" }, 404);
  const proof = desktopSignInProofSchema.safeParse(await readJsonBody(request, 1_024));
  if (!proof.success) return json({ code: "invalid_request" }, 400);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(proof.data.verifier),
  );
  const challenge = encodeBase64Url(new Uint8Array(digest));
  return finish(db, sql`${key} AND challenge = ${challenge}`, action);
}

export async function handleDesktopSignInRequest(
  db: AccountsDatabase,
  config: AccountServiceConfig,
  auth: () => Promise<AuthRuntime>,
  request: Request,
  rest: string,
): Promise<Response> {
  const cors = new WebCors(config.webOrigin);
  if (request.method === "OPTIONS")
    return cors.preflight(request, {
      methods: "GET, POST",
      headers: "Authorization, Content-Type",
    });
  return cors.apply(request, await dispatch(db, config, auth, request, rest));
}
