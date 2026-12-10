import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";

import {
  DESKTOP_CONNECTED_PATH,
  DESKTOP_SIGN_IN_CHALLENGE_PARAM,
  DESKTOP_SIGN_IN_PATH,
  DESKTOP_SIGN_IN_STATE_PARAM,
  readDesktopConnectedHandoff,
} from "@sigo/accounts/contract";

import { GITHUB_AUTHORIZE_URL, type fakeGitHub } from "./fake-github.ts";
import { CookieJar, type TestService } from "./service.ts";

/** PKCE parameters generated when desktop initiates sign-in (RFC 7636 S256). */
export function createDesktopPkce() {
  const verifier = randomBytes(32).toString("base64url");
  return {
    verifier,
    challenge: createHash("sha256").update(verifier).digest("base64url"),
    state: randomBytes(12).toString("base64url"),
  };
}

/** Exchanges a Desktop authorization code and PKCE verifier via `/api/auth/electron/token`. */
export function exchangeDesktopToken(
  service: TestService,
  body: { token: string; state: string; code_verifier: string },
) {
  return service.fetch("/api/auth/electron/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/**
 * Walks desktop sign-in as the system browser would: open the sign-in URL given by desktop ->
 * (if provider-less, follow redirect to Web `/login` and choose GitHub) -> GitHub authorize -> callback -> handoff page.
 * When `service.webOrigin` is configured, the service redirects to `${webOrigin}/desktop/connected#...` and this helper
 * returns both that `landing` URL, the `webHandoff` token, and the derived `sh.sigo.desktop:` `deepLink` so existing
 * Desktop callers continue working unchanged; when no Web origin is configured, `landing` and `deepLink` are the direct deep link.
 */
export async function followDesktopSignIn(
  service: TestService,
  github: ReturnType<typeof fakeGitHub>,
  signInUrl: string | URL,
) {
  const jar = new CookieJar();
  let url = new URL(signInUrl, service.origin);
  assert.equal(url.origin, service.origin.origin);
  if (url.pathname === DESKTOP_SIGN_IN_PATH) {
    const chooser = await service.fetch(url.pathname + url.search);
    assert.equal(chooser.status, 302);
    const webLogin = new URL(chooser.headers.get("location") ?? "");
    assert.equal(webLogin.pathname, "/login");
    assert.equal(webLogin.searchParams.get("service"), service.origin.origin);
    const desktopState = webLogin.searchParams.get(DESKTOP_SIGN_IN_STATE_PARAM);
    const codeChallenge = webLogin.searchParams.get(DESKTOP_SIGN_IN_CHALLENGE_PARAM);
    assert.ok(desktopState && codeChallenge, "Desktop sign-in redirect must include PKCE params");
    url = new URL(`${DESKTOP_SIGN_IN_PATH}/github`, service.origin);
    url.searchParams.set("state", desktopState);
    url.searchParams.set("code_challenge", codeChallenge);
  }
  const start = await service.fetch(url.pathname + url.search);
  assert.equal(start.status, 302);
  jar.store(start);
  const authorize = new URL(start.headers.get("location") ?? "");
  assert.equal(authorize.origin + authorize.pathname, GITHUB_AUTHORIZE_URL);
  const callback = new URL(authorize.searchParams.get("redirect_uri") ?? "");
  callback.searchParams.set("code", github.authorize());
  callback.searchParams.set("state", authorize.searchParams.get("state") ?? "");

  let next = callback;
  for (let hop = 0; next.origin === service.origin.origin; hop++) {
    assert.ok(hop < 4, "Too many redirects inside service origin");
    const response = await service.fetch(next.pathname + next.search, {
      headers: { cookie: jar.header() },
    });
    assert.equal(response.status, 302, `${next.pathname} should redirect`);
    jar.store(response);
    next = new URL(response.headers.get("location") ?? "", service.origin);
  }

  if (
    service.webOrigin &&
    next.origin === service.webOrigin &&
    next.pathname === DESKTOP_CONNECTED_PATH
  ) {
    const connected = readDesktopConnectedHandoff(next.hash);
    assert.ok(connected, `Connected landing missing handoff fragment: ${next.href}`);
    return {
      landing: next.href,
      deepLink: connected.deepLink,
      ...(connected.kind === "code" &&
        connected.webHandoff && { webHandoff: connected.webHandoff }),
      cookies: jar.header(),
    };
  }
  return { landing: next.href, deepLink: next.href, cookies: jar.header() };
}
