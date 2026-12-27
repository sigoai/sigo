// Interactive Web sign-in through fake GitHub OAuth, ending with the Bearer account session Web holds.
// Shared by tests that need a real OAuth-created account (e.g. personal access tokens) rather than a D1-seeded one.
import assert from "node:assert/strict";

import { GITHUB_AUTHORIZE_URL, type fakeGitHub } from "./fake-github.ts";
import { CookieJar, type TestService } from "./service.ts";

/** Walks Service -> GitHub authorize -> callback -> handoff page -> Web, then redeems the handoff for a Bearer session token. */
export async function signInOnWeb(
  service: TestService,
  github: ReturnType<typeof fakeGitHub>,
  /** Loopback page to sign in from; defaults to the configured Web origin. */
  loopbackOrigin?: string,
): Promise<string> {
  const jar = new CookieJar();
  const query = loopbackOrigin ? `?${new URLSearchParams({ origin: loopbackOrigin })}` : "";
  const start = await service.fetch(`/v1/web/sign-in/github${query}`);
  assert.equal(start.status, 302);
  jar.store(start);
  const authorize = new URL(start.headers.get("location") ?? "");
  assert.equal(authorize.origin + authorize.pathname, GITHUB_AUTHORIZE_URL);
  const callback = new URL(authorize.searchParams.get("redirect_uri") ?? "");
  callback.searchParams.set("code", github.authorize());
  callback.searchParams.set("state", authorize.searchParams.get("state") ?? "");

  let next = callback;
  for (let hop = 0; next.origin === service.origin.origin; hop++) {
    assert.ok(hop < 4, "too many redirects inside the Service origin");
    const response = await service.fetch(next.pathname + next.search, {
      headers: { cookie: jar.header() },
    });
    assert.equal(response.status, 302, `${next.pathname} should redirect`);
    jar.store(response);
    next = new URL(response.headers.get("location") ?? "", service.origin);
  }
  const handoff = new URLSearchParams(next.hash.slice(1)).get("handoff");
  assert.ok(handoff, "sign-in should hand a one-time token to Web");
  const redeemed = await service.fetch("/api/auth/one-time-token/verify", {
    method: "POST",
    headers: { Origin: loopbackOrigin ?? service.webOrigin, "Content-Type": "application/json" },
    body: JSON.stringify({ token: handoff }),
  });
  assert.equal(redeemed.status, 200);
  const bearer = redeemed.headers.get("set-auth-token");
  assert.ok(bearer);
  return bearer;
}
