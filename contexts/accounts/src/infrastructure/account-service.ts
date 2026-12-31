import { and, eq, inArray, notExists, type SQL } from "drizzle-orm";
import { z } from "zod";

import {
  ACCOUNT_AUTH_PATH,
  ACCOUNT_JWT_FORBIDDEN_CODE,
  ACCOUNT_SESSIONS_PATH,
  SIGN_IN_METHODS_PATH,
  accountProviderSchema,
  APPLE_NATIVE_SIGN_IN_PATH,
  CLI_HANDOFF_PATH,
  CLI_SIGN_IN_PATH,
  DESKTOP_HANDOFF_PATH,
  DESKTOP_SIGN_IN_PATH,
  DESKTOP_SIGN_IN_REQUESTS_PATH,
  PERSONAL_ACCESS_TOKEN_FORBIDDEN_CODE,
  SERVICE_METADATA_PATH,
  SERVICE_METADATA_VERSION,
  WEB_HANDOFF_PATH,
  WEB_SIGN_IN_PATH,
  type ServiceMetadata,
} from "../contract.ts";
import { CLI_SIGN_IN_REQUESTS_PATH } from "../contract/cli-sign-in.ts";
import { publicEmail } from "./account-profiles.ts";
import { appleClientSecret } from "./apple.ts";
import {
  createAuthRuntime,
  type AccountLifecycle,
  type AccountsDatabase,
  type AccountServiceConfig,
  type AccountServiceRuntime,
  type AuthRuntime,
  type TypedTokenInput,
} from "./auth.ts";
import { handleCliSignInRequest } from "./cli-sign-in-request.ts";
import type { AuthenticatedAccount } from "./credential.ts";
import {
  appSignInFailure,
  cliUpdateRequired,
  desktopUpdateRequired,
  standaloneOAuthFailure,
} from "./desktop-sign-in-browser.ts";
import { handleDesktopSignInRequest } from "./desktop-sign-in-request.ts";
import { WebCors } from "./http.ts";
import { consumeRateLimit, type RateLimitRule } from "./rate-limit.ts";
import { accounts, accountIdentities } from "./schema.ts";
import { handleSessionManagement } from "./session-management.ts";
import { completeWebSignIn, signInWithApple, startWebSignIn } from "./sign-in-handoff.ts";
import { freshSession, handleSignInMethods } from "./sign-in-methods.ts";
import { readPublicSigningKeys } from "./signing-keys.ts";

// HTTP entrypoint for the account service: dispatches routes owned by accounts to metadata, sign-in handoff, or better-auth.

export interface AccountService {
  /** Handles routes owned by accounts; returns undefined for unrelated requests to fall through to relay routes. */
  handle(request: Request): Promise<Response> | undefined;
  /**
   * Unified account authentication entry: resolves the request's credential (interactive session, personal access token,
   * or Account JWT) and returns its account id and credential class, or undefined if missing or invalid.
   * Throws `PersonalAccessTokenRateLimited` when the client IP sent too many invalid personal access tokens.
   */
  authenticate(request: Pick<Request, "headers">): Promise<AuthenticatedAccount | undefined>;
  /** Convenience wrapper over `authenticate` requiring an interactive app session (`appSession === true`). */
  authenticateAppSession(request: Pick<Request, "headers">): Promise<string | undefined>;
  authenticateRecentAppSession(
    request: Pick<Request, "headers">,
  ): Promise<{ accountId: string; guard: SQL; sessionId: string } | undefined>;
  /** Convert an interactive session into the usual one-time Web handoff. */
  webHandoff(sessionToken: string): Promise<string>;
  /** Public JWKS for trusted service bindings, using the same key lifecycle as the HTTP endpoint. */
  publicSigningKeys(): Promise<unknown>;
  /** Signs a short-lived JWT with a dedicated `typ` and random `jti` using the service signing key; verifiers validate via JWKS. */
  signTypedToken(input: TypedTokenInput): Promise<string>;
  /**
   * Records one request by client IP (cf-connecting-ip) for non-accounts endpoints; returns false if the rule's limit is exceeded.
   * better-auth's own endpoints are already covered by its built-in rate limiter.
   */
  consumeRateLimit(request: Request, rule: RateLimitRule): Promise<boolean>;
}

interface RouteContext {
  lifecycle: AccountLifecycle;
  request: Request;
  db: AccountsDatabase;
  config: AccountServiceConfig;
  /** Suffix after the prefix on prefix routes (e.g. sign-in provider); empty string for exact routes. */
  rest: string;
  auth: () => Promise<AuthRuntime>;
  /** Processes through the better-auth handler and cleans up any orphan accounts left by this request. */
  forward: (request: Request) => Promise<Response>;
}

interface Route {
  path: string;
  /** When true, matches as a prefix using `path + "/"`. */
  prefix?: boolean;
  handle(context: RouteContext): Promise<Response> | Response;
}

function desktopSignInRequest({ db, config, auth, request, rest }: RouteContext) {
  return handleDesktopSignInRequest(db, config, auth, request, rest);
}

function cliSignInRequest({ db, config, auth, request, rest }: RouteContext) {
  return handleCliSignInRequest(db, config, auth, request, rest);
}

