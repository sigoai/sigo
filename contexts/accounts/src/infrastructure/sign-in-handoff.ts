import { eq } from "drizzle-orm";
import { z } from "zod";

import {
  ACCOUNT_AUTH_PATH,
  accountProviderSchema,
  appleNativeSignInSchema,
  buildDesktopCallbackErrorUrl,
  buildDesktopCallbackUrl,
  CLI_CALLBACK_PATH,
  CLI_HANDOFF_PATH,
  CLI_SIGN_IN_PATH,
  cliLoopbackOrigin,
  decodePkceAuthorizationCode,
  DESKTOP_CLIENT_ID,
  DESKTOP_CONNECTED_PATH,
  DESKTOP_HANDOFF_PATH,
  DESKTOP_SIGN_IN_CHALLENGE_PARAM,
  DESKTOP_SIGN_IN_COMPUTER_PARAM,
  DESKTOP_SIGN_IN_PATH,
  DESKTOP_SIGN_IN_STATE_PARAM,
  desktopComputerNameSchema,
  desktopSignInParamSchema,
  isAllowedWebOrigin,
  normalizeDesktopErrorCode,
  WEB_HANDOFF_PATH,
  WEB_SIGN_IN_ORIGIN_PARAM,
} from "../contract.ts";
import { signInNatively, storeAppleRefreshToken } from "./apple.ts";
import {
  DESKTOP_CODE_COOKIE,
  type AccountsDatabase,
  type AccountServiceConfig,
  type AuthRuntime,
} from "./auth.ts";
import { readJsonBody } from "./http.ts";
import { accountSessions } from "./schema.ts";
import { expireCookies, readDesktopCode } from "./sign-in-cookies.ts";
import { chooseProvider, enabledDesktopProviders } from "./sign-in-provider-page.ts";

/** Body size limit for native Apple sign-in requests: identity token plus authorization code are well below this. */
const MAX_APPLE_SIGN_IN_BODY = 16 * 1024;

// Sign-in handoff: Web and desktop initiate third-party sign-in through the service origin, then convert the callback session into a one-time token returned to the client;
// iOS native Apple sign-in is translated into better-auth's idToken sign-in.

/**
 * iOS native Apple sign-in (see signInNatively in apple.ts). Routed through the handler when translated into better-auth's idToken sign-in
 * so IP-based sign-in rate limiting still applies; forwards the app origin header (expo-origin) as-is.
 */
