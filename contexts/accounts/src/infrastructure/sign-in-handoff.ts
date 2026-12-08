import { eq } from "drizzle-orm";
import { z } from "zod";

import {
  ACCOUNT_AUTH_PATH,
  accountProviderSchema,
  appleNativeSignInSchema,
  DESKTOP_CALLBACK_URL,
  DESKTOP_CLIENT_ID,
  DESKTOP_HANDOFF_PATH,
  DESKTOP_SIGN_IN_CHALLENGE_PARAM,
  DESKTOP_SIGN_IN_STATE_PARAM,
  desktopSignInParamSchema,
  isAllowedWebOrigin,
  WEB_HANDOFF_PATH,
  WEB_SIGN_IN_ORIGIN_PARAM,
} from "../contract.ts";
import { signInNatively, storeAppleRefreshToken } from "./apple.ts";
import {
  DESKTOP_CODE_COOKIE,
  type AccountsDatabase,
  type AccountServiceConfig,
  type AuthCookie,
  type AuthRuntime,
} from "./auth.ts";
import { readJsonBody } from "./http.ts";
import { accountSessions } from "./schema.ts";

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
  if (origin === null) return startSignIn(auth, request, provider, WEB_HANDOFF_PATH);
  if (!isAllowedWebOrigin(config.webOrigin, origin))
    return Promise.resolve(new Response(null, { status: 400 }));
  const handoff = `${WEB_HANDOFF_PATH}?${new URLSearchParams({ [WEB_SIGN_IN_ORIGIN_PARAM]: origin })}`;
  return startSignIn(auth, request, provider, handoff);
}

/** Handoff landing target: loopback origin from callbackURL or configured Web origin; re-validated and falls back to Web if invalid. */
function webLanding(request: Request, config: AccountServiceConfig): string {
  const origin = new URL(request.url).searchParams.get(WEB_SIGN_IN_ORIGIN_PARAM);
  return origin !== null && isAllowedWebOrigin(config.webOrigin, origin)
    ? origin
    : config.webOrigin;
}

/**
 * Desktop opens `/v1/desktop/sign-in?state=&code_challenge=` in the system browser without pre-selecting a provider (decision 0080).
 * Validates PKCE parameters and redirects to the configured Web `/login` page where the user picks a provider (ADR-0002: Worker never serves HTML).
 */
export function redirectDesktopSignIn(request: Request, config: AccountServiceConfig): Response {
  if (request.method !== "GET") return new Response(null, { status: 404 });
  const query = new URL(request.url).searchParams;
  const state = desktopSignInParamSchema.safeParse(query.get("state"));
  const challenge = desktopSignInParamSchema.safeParse(query.get("code_challenge"));
  if (!state.success || !challenge.success) return new Response(null, { status: 404 });
  const target = new URL("/login", config.webOrigin);
  target.searchParams.set("service", config.serviceOrigin);
  target.searchParams.set(DESKTOP_SIGN_IN_STATE_PARAM, state.data);
  target.searchParams.set(DESKTOP_SIGN_IN_CHALLENGE_PARAM, challenge.data);
  return new Response(null, {
    status: 302,
    headers: { Location: target.href, "Cache-Control": "no-store" },
  });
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
  if (!state.success || !challenge.success)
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

async function startSignIn(
  auth: AuthRuntime,
  request: Request,
  provider: string,
  handoffPath: string,
  query?: URLSearchParams,
) {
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
  const target = new URL("/", webLanding(request, config));
  target.searchParams.set("service", config.serviceOrigin);
  const headers = new Headers({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  const cookies = await auth.cookies();
  // Clear session and OAuth state cookies on the service origin: on success the session has been handed off to Web, and on failure no residue remains.
  expireCookies(headers, [cookies.session, cookies.state]);
  const failed = new URL(request.url).searchParams.has("error");
  const account = failed ? undefined : await auth.sessionAccount(request.headers);
  if (account) {
    const token = await auth.oneTimeToken(request.headers);
    target.hash = new URLSearchParams({ handoff: token }).toString();
  } else {
    target.hash = "error=sign_in_failed";
  }
  headers.set("Location", target.href);
  return new Response(null, { status: 302, headers });
}

/** Clears cookies on the service origin (Max-Age=0) so no session or intermediate state remains in the browser after handoff. */
function expireCookies(headers: Headers, cookies: AuthCookie[], httpOnly = true) {
  for (const cookie of cookies)
    headers.append(
      "Set-Cookie",
      `${cookie.name}=; Path=/; Max-Age=0;${httpOnly ? " HttpOnly;" : ""} SameSite=Lax${cookie.attributes.secure ? "; Secure" : ""}`,
    );
}

function readCookie(request: Request, name: string) {
  for (const pair of (request.headers.get("cookie") ?? "").split(";")) {
    const at = pair.indexOf("=");
    if (at > 0 && pair.slice(0, at).trim() === name) return pair.slice(at + 1).trim();
  }
}

/** The authorization code written by the plugin is URL-encoded padded base64url; the deep link carries the unpadded form. */
function readDesktopCode(request: Request) {
  const raw = readCookie(request, DESKTOP_CODE_COOKIE);
  if (!raw || !/^[A-Za-z0-9_-]{16,1024}(%3D){0,2}$/.test(raw)) return;
  return raw.replace(/(%3D)+$/, "");
}

/**
 * Landing point after OAuth callback: the electron plugin has written the authorization code cookie (base64url JSON {identifier,state})
 * on the service origin; puts it verbatim in the deep-link fragment for desktop and clears the session and intermediate cookies on the service origin.
 * The source session row stays valid until desktop redeems it (required by the plugin), while its cookie is gone from the browser.
 * Always lands on the fixed desktop callback URL.
 */
export async function completeDesktopSignIn(
  auth: AuthRuntime,
  request: Request,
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
  const fragment = code
    ? `token=${code}${provider.success ? `&provider=${provider.data}` : ""}`
    : "error=sign_in_failed";
  headers.set("Location", `${DESKTOP_CALLBACK_URL}#${fragment}`);
  return new Response(null, { status: 302, headers });
}
