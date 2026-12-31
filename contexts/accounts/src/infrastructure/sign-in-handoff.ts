import { eq } from "drizzle-orm";
import { z } from "zod";

import {
  ACCOUNT_AUTH_PATH,
  accountProviderSchema,
  appleNativeSignInSchema,
  isAllowedWebOrigin,
  larkProofSchema,
  readSignInConflict,
  WEB_HANDOFF_PATH,
  WEB_SIGN_IN_ORIGIN_PARAM,
  writeSignInConflict,
} from "../contract.ts";
import { signInNatively, storeAppleRefreshToken } from "./apple.ts";
import { type AccountsDatabase, type AccountServiceConfig, type AuthRuntime } from "./auth.ts";
import { readJsonBody } from "./http.ts";
import { accountSessions } from "./schema.ts";
import { expireCookies } from "./sign-in-cookies.ts";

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
  const params = new URL(request.url).searchParams;
  const origin = params.get(WEB_SIGN_IN_ORIGIN_PARAM);
  const callback = new URLSearchParams();
  if (params.get("lark") === "link") {
    callback.set("lark", "link");
    const attempt = larkProofSchema.safeParse(params.get("linkAttempt"));
    if (attempt.success) callback.set("linkAttempt", attempt.data);
  }
  if (origin === null) {
    if (!config.webOrigin) return Promise.resolve(new Response(null, { status: 404 }));
  } else {
    if (!isAllowedWebOrigin(config.webOrigin, origin))
      return Promise.resolve(new Response(null, { status: 400 }));
    callback.set(WEB_SIGN_IN_ORIGIN_PARAM, origin);
  }
  const handoff = callback.size ? `${WEB_HANDOFF_PATH}?${callback}` : WEB_HANDOFF_PATH;
  return startSignIn(auth, request, provider, handoff);
}

/** Handoff landing target: loopback origin from callbackURL or configured Web origin; re-validated and falls back to Web if invalid. */
function webLanding(request: Request, config: AccountServiceConfig): string | undefined {
  const origin = new URL(request.url).searchParams.get(WEB_SIGN_IN_ORIGIN_PARAM);
  return origin !== null && isAllowedWebOrigin(config.webOrigin, origin)
    ? origin
    : config.webOrigin;
}

const signInResponseSchema = z.object({ url: z.url() });

export async function startSignIn(
  auth: AuthRuntime,
  request: Request,
  provider: string,
  handoffPath: string,
): Promise<Response> {
  const parsed = accountProviderSchema.safeParse(provider);
  if (request.method !== "GET" || !parsed.success) return new Response(null, { status: 404 });
  const headers = new Headers({ "Content-Type": "application/json" });
  const ip = request.headers.get("cf-connecting-ip");
  if (ip) headers.set("cf-connecting-ip", ip);
  const response = await auth.handler(
    new Request(new URL(`${ACCOUNT_AUTH_PATH}/sign-in/social`, request.url), {
      method: "POST",
      headers,
      body: JSON.stringify({
        provider: parsed.data,
        callbackURL: handoffPath,
        errorCallbackURL: handoffPath,
        disableRedirect: true,
      }),
    }),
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
  const params = new URL(request.url).searchParams;
  const failed = params.has("error");
  const account = failed ? undefined : await auth.authenticate(request.headers);
  if (account?.credentialClass === "session") {
    const token = await auth.oneTimeToken(request.headers);
    const fragment = new URLSearchParams({ handoff: token });
    const attempt = larkProofSchema.safeParse(params.get("linkAttempt"));
    if (params.get("lark") === "link" && attempt.success) fragment.set("linkAttempt", attempt.data);
    target.hash = fragment.toString();
  } else {
    const fragment = new URLSearchParams({ error: "sign_in_failed" });
    const conflict = readSignInConflict(params);
    if (conflict) writeSignInConflict(fragment, conflict);
    target.hash = fragment.toString();
  }
  headers.set("Location", target.href);
  return new Response(null, { status: 302, headers });
}