export async function signInWithApple(
  db: AccountsDatabase,
  request: Request,
  config: AccountServiceConfig,
  /** Processes a translated sign-in request via the better-auth handler (subject to IP-based sign-in rate limiting). */
  forward: (request: Request) => Promise<Response>,
): Promise<Response> {
  const apple = config.apple;
  if (request.method !== "POST" || !apple) return new Response(null, { status: 404 });
  const input = appleNativeSignInSchema.safeParse(
    await readJsonBody(request, MAX_APPLE_SIGN_IN_BODY),
  );
  if (!input.success) return Response.json({ code: "invalid_request" }, { status: 400 });
  const headers = new Headers({ "Content-Type": "application/json" });
  for (const name of ["cf-connecting-ip", "expo-origin", "origin", "user-agent"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  return signInNatively(
    apple,
    input.data,
    (body) =>
      forward(
        new Request(new URL(ACCOUNT_AUTH_PATH + "/sign-in/social", request.url), {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        }),
      ),
    (sub, refreshToken) => storeAppleRefreshToken(db, config.secret, sub, refreshToken),
    async (token) => {
      await db.delete(accountSessions).where(eq(accountSessions.token, token));
    },
  );
}

/**
 * Desktop opens `/v1/desktop/sign-in?state=&code_challenge=` in the system browser without pre-selecting a provider (decision 0080).
 * Validates PKCE parameters and redirects to the configured Web `/login` page when `config.webOrigin` is set.
 * When self-hosted without Web (`!config.webOrigin`), redirects straight to the single enabled OAuth provider or serves a minimal
 * provider-chooser page so Desktop-only sign-in still completes end to end.
 */
export function redirectDesktopSignIn(request: Request, config: AccountServiceConfig): Response {
  if (request.method !== "GET") return new Response(null, { status: 404 });
  const query = new URL(request.url).searchParams;
  const state = desktopSignInParamSchema.safeParse(query.get("state"));
  const challenge = desktopSignInParamSchema.safeParse(query.get("code_challenge"));
  if (!state.success || !challenge.success || cliLoopbackOrigin(state.data))
    return new Response(null, { status: 404 });
  if (config.webOrigin) {
    const target = new URL("/login", config.webOrigin);
    target.searchParams.set("service", config.serviceOrigin);
    target.searchParams.set(DESKTOP_SIGN_IN_STATE_PARAM, state.data);
    target.searchParams.set(DESKTOP_SIGN_IN_CHALLENGE_PARAM, challenge.data);
    const computer = desktopComputerNameSchema.safeParse(query.get(DESKTOP_SIGN_IN_COMPUTER_PARAM));
    if (computer.success) target.searchParams.set(DESKTOP_SIGN_IN_COMPUTER_PARAM, computer.data);
    return new Response(null, {
      status: 302,
      headers: { Location: target.href, "Cache-Control": "no-store" },
    });
  }
  return chooseProvider(
    enabledDesktopProviders(config),
    state.data,
    challenge.data,
    config.serviceOrigin,
    DESKTOP_SIGN_IN_PATH,
    "Sign in to Sigo Desktop",
  );
}

export function redirectCliSignIn(request: Request, config: AccountServiceConfig): Response {
  const params = cliSignInParams(request);
  if (!params) return new Response(null, { status: 404 });
  const providers = (["github", "google", "apple"] as const).filter((provider) =>
    provider === "apple" ? Boolean(config.apple) : Boolean(config.providers[provider]),
  );
  return chooseProvider(
    providers,
    params.state,
    params.challenge,
    config.serviceOrigin,
    CLI_SIGN_IN_PATH,
    "Sign in to Sigo CLI",
  );
}

const signInResponseSchema = z.object({ url: z.url() });

/**
 * Web navigates here at top level; the service sets an OAuth state cookie on its own origin and redirects to the third-party authorization page.
 * Internally translates to better-auth's POST /sign-in/social through the handler so IP-based sign-in rate limiting still applies.
 */
export function startWebSignIn(
  auth: AuthRuntime,
  request: Request,
  provider: string,
  config: AccountServiceConfig,
): Promise<Response> {
  // Local workbench pages (loopback origins) pass their own origin to return to after sign-in; only SIGO_WEB_ORIGIN or loopback origins are accepted.
  // The landing target is written into better-auth's callbackURL and stored server-side with OAuth state so it cannot be altered on callback.
  const origin = new URL(request.url).searchParams.get(WEB_SIGN_IN_ORIGIN_PARAM);
  if (origin === null) {
    if (!config.webOrigin) return Promise.resolve(new Response(null, { status: 404 }));
    return startSignIn(auth, request, provider, WEB_HANDOFF_PATH);
  }
  if (!isAllowedWebOrigin(config.webOrigin, origin))
    return Promise.resolve(new Response(null, { status: 400 }));
  const handoff = `${WEB_HANDOFF_PATH}?${new URLSearchParams({ [WEB_SIGN_IN_ORIGIN_PARAM]: origin })}`;
  return startSignIn(auth, request, provider, handoff);
}

/** Handoff landing target: loopback origin from callbackURL or configured Web origin; re-validated and falls back to Web if invalid. */
function webLanding(request: Request, config: AccountServiceConfig): string | undefined {
  const origin = new URL(request.url).searchParams.get(WEB_SIGN_IN_ORIGIN_PARAM);
  return origin !== null && isAllowedWebOrigin(config.webOrigin, origin)
    ? origin
    : config.webOrigin;
}

/**
 * Desktop opens this URL in the system browser. Forwards state and code_challenge directly to the electron plugin:
 * it records the request on the service origin, issues an authorization code once the callback creates a session,
 * and the handoff page deep-links back to the desktop app.
 */
export function startDesktopSignIn(
  auth: AuthRuntime,
  request: Request,
  provider: string,
): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const state = desktopSignInParamSchema.safeParse(query.get("state"));
  const challenge = desktopSignInParamSchema.safeParse(query.get("code_challenge"));
  if (!state.success || !challenge.success || cliLoopbackOrigin(state.data))
    return Promise.resolve(new Response(null, { status: 404 }));
  const parsedProvider = accountProviderSchema.safeParse(provider);
  if (!parsedProvider.success) return Promise.resolve(new Response(null, { status: 404 }));
  const electronQuery = new URLSearchParams({
    client_id: DESKTOP_CLIENT_ID,
    state: state.data,
    code_challenge: challenge.data,
  });
  const handoff = `${DESKTOP_HANDOFF_PATH}?${new URLSearchParams({ provider: parsedProvider.data })}`;
  return startSignIn(auth, request, parsedProvider.data, handoff, electronQuery);
}

function cliSignInParams(request: Request) {
  if (request.method !== "GET") return;
  const query = new URL(request.url).searchParams;
  const state = query.get("state");
  const challenge = query.get("code_challenge");
  if (!state || !cliLoopbackOrigin(state) || !challenge || !/^[A-Za-z0-9_-]{43}$/.test(challenge))
    return;
  return { state, challenge };
}

export function startCliSignIn(
  auth: AuthRuntime,
  request: Request,
  provider: string,
): Promise<Response> {
  const params = cliSignInParams(request);
  if (!params) return Promise.resolve(new Response(null, { status: 404 }));
  const query = new URLSearchParams({
    client_id: DESKTOP_CLIENT_ID,
    state: params.state,
    code_challenge: params.challenge,
  });
  const handoff = `${CLI_HANDOFF_PATH}?${new URLSearchParams({ state: params.state })}`;
  return startSignIn(auth, request, provider, handoff, query);
}

export async function completeCliSignIn(auth: AuthRuntime, request: Request): Promise<Response> {
  const headers = new Headers({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  const query = new URL(request.url).searchParams;
  const state = query.get("state");
  const origin = state && cliLoopbackOrigin(state);
  if (request.method !== "GET" || !origin) return new Response(null, { status: 404, headers });
  const code = query.has("error") ? undefined : readDesktopCode(request);
  if (code && decodePkceAuthorizationCode(code)?.state !== state)
    return new Response(null, { status: 400, headers });
  if (code) {
    const cookies = await auth.cookies();
    expireCookies(headers, [cookies.session, cookies.state, cookies.transferToken]);
    expireCookies(
      headers,
      [{ name: DESKTOP_CODE_COOKIE, attributes: cookies.session.attributes }],
      false,
    );
  }
  const target = new URL(CLI_CALLBACK_PATH, origin);
  const fragment = new URLSearchParams();
  if (code) fragment.set("code", code);
  else if (state) fragment.set("error", state);
  target.hash = fragment.toString();
  headers.set("Location", target.href);
  return new Response(null, { status: 302, headers });
}

export async function startSignIn(
  auth: AuthRuntime,
  request: Request,
  provider: string,
  handoffPath: string,
  query?: URLSearchParams,
): Promise<Response> {
  const parsed = accountProviderSchema.safeParse(provider);
  if (request.method !== "GET" || !parsed.success) return new Response(null, { status: 404 });
  const headers = new Headers({ "Content-Type": "application/json" });
  const ip = request.headers.get("cf-connecting-ip");
  if (ip) headers.set("cf-connecting-ip", ip);
  const response = await auth.handler(
    new Request(
      new URL(`${ACCOUNT_AUTH_PATH}/sign-in/social${query ? `?${query}` : ""}`, request.url),
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          provider: parsed.data,
          callbackURL: handoffPath,
          errorCallbackURL: handoffPath,
          disableRedirect: true,
        }),
      },
    ),
  );
  if (!response.ok) return new Response(null, { status: response.status === 429 ? 429 : 404 });
  const body = signInResponseSchema.safeParse(await response.json());
  if (!body.success) return new Response(null, { status: 502 });
  const redirect = new Headers({ Location: body.data.url, "Cache-Control": "no-store" });
  for (const cookie of response.headers.getSetCookie()) redirect.append("Set-Cookie", cookie);
  return new Response(null, { status: 302, headers: redirect });
}

