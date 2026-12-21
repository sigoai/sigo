import { z } from "zod";

import {
  ACCOUNT_AUTH_PATH,
  accountProviderSchema,
  APPLE_NATIVE_SIGN_IN_PATH,
  CLI_HANDOFF_PATH,
  CLI_SIGN_IN_PATH,
  DESKTOP_HANDOFF_PATH,
  DESKTOP_SIGN_IN_PATH,
  DESKTOP_SIGN_IN_REQUESTS_PATH,
  SERVICE_METADATA_PATH,
  SERVICE_METADATA_VERSION,
  WEB_HANDOFF_PATH,
  WEB_SIGN_IN_PATH,
  type ServiceMetadata,
} from "../contract.ts";
import { CLI_SIGN_IN_REQUESTS_PATH } from "../contract/cli-sign-in.ts";
import { appleClientSecret } from "./apple.ts";
import {
  createAuthRuntime,
  removeOrphanAccounts,
  type AccountLifecycle,
  type AccountsDatabase,
  type AccountServiceConfig,
  type AccountServiceRuntime,
  type AuthRuntime,
  type TypedTokenInput,
} from "./auth.ts";
import { handleCliSignInRequest } from "./cli-sign-in-request.ts";
import type { AuthenticatedAccount } from "./credential.ts";
import { desktopUpdateRequired } from "./desktop-sign-in-browser.ts";
import { handleDesktopSignInRequest } from "./desktop-sign-in-request.ts";
import { WebCors } from "./http.ts";
import { consumeRateLimit, type RateLimitRule } from "./rate-limit.ts";
import {
  completeCliSignIn,
  completeDesktopSignIn,
  completeWebSignIn,
  redirectCliSignIn,
  redirectDesktopSignIn,
  signInWithApple,
  startCliSignIn,
  startDesktopSignIn,
  startWebSignIn,
} from "./sign-in-handoff.ts";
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

// Until SIGO-1152 coordinates rollout, scope legacy browser guidance to combined self-hosted Services.
function requiresDesktopUpdate({ config, request }: RouteContext) {
  return request.method === "GET" && config.serviceOrigin === config.relayOrigin;
}

const routes: readonly Route[] = [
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
    handle: async ({ auth, request, config }) => completeWebSignIn(await auth(), request, config),
  },
  { path: CLI_SIGN_IN_REQUESTS_PATH, handle: cliSignInRequest },
  { path: CLI_SIGN_IN_REQUESTS_PATH, prefix: true, handle: cliSignInRequest },
  {
    path: CLI_SIGN_IN_PATH,
    handle: ({ request, config }) => redirectCliSignIn(request, config),
  },
  {
    path: CLI_SIGN_IN_PATH,
    prefix: true,
    handle: async ({ auth, request, rest }) => startCliSignIn(await auth(), request, rest),
  },
  {
    path: CLI_HANDOFF_PATH,
    handle: async ({ auth, request }) => completeCliSignIn(await auth(), request),
  },
  {
    path: DESKTOP_SIGN_IN_PATH,
    handle: (context) =>
      requiresDesktopUpdate(context)
        ? desktopUpdateRequired()
        : redirectDesktopSignIn(context.request, context.config),
  },
  {
    path: DESKTOP_SIGN_IN_PATH,
    prefix: true,
    handle: async (context) =>
      requiresDesktopUpdate(context)
        ? desktopUpdateRequired()
        : startDesktopSignIn(await context.auth(), context.request, context.rest),
  },
  {
    path: DESKTOP_HANDOFF_PATH,
    handle: async ({ auth, request, config }) =>
      completeDesktopSignIn(await auth(), request, config),
  },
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
      return Promise.resolve(route.handle({ request, rest, db, config, auth: load, forward }));
    },
    authenticate: async (request) => (await load()).authenticate(request.headers),
    authenticateAppSession: async (request) => {
      const auth = await (await load()).authenticate(request.headers);
      return auth?.credentialClass === "session" && auth.appSession ? auth.accountId : undefined;
    },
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
const sessionListSchema = z.array(z.looseObject({ token: z.string() }));

async function redactSessionList(response: Response): Promise<Response> {
  const sessions = sessionListSchema.safeParse(await response.json());
  if (!sessions.success) return Response.json({ code: "invalid_session_list" }, { status: 502 });
  const headers = new Headers(response.headers);
  headers.delete("Content-Length");
  headers.set("Cache-Control", "no-store");
  // Session metadata can cross the browser boundary. Each client holds only its own bearer.
  return Response.json(
    sessions.data.map(({ token: _token, ...session }) => session),
    { headers },
  );
}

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
  const response = await auth.handler(request);
  await cleanUp();
  // OAuth callback is a top-level browser navigation: when server-side DB writes fail, better-auth returns 500; redirect via the handoff page to show the Web error state instead.
  if (response.status >= 500 && new URL(request.url).pathname.startsWith(CALLBACK_PATH))
    return new Response(null, {
      status: 302,
      headers: { Location: WEB_HANDOFF_PATH + "?error=server_error", "Cache-Control": "no-store" },
    });
  const body =
    response.ok && new URL(request.url).pathname === SESSION_LIST_PATH
      ? await redactSessionList(response)
      : response;
  return cors.apply(request, body, "set-auth-token, set-auth-jwt");
}
