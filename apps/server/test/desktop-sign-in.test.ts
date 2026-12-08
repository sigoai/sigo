import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";

import { DESKTOP_CALLBACK_URL, readDesktopHandoff } from "@sigo/accounts/contract";
import { afterEach, describe, test } from "vitest";

import { followDesktopSignIn } from "./desktop.ts";
import { fakeGitHub } from "./fake-github.ts";
import { startService, type TestService } from "./service.ts";

/** PKCE parameters generated when desktop initiates sign-in (RFC 7636 S256). */
function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return {
    verifier,
    challenge: createHash("sha256").update(verifier).digest("base64url"),
    state: randomBytes(12).toString("base64url"),
  };
}

function signInFromDesktop(
  service: TestService,
  github: ReturnType<typeof fakeGitHub>,
  params: { state: string; challenge: string },
) {
  return followDesktopSignIn(
    service,
    github,
    `/v1/desktop/sign-in/github?state=${params.state}&code_challenge=${params.challenge}`,
  );
}

function exchange(
  service: TestService,
  body: { token: string; state: string; code_verifier: string },
) {
  return service.fetch("/api/auth/electron/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// Seam 1: desktop sign-in uses @better-auth/electron auth code + PKCE exchange; the deep link carries only the code, and only the desktop holding the verifier can redeem a session.
describe("桌面登录", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  test("GitHub 登录后深链回到桌面，桌面用 verifier 换到 Bearer 会话，授权码只能兑换一次", async () => {
    const github = fakeGitHub();
    service = await startService({ outbound: github.outbound });
    const login = pkce();
    const { deepLink, cookies } = await signInFromDesktop(service, github, login);
    assert.ok(deepLink.startsWith(DESKTOP_CALLBACK_URL + "#"), deepLink);
    // After handoff, the Service origin retains no cookie session in the system browser.
    assert.equal(cookies, "");

    const handoff = readDesktopHandoff(deepLink);
    assert.equal(handoff?.kind, "code", deepLink);
    assert.ok(handoff?.kind === "code");
    assert.equal(handoff.state, login.state);

    const exchanged = await exchange(service, {
      token: handoff.code,
      state: login.state,
      code_verifier: login.verifier,
    });
    assert.equal(exchanged.status, 200);
    const { token } = (await exchanged.json()) as { token: string };
    const session = await service.fetch("/api/auth/get-session", {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(((await session.json()) as { user: { name: string } }).user.name, "Ada Lovelace");

    const replay = await exchange(service, {
      token: handoff.code,
      state: login.state,
      code_verifier: login.verifier,
    });
    assert.equal(replay.status, 404);
  });

  test("截获深链但没有 verifier 的一方换不到会话", async () => {
    const github = fakeGitHub();
    service = await startService({ outbound: github.outbound });
    const login = pkce();
    const handoff = readDesktopHandoff((await signInFromDesktop(service, github, login)).deepLink);
    assert.ok(handoff?.kind === "code");
    const stolen = await exchange(service, {
      token: handoff.code,
      state: login.state,
      code_verifier: pkce().verifier,
    });
    assert.equal(stolen.status, 400);
  });

  test("缺 PKCE 参数的登录入口不受理；授权失败时深链带回错误", async () => {
    const github = fakeGitHub();
    service = await startService({ outbound: github.outbound });
    assert.equal((await service.fetch("/v1/desktop/sign-in/github?state=abc")).status, 404);

    const failed = await service.fetch("/v1/desktop/handoff?error=access_denied");
    assert.equal(failed.status, 302);
    assert.deepEqual(readDesktopHandoff(failed.headers.get("location") ?? ""), { kind: "error" });
  });

  test("provider-less desktop sign-in redirects to the Web login page with PKCE params and completes via provider handoff", async () => {
    const github = fakeGitHub();
    service = await startService({ outbound: github.outbound });
    const login = pkce();

    // Missing PKCE parameters are rejected.
    assert.equal((await service.fetch("/v1/desktop/sign-in")).status, 404);
    assert.equal((await service.fetch(`/v1/desktop/sign-in?state=${login.state}`)).status, 404);

    // Valid PKCE parameters redirect to Web /login so the user picks the provider in the system browser.
    const entryPath = `/v1/desktop/sign-in?state=${login.state}&code_challenge=${login.challenge}`;
    const redirect = await service.fetch(entryPath);
    assert.equal(redirect.status, 302);
    const webLogin = new URL(redirect.headers.get("location") ?? "");
    assert.equal(webLogin.pathname, "/login");
    assert.equal(webLogin.searchParams.get("service"), service.origin.origin);
    assert.equal(webLogin.searchParams.get("desktop_state"), login.state);
    assert.equal(webLogin.searchParams.get("code_challenge"), login.challenge);

    // Following the provider-less entry URL completes the PKCE handoff into a desktop session.
    const { deepLink, cookies } = await followDesktopSignIn(service, github, entryPath);
    assert.equal(cookies, "");
    const handoff = readDesktopHandoff(deepLink);
    assert.ok(handoff?.kind === "code");
    assert.equal(handoff.state, login.state);
    assert.equal(handoff.provider, "github");

    const exchanged = await exchange(service, {
      token: handoff.code,
      state: login.state,
      code_verifier: login.verifier,
    });
    assert.equal(exchanged.status, 200);
  });
});