/**
 * Landing point after OAuth callback: converts the service-origin cookie session into a one-time token in the Web URL fragment
 * and clears service-origin cookies. Lands on the configured Web origin or the loopback origin registered at sign-in start (`webLanding`),
 * using only the origin without accepting any path.
 */
export async function completeWebSignIn(
  auth: AuthRuntime,
  request: Request,
  config: AccountServiceConfig,
): Promise<Response> {
  const headers = new Headers({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  const cookies = await auth.cookies();
  // Clear session and OAuth state cookies on the service origin: on success the session has been handed off to Web, and on failure no residue remains.
  expireCookies(headers, [cookies.session, cookies.state]);
  const landing = webLanding(request, config);
  if (!landing) return new Response(null, { status: 404, headers });
  const target = new URL("/", landing);
  target.searchParams.set("service", config.serviceOrigin);
  const failed = new URL(request.url).searchParams.has("error");
  const account = failed ? undefined : await auth.authenticate(request.headers);
  if (account?.credentialClass === "session") {
    const token = await auth.oneTimeToken(request.headers);
    target.hash = new URLSearchParams({ handoff: token }).toString();
  } else {
    target.hash = "error=sign_in_failed";
  }
  headers.set("Location", target.href);
  return new Response(null, { status: 302, headers });
}

/**
 * Landing point after OAuth callback: reads the authorization code cookie written by the electron plugin on the service origin
 * and clears all service-origin cookies. When `config.webOrigin` is configured, also issues a one-time Web handoff token for the
 * same account and redirects to `${webOrigin}/desktop/connected` with both credentials in the URL fragment (decision 0104);
 * when no Web origin is configured (self-hosted without Web), falls back to the direct `sh.sigo.desktop:` deep link.
 */
export async function completeDesktopSignIn(
  auth: AuthRuntime,
  request: Request,
  config: AccountServiceConfig,
): Promise<Response> {
  const cookies = await auth.cookies();
  const headers = new Headers({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  expireCookies(headers, [cookies.session, cookies.state, cookies.transferToken]);
  expireCookies(
    headers,
    [{ name: DESKTOP_CODE_COOKIE, attributes: cookies.session.attributes }],
    false,
  );
  const query = new URL(request.url).searchParams;
  const code = query.has("error") ? undefined : readDesktopCode(request);
  const provider = accountProviderSchema.safeParse(query.get("provider"));
  const errorCode = normalizeDesktopErrorCode(query.get("error"));

  if (!config.webOrigin) {
    const location = code
      ? buildDesktopCallbackUrl(code, provider.success ? provider.data : undefined)
      : buildDesktopCallbackErrorUrl(errorCode);
    headers.set("Location", location);
    return new Response(null, { status: 302, headers });
  }

  const target = new URL(DESKTOP_CONNECTED_PATH, config.webOrigin);
  target.searchParams.set("service", config.serviceOrigin);
  if (code) {
    let webToken: string | undefined;
    try {
      const account = await auth.authenticate(request.headers);
      if (account?.credentialClass === "session") {
        webToken = await auth.oneTimeToken(request.headers);
      }
    } catch {
      // Still land on Connected to Sigo with the Desktop authorization code so Desktop can finish signing in (`webFailed` state).
    }
    const fragment = new URLSearchParams({ token: code });
    if (webToken) fragment.set("handoff", webToken);
    else fragment.set("web_error", "1");
    if (provider.success) fragment.set("provider", provider.data);
    target.hash = fragment.toString();
  } else {
    target.hash = new URLSearchParams({ error: errorCode }).toString();
  }
  headers.set("Location", target.href);
  return new Response(null, { status: 302, headers });
}
