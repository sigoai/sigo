import { and, eq, gt, sql, type SQL } from "drizzle-orm";
import { z } from "zod";

import { accountProviderSchema, desktopSignInApprovalSchema } from "../contract.ts";
import {
  CLI_SIGN_IN_REQUESTS_PATH,
  CLI_SIGN_IN_VERSION,
  cliSignInClaimSchema,
  cliSignInReferenceSchema,
  cliSignInStartSchema,
} from "../contract/cli-sign-in.ts";
import { publicEmail } from "./account-profiles.ts";
import {
  ACCOUNT_SESSION_LIFETIME_SECONDS,
  type AccountsDatabase,
  type AccountServiceConfig,
  type AuthRuntime,
} from "./auth.ts";
import { encodeBase64Url } from "./encoding.ts";
import { readBearer, readJsonBody, WebCors } from "./http.ts";
import { consumeRateLimit } from "./rate-limit.ts";
import { accounts, accountSessions, authVerifications } from "./schema.ts";
import { startSignIn } from "./sign-in-handoff.ts";
import { chooseProvider } from "./sign-in-provider-page.ts";

const LIFETIME_MS = 5 * 60_000;
const SESSION_LIFETIME_MS = ACCOUNT_SESSION_LIFETIME_SECONDS * 1_000;
const PURPOSE = "sigo:cli-sign-in:v1";
const BROWSER_PATH = CLI_SIGN_IN_REQUESTS_PATH + "/browser";
const NO_STORE = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

const requestFields = z.object({
  origin: z.string(),
  challenge: cliSignInReferenceSchema,
  callbackNonce: cliSignInReferenceSchema,
});
const recordSchema = z.discriminatedUnion("state", [
  requestFields.extend({ state: z.enum(["waiting", "denied"]) }),
  requestFields.extend({
    state: z.enum(["authenticated", "approved", "claimed"]),
    accountId: z.string().min(1),
  }),
]);