function sessionManagement({ db, auth, request, rest, config }: RouteContext) {
  return handleSessionManagement(db, auth, request, rest, config.webOrigin);
}

const routes: readonly Route[] = [
  { path: SIGN_IN_METHODS_PATH, handle: handleSignInMethods },
  { path: SIGN_IN_METHODS_PATH, prefix: true, handle: handleSignInMethods },
  { path: ACCOUNT_SESSIONS_PATH, handle: sessionManagement },
  { path: ACCOUNT_SESSIONS_PATH, prefix: true, handle: sessionManagement },
  { path: DESKTOP_SIGN_IN_REQUESTS_PATH, handle: desktopSignInRequest },
  { path: DESKTOP_SIGN_IN_REQUESTS_PATH, prefix: true, handle: desktopSignInRequest },
  { path: SERVICE_METADATA_PATH, handle: ({ request, config }) => metadata(request, config) },
  {
    path: WEB_SIGN_IN_PATH,
    prefix: true,
    handle: async ({ auth, request, rest, config }) =>
      startWebSignIn(await auth(), request, rest, config),
  },
  {
    path: WEB_HANDOFF_PATH,
    handle: async ({ auth, request, config }) => {
      if (
        request.method === "GET" &&
        !config.webOrigin &&
        new URL(request.url).searchParams.get("error") === "server_error"
      )
        return standaloneOAuthFailure();
      return completeWebSignIn(await auth(), request, config);
    },
  },
  { path: CLI_SIGN_IN_REQUESTS_PATH, handle: cliSignInRequest },
  { path: CLI_SIGN_IN_REQUESTS_PATH, prefix: true, handle: cliSignInRequest },
  { path: CLI_SIGN_IN_PATH, handle: ({ request }) => cliUpdateRequired(request) },
  { path: CLI_SIGN_IN_PATH, prefix: true, handle: ({ request }) => cliUpdateRequired(request) },
  { path: CLI_HANDOFF_PATH, handle: ({ request }) => cliUpdateRequired(request) },
  { path: DESKTOP_SIGN_IN_PATH, handle: ({ request }) => desktopUpdateRequired(request) },
  {
    path: DESKTOP_SIGN_IN_PATH,
    prefix: true,
    handle: ({ request }) => desktopUpdateRequired(request),
  },
  { path: DESKTOP_HANDOFF_PATH, handle: ({ request }) => desktopUpdateRequired(request) },
  {
    path: ACCOUNT_AUTH_PATH + APPLE_NATIVE_SIGN_IN_PATH,
    handle: ({ db, request, config, forward }) => signInWithApple(db, request, config, forward),
  },
  // better-auth's own endpoints come last because the exact paths above also fall under its prefix.
  { path: ACCOUNT_AUTH_PATH, prefix: true, handle: ({ request, forward }) => forward(request) },
];

function matchRoute(pathname: string) {
  for (const route of routes) {
    if (!route.prefix && pathname === route.path) return { route, rest: "" };
    if (route.prefix && pathname.startsWith(route.path + "/"))
      return { route, rest: pathname.slice(route.path.length + 1) };
  }
}

export function isAccountServicePath(pathname: string): boolean {
  return matchRoute(pathname) !== undefined;
}

export function createAccountService(
  db: AccountsDatabase,
  config: AccountServiceConfig,
  lifecycle: AccountLifecycle = {},
  runtime: AccountServiceRuntime = {},
): AccountService {
  const created: string[] = [];
  // Apple's client_secret is signed asynchronously on demand, so the better-auth instance is initialized lazily on first use.
  let ready: Promise<AuthRuntime> | undefined;
  const load = () =>
    (ready ??= (async () =>
      createAuthRuntime(
        db,
        config,
        lifecycle,
        created,
        config.apple && (await appleClientSecret(config.apple, config.apple.servicesId)),
        runtime,
      ))());
  const cors = new WebCors(config.webOrigin);
  const forward = async (request: Request) =>
    handleAuth(await load(), request, cors, () => removeOrphanAccounts(db, created));
  return {
    handle(request) {
      const matched = matchRoute(new URL(request.url).pathname);
      if (!matched) return undefined;
      const { route, rest } = matched;
      return Promise.resolve(
        route.handle({ request, rest, db, config, lifecycle, auth: load, forward }),
      );
    },
    authenticate: async (request) => (await load()).authenticate(request.headers),
    authenticateAppSession: async (request) => {
      const auth = await (await load()).authenticate(request.headers);
      return auth?.credentialClass === "session" && auth.appSession ? auth.accountId : undefined;
    },
    authenticateRecentAppSession: async (request) => {
      const auth = await (await load()).authenticate(request.headers);
      if (auth?.credentialClass !== "session" || !auth.appSession || !auth.sessionId) return;
      const guard = freshSession(db, auth.accountId, auth.sessionId);
      const [account] = await db
        .select({ id: accounts.id })
        .from(accounts)
        .where(and(eq(accounts.id, auth.accountId), guard));
      return account && { accountId: account.id, guard, sessionId: auth.sessionId };
    },
    webHandoff: async (sessionToken) =>
      (await load()).oneTimeToken(new Headers({ Authorization: "Bearer " + sessionToken })),
    publicSigningKeys: () => readPublicSigningKeys(db),
    signTypedToken: async (input) => (await load()).signTypedToken(input),
    consumeRateLimit: (request, rule) => consumeRateLimit(db, request, rule),
  };
}

function metadata(request: Request, config: AccountServiceConfig) {
  if (request.method !== "GET") return new Response(null, { status: 405 });
  const body: ServiceMetadata = {
    service: "sigo",
    version: SERVICE_METADATA_VERSION,
    providers: accountProviderSchema.options.filter((provider) =>
      provider === "apple" ? !!config.apple : !!config.providers[provider],
    ),
    ...(config.lark && config.webOrigin && { lark: true }),
    jwks: new URL(ACCOUNT_AUTH_PATH + "/jwks", config.serviceOrigin).href,
    ...(config.webOrigin && { web: config.webOrigin }),
    relay: config.relayOrigin,
  };
  // Public metadata readable from any origin without credentials.
  return Response.json(body, {
    headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" },
  });
}

const CALLBACK_PATH = ACCOUNT_AUTH_PATH + "/callback/";
const SESSION_LIST_PATH = ACCOUNT_AUTH_PATH + "/list-sessions";
/** better-auth endpoints; enables CORS only for the configured Web origin; clients always use Bearer tokens without cookies. */
async function handleAuth(
  auth: AuthRuntime,
  request: Request,
  cors: WebCors,
  cleanUp: () => Promise<void>,
) {
  if (request.method === "OPTIONS")
    return cors.preflight(request, {
      methods: "GET, POST",
      headers: "Authorization, Content-Type",
    });

  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  if (path === ACCOUNT_AUTH_PATH + "/error" && request.method === "GET")
    return appSignInFailure(url.searchParams);
  if (
    path === SESSION_LIST_PATH ||
    path === ACCOUNT_AUTH_PATH + "/link-social" ||
    path === ACCOUNT_AUTH_PATH + "/unlink-account"
  ) {
    const credential = await auth.authenticate(request.headers);
    const response =
      credential?.credentialClass === "session" && path !== SESSION_LIST_PATH
        ? Response.json({ code: "use_sign_in_methods" }, { status: 403 })
        : credential?.credentialClass === "session"
          ? Response.json(
              { code: "session_list_replaced" },
              {
                status: 410,
                headers: {
                  "Cache-Control": "no-store",
                  Link: `<${ACCOUNT_SESSIONS_PATH}>; rel="successor-version"`,
                },
              },
            )
          : Response.json(
              {
                code:
                  credential?.credentialClass === "account_jwt" ||
                  credential?.credentialClass === "personal_access_token_jwt"
                    ? ACCOUNT_JWT_FORBIDDEN_CODE
                    : credential?.credentialClass === "personal_access_token"
                      ? PERSONAL_ACCESS_TOKEN_FORBIDDEN_CODE
                      : "session_required",
              },
              {
                status: credential ? 403 : 401,
                headers: { "Cache-Control": "no-store" },
              },
            );
    return cors.apply(request, response);
  }
  const response = await auth.handler(request);
  await cleanUp();
  // Move the browser from the callback URL to a recovery page without provider parameters.
  if (response.status >= 500 && path.startsWith(CALLBACK_PATH)) {
    return new Response(null, {
      status: 302,
      headers: { Location: WEB_HANDOFF_PATH + "?error=server_error", "Cache-Control": "no-store" },
    });
  }
  if (
    (path === ACCOUNT_AUTH_PATH + "/get-session" ||
      path === ACCOUNT_AUTH_PATH + "/one-time-token/verify") &&
    response.ok
  ) {
    const data = await response.clone().json();
    const parsed = z.looseObject({ user: z.looseObject({ email: z.string() }) }).safeParse(data);
    if (parsed.success && !publicEmail(parsed.data.user.email)) {
      const headers = new Headers(response.headers);
      headers.delete("content-length");
      return cors.apply(
        request,
        Response.json({ ...parsed.data, user: { ...parsed.data.user, email: "" } }, { headers }),
        "set-auth-token, set-auth-jwt",
      );
    }
  }
  return cors.apply(request, response, "set-auth-token, set-auth-jwt");
}

/**
 * First-time sign-in writes account, identity, and session sequentially (non-atomic on D1, ADR-0003). Failing to write the identity leaves an orphan account with no identity:
 * nobody can sign in to it, while the unique email constraint makes retries with the same email fail permanently (when unverified, better-auth does not auto-link).
 * Delete any account created in this request that still has no identity at request end; sessions cascade on delete.
 */
async function removeOrphanAccounts(db: AccountsDatabase, created: string[]): Promise<void> {
  if (created.length === 0) return;
  await db
    .delete(accounts)
    .where(
      and(
        inArray(accounts.id, created),
        notExists(
          db
            .select({ id: accountIdentities.id })
            .from(accountIdentities)
            .where(eq(accountIdentities.ownerAccountId, accounts.id)),
        ),
      ),
    );
}