function secret() {
  return encodeBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

function json(body: object, status = 200) {
  return Response.json(body, { status, headers: NO_STORE });
}

function unavailable() {
  return json({ code: "not_found" }, 404);
}

function browserPage(content: string, status = 200) {
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sigo CLI sign-in</title><main><h1>Sigo CLI sign-in</h1>${content}</main></html>`,
    {
      status,
      headers: {
        ...NO_STORE,
        "Referrer-Policy": "strict-origin",
        "Content-Type": "text/html; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy":
          "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      },
    },
  );
}

function browserStatus(message: string, status = 200) {
  return browserPage(`<p>${message}</p>`, status);
}

function approvalPage(id: string, nonce: string) {
  return browserPage(
    `<p>Continue only if you started sigo login in your terminal.</p>
     <form method="post" action="${CLI_SIGN_IN_REQUESTS_PATH}/approve">
       <input type="hidden" name="state" value="${id}">
       <input type="hidden" name="nonce" value="${nonce}">
       <button type="submit">Approve CLI sign-in</button>
     </form>`,
  );
}

function providers(config: AccountServiceConfig) {
  return accountProviderSchema.options.filter((provider) =>
    provider === "apple" ? Boolean(config.apple) : Boolean(config.providers[provider]),
  );
}

async function start(db: AccountsDatabase, config: AccountServiceConfig, request: Request) {
  const value = await readJsonBody(request, 1_024);
  if (
    value &&
    typeof value === "object" &&
    "version" in value &&
    typeof value.version === "number" &&
    value.version !== CLI_SIGN_IN_VERSION
  ) {
    return json({ code: "unsupported_version", version: CLI_SIGN_IN_VERSION }, 426);
  }
  const input = cliSignInStartSchema.safeParse(value);
  if (!input.success) return json({ code: "invalid_request" }, 400);
  if (providers(config).length === 0 && !(config.lark && config.webOrigin))
    return json({ code: "providers_unavailable" }, 503);
  if (!(await consumeRateLimit(db, request, { bucket: "cli_sign_in", windowSeconds: 60, max: 10 })))
    return json({ code: "rate_limited" }, 429);

  const requestId = secret();
  const now = new Date();
  const expiresAt = now.getTime() + LIFETIME_MS;
  await db.insert(authVerifications).values({
    id: `${PURPOSE}:${requestId}`,
    identifier: PURPOSE,
    value: JSON.stringify({
      origin: config.serviceOrigin,
      challenge: input.data.challenge,
      callbackNonce: secret(),
      state: "waiting",
    } satisfies z.infer<typeof recordSchema>),
    expiresAt: new Date(expiresAt),
    createdAt: now,
    updatedAt: now,
  });
  const browser = new URL(BROWSER_PATH, config.serviceOrigin);
  browser.searchParams.set("state", requestId);
  return json({ version: CLI_SIGN_IN_VERSION, requestId, browserUrl: browser.href }, 201);
}

async function find(db: AccountsDatabase, key: SQL) {
  const [row] = await db
    .select({ value: authVerifications.value })
    .from(authVerifications)
    .where(key);
  return row && recordSchema.parse(JSON.parse(row.value));
}

const payload = authVerifications.value;
const state = sql`json_extract(${payload}, '$.state')`;
const approvedAccount = sql<string>`json_extract(${payload}, '$.accountId')`;

async function claim(db: AccountsDatabase, request: Request, id: string, key: SQL) {
  const proof = cliSignInClaimSchema.safeParse(await readJsonBody(request, 1_024));
  if (!proof.success) return json({ code: "invalid_request" }, 400);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(proof.data.verifier),
  );
  const challenge = encodeBase64Url(new Uint8Array(digest));
  const proved = sql`${key} AND json_extract(${payload}, '$.challenge') = ${challenge}`;
  const record = await find(db, proved);
  if (!record) return unavailable();
  if (record.state === "denied") return json({ state: "denied" });
  if (record.state === "waiting" || record.state === "authenticated")
    return json({ state: "waiting" });

  const now = Date.now();
  const approved = sql`${proved} AND ${state} = 'approved'`;
  // Only the initiating CLI can recover the same session after an interrupted response.
  // The receipt stays consumed even if the account session is subsequently revoked.
  await db.batch([
    db
      .insert(accountSessions)
      .select(
        db
          .select({
            id: sql<string>`${id}`.as("id"),
            accountId: accounts.id,
            token: sql<string>`${secret()}`.as("token"),
            expiresAt: sql`${now + SESSION_LIFETIME_MS}`.as("expires_at"),
            ipAddress: sql`NULL`.as("ip_address"),
            userAgent: sql`NULL`.as("user_agent"),
            appSession: sql`0`.as("app_session"),
            createdAt: sql`${now}`.as("created_at"),
            updatedAt: sql`${now}`.as("updated_at"),
          })
          .from(authVerifications)
          .innerJoin(accounts, and(eq(accounts.id, approvedAccount), eq(accounts.deleting, false)))
          .where(approved),
      )
      .onConflictDoNothing({ target: accountSessions.id }),
    db
      .update(authVerifications)
      .set({ value: sql`json_set(${payload}, '$.state', 'claimed')`, updatedAt: new Date(now) })
      .where(approved),
  ]);
  const [session] = await db
    .select({
      bearer: accountSessions.token,
      account: {
        id: accounts.id,
        name: accounts.name,
        email: accounts.email,
        image: accounts.image,
      },
    })
    .from(authVerifications)
    .innerJoin(accountSessions, eq(accountSessions.id, authVerifications.id))
    .innerJoin(accounts, eq(accounts.id, accountSessions.accountId))
    .where(and(proved, gt(accountSessions.expiresAt, new Date()), eq(accounts.deleting, false)));
  return session
    ? json({
        state: "claimed",
        ...session,
        account: { ...session.account, email: publicEmail(session.account.email) },
      })
    : unavailable();
}

async function browserAccount(auth: () => Promise<AuthRuntime>, request: Request) {
  const cookie = request.headers.get("cookie");
  if (!cookie) return undefined;
  const account = await (await auth()).authenticate(new Headers({ cookie }));
  return account?.credentialClass === "session" && account.appSession ? account : undefined;
}

function returnToBrowser(serviceOrigin: string, id: string) {
  const browser = new URL(BROWSER_PATH, serviceOrigin);
  browser.searchParams.set("state", id);
  return new Response(null, { status: 303, headers: { ...NO_STORE, Location: browser.href } });
}

async function complete(
  db: AccountsDatabase,
  auth: () => Promise<AuthRuntime>,
  request: Request,
  id: string,
  key: SQL,
  serviceOrigin: string,
) {
  const query = new URL(request.url).searchParams;
  const nonce = cliSignInReferenceSchema.safeParse(query.get("nonce"));
  if (!nonce.success) return unavailable();
  const callback = sql`${key} AND json_extract(${payload}, '$.callbackNonce') = ${nonce.data}`;
  const record = await find(db, callback);
  if (!record || record.state !== "waiting") return unavailable();
  // Only Better Auth's OAuth callback can reach this URL with its server-held nonce.
  const account = query.has("error") ? undefined : await browserAccount(auth, request);
  const value = account
    ? sql`json_set(${payload}, '$.state', 'authenticated', '$.accountId', ${account.accountId})`
    : sql`json_set(${payload}, '$.state', 'denied')`;
  const changed = await db
    .update(authVerifications)
    .set({ value, updatedAt: new Date() })
    .where(sql`${callback} AND ${state} = 'waiting'`)
    .returning({ id: authVerifications.id });
  if (changed.length === 0) return unavailable();
  return returnToBrowser(serviceOrigin, id);
}

function requestKey(configOrigin: string, id: string) {
  return sql`${authVerifications.id} = ${`${PURPOSE}:${id}`}
    AND ${authVerifications.identifier} = ${PURPOSE}
    AND ${authVerifications.expiresAt} > ${Date.now()}
    AND json_extract(${payload}, '$.origin') = ${configOrigin}`;
}

async function approve(
  db: AccountsDatabase,
  serviceOrigin: string,
  auth: () => Promise<AuthRuntime>,
  request: Request,
) {
  if (
    request.headers.get("Origin") !== serviceOrigin ||
    request.headers.get("Content-Type")?.split(";")[0] !== "application/x-www-form-urlencoded"
  )
    return unavailable();
  const account = await browserAccount(auth, request);
  if (!account) return unavailable();
  const body = await request.text();
  if (body.length > 1_024) return unavailable();
  const form = new URLSearchParams(body);
  const id = cliSignInReferenceSchema.safeParse(form.get("state"));
  const nonce = cliSignInReferenceSchema.safeParse(form.get("nonce"));
  if (!id.success || !nonce.success) return unavailable();
  const changed = await db
    .update(authVerifications)
    .set({ value: sql`json_set(${payload}, '$.state', 'approved')`, updatedAt: new Date() })
    .where(sql`${requestKey(serviceOrigin, id.data)} AND ${state} = 'authenticated'
      AND json_extract(${payload}, '$.callbackNonce') = ${nonce.data}
      AND ${approvedAccount} = ${account.accountId}`)
    .returning({ id: authVerifications.id });
  return changed.length === 0 ? unavailable() : returnToBrowser(serviceOrigin, id.data);
}

// The hosted Web chooser uses an explicit bearer approval. The standalone
// chooser continues to use the same-origin OAuth callback and cookie form.
async function webRequest(
  db: AccountsDatabase,
  auth: () => Promise<AuthRuntime>,
  request: Request,
  key: SQL,
  action: string | undefined,
) {
  if (!action && request.method === "GET") {
    const record = await find(db, key);
    if (!record) return unavailable();
    if (record.state === "claimed") return json({ state: "complete" });
    if (record.state === "denied") return json({ state: "canceled" });
    if (record.state === "authenticated") return unavailable();
    return json({ state: record.state });
  }
  if (action !== "approve" || request.method !== "POST") return unavailable();
  const token = readBearer(request.headers);
  const account = token
    ? await (await auth()).authenticate(new Headers({ Authorization: `Bearer ${token}` }))
    : undefined;
  if (account?.credentialClass !== "session" || !account.appSession)
    return json({ code: "session_required" }, 401);
  const approval = desktopSignInApprovalSchema.safeParse(await readJsonBody(request, 1_024));
  if (!approval.success) return json({ code: "invalid_request" }, 400);
  if (approval.data.accountId !== account.accountId) return json({ code: "account_changed" }, 409);
  const changed = await db
    .update(authVerifications)
    .set({
      value: sql`json_set(${payload}, '$.state', 'approved', '$.accountId', ${account.accountId})`,
      updatedAt: new Date(),
    })
    .where(sql`${key} AND ${state} = 'waiting'`)
    .returning({ id: authVerifications.id });
  return changed.length ? json({ state: "approved" }) : json({ code: "request_unavailable" }, 409);
}

export async function handleCliSignInRequest(
  db: AccountsDatabase,
  config: AccountServiceConfig,
  auth: () => Promise<AuthRuntime>,
  request: Request,
  rest: string,
): Promise<Response> {
  if (!rest && request.method === "POST") return start(db, config, request);
  if (rest === "approve" && request.method === "POST")
    return approve(db, config.serviceOrigin, auth, request);
  const query = new URL(request.url).searchParams;
  const isBrowser =
    request.method === "GET" &&
    (rest === "browser" || rest.startsWith("browser/") || rest === "oauth");
  const requestId = cliSignInReferenceSchema.safeParse(
    isBrowser ? query.get("state") : rest.split("/")[0],
  );
  if (!requestId.success) return unavailable();
  const id = `${PURPOSE}:${requestId.data}`;
  const key = requestKey(config.serviceOrigin, requestId.data);
  if (request.method === "POST" && rest === `${requestId.data}/claim`)
    return claim(db, request, id, key);
  if (isBrowser && rest === "oauth")
    return complete(db, auth, request, requestId.data, key, config.serviceOrigin);
  if (!isBrowser) {
    if (!config.lark || !config.webOrigin || request.headers.get("origin") !== config.webOrigin)
      return unavailable();
    const cors = new WebCors(config.webOrigin);
    if (request.method === "OPTIONS")
      return cors.preflight(request, {
        methods: "GET, POST",
        headers: "Authorization, Content-Type",
      });
    const [, action, extra] = rest.split("/");
    if (extra !== undefined) return unavailable();
    return cors.apply(request, await webRequest(db, auth, request, key, action));
  }

  const record = await find(db, key);
  if (!record)
    return browserStatus("This sign-in request expired. Start again with sigo login.", 404);
  if (record.state === "denied")
    return browserStatus("Sign-in was denied. Start again with sigo login.");
  if (record.state === "authenticated") {
    const account = await browserAccount(auth, request);
    return account?.accountId === record.accountId
      ? approvalPage(requestId.data, record.callbackNonce)
      : browserStatus("Start again with sigo login in your terminal.", 403);
  }
  if (record.state !== "waiting")
    return browserStatus("Return to your terminal to finish signing in.");

  if (config.lark && config.webOrigin) {
    if (rest !== "browser") return unavailable();
    const target = new URL("/cli/connected", config.webOrigin);
    target.searchParams.set("service", config.serviceOrigin);
    target.searchParams.set("cli_request", requestId.data);
    return new Response(null, { status: 302, headers: { ...NO_STORE, Location: target.href } });
  }

  const offered = providers(config);
  if (rest === "browser")
    return chooseProvider(
      offered,
      requestId.data,
      record.challenge,
      config.serviceOrigin,
      BROWSER_PATH,
      "Sign in to Sigo CLI",
    );
  const provider = accountProviderSchema.safeParse(rest.slice("browser/".length));
  if (!provider.success || !offered.includes(provider.data)) return unavailable();
  const handoff = new URLSearchParams({ state: requestId.data, nonce: record.callbackNonce });
  return startSignIn(
    await auth(),
    request,
    provider.data,
    `${CLI_SIGN_IN_REQUESTS_PATH}/oauth?${handoff}`,
  );
}
