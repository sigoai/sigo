import assert from "node:assert/strict";

import {
  accountSessionSchema,
  buildDesktopCallbackUrl,
  checkServiceMetadata,
  decodePkceAuthorizationCode,
  DESKTOP_CALLBACK_URL,
  DESKTOP_CONNECTED_PATH,
  INVALID_PERSONAL_ACCESS_TOKEN_CODE,
  PERSONAL_ACCESS_TOKEN_FORBIDDEN_CODE,
  readDesktopConnectedHandoff,
  readDesktopHandoff,
  readWebHandoff,
  serviceMetadataSchema,
} from "@sigo/accounts/contract";
import { ACCOUNT_ENVIRONMENTS_PATH } from "@sigo/relay/contract";
import { afterEach, describe, test } from "vitest";

import { createTestAccount } from "./accounts.ts";
import { createDesktopPkce, exchangeDesktopToken, followDesktopSignIn } from "./desktop.ts";
import { DEFAULT_GITHUB_USER, fakeGitHub, GITHUB_AUTHORIZE_URL } from "./fake-github.ts";
import { created as createPersonalAccessToken } from "./personal-access-tokens.ts";
import { CookieJar, startService, type TestService } from "./service.ts";
import { signInOnWeb } from "./web-sign-in.ts";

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

// Seam 1: desktop sign-in uses @better-auth/electron auth code + PKCE exchange; when SIGO_WEB_ORIGIN is configured,
// the handoff lands on Web `/desktop/connected` with both the PKCE-bound desktop auth code and a one-time Web token.
describe("desktop sign-in", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  test("with configured webOrigin, desktop handoff redirects to Connected to Sigo with single-use Desktop auth code and Web token yielding independent sessions", async () => {
    const avatarUrl = "https://avatars.example.test/ada.png";
    const github = fakeGitHub({ ...DEFAULT_GITHUB_USER, avatarUrl });
    service = await startService({
      outbound: github.outbound,
      bindings: {
        SIGO_EXPLAINERS_ENABLED: "true",
        SIGO_PUBLIC_EXPLAINERS_ENABLED: "true",
        SIGO_PUBLIC_EXPLAINERS_ORIGIN: "https://pages.sigo.sh",
      },
    });
    const login = createDesktopPkce();
    const result = await signInFromDesktop(service, github, login);
    assert.equal(result.cookies, "");

    const landing = new URL(result.landing);
    assert.equal(landing.origin, service.webOrigin);
    assert.equal(landing.pathname, DESKTOP_CONNECTED_PATH);
    assert.equal(landing.searchParams.get("service"), service.origin.origin);

    const connected = readDesktopConnectedHandoff(landing.hash);
    assert.equal(connected?.kind, "code", landing.hash);
    assert.ok(connected?.kind === "code");
    assert.equal(connected.provider, "github");
    assert.ok(connected.webHandoff);
    assert.deepEqual(readWebHandoff(landing.hash), { kind: "token", token: connected.webHandoff });

    const handoff = readDesktopHandoff(result.deepLink);
    assert.ok(handoff?.kind === "code");
    assert.equal(handoff.state, login.state);
    assert.equal(handoff.provider, "github");

    // Redeem both tokens -> two distinct Account sessions for the same account.
    const desktopExchanged = await exchangeDesktopToken(service, {
      token: handoff.code,
      state: login.state,
      code_verifier: login.verifier,
    });
    assert.equal(desktopExchanged.status, 200);
    const { token: desktopToken } = (await desktopExchanged.json()) as { token: string };

    const webVerified = await service.fetch("/api/auth/one-time-token/verify", {
      method: "POST",
      headers: { Origin: service.webOrigin, "Content-Type": "application/json" },
      body: JSON.stringify({ token: connected.webHandoff }),
    });
    assert.equal(webVerified.status, 200);
    const webToken = webVerified.headers.get("set-auth-token");
    assert.ok(webToken);
    assert.notEqual(webToken, desktopToken);

    // Both tokens are single-use.
    assert.equal(
      (
        await exchangeDesktopToken(service, {
          token: handoff.code,
          state: login.state,
          code_verifier: login.verifier,
        })
      ).status,
      404,
    );
    assert.equal(
      (
        await service.fetch("/api/auth/one-time-token/verify", {
          method: "POST",
          headers: { Origin: service.webOrigin, "Content-Type": "application/json" },
          body: JSON.stringify({ token: connected.webHandoff }),
        })
      ).status,
      400,
    );

    // Both sessions read the same account, including avatar image.
    const webSession = accountSessionSchema.parse(
      await (
        await service.fetch("/api/auth/get-session", {
          headers: { Origin: service.webOrigin, Authorization: `Bearer ${webToken}` },
        })
      ).json(),
    );
    assert.equal(webSession?.user.name, "Ada Lovelace");
    assert.equal(webSession?.user.email, "ada@example.test");
    assert.equal(webSession?.user.image, avatarUrl);

    const desktopSession = accountSessionSchema.parse(
      await (
        await service.fetch("/api/auth/get-session", {
          headers: { Authorization: `Bearer ${desktopToken}` },
        })
      ).json(),
    );
    assert.equal(desktopSession?.user.id, webSession?.user.id);
    assert.equal(desktopSession?.user.image, avatarUrl);

    const draft = await service.fetch("/v1/explainers", {
      method: "POST",
      headers: { Authorization: `Bearer ${webToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Public review test",
        html: "<p>Architecture</p>",
        sourceNote: "Code.",
      }),
    });
    assert.equal(draft.status, 201);
    const { id } = (await draft.json()) as { id: string };
    for (const token of [webToken, desktopToken]) {
      const reviewed = await service.fetch(`/v1/explainers/${id}/public-link`, {
        method: "POST",
        headers: {
          Origin: service.webOrigin,
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action: "review", author: false }),
      });
      assert.equal(reviewed.status, 200);
    }

    // Establishing the Web Account session never creates a Trusted device or links any computer.
    const environmentsResponse = await service.fetch(ACCOUNT_ENVIRONMENTS_PATH, {
      headers: { Origin: service.webOrigin, Authorization: `Bearer ${webToken}` },
    });
    assert.equal(environmentsResponse.status, 200);
    assert.deepEqual(
      ((await environmentsResponse.json()) as { environments: unknown[] }).environments,
      [],
    );
    const deviceAuthCount = await (
      await service.d1()
    )
      .prepare("SELECT COUNT(*) AS count FROM device_authorizations")
      .first<{ count: number }>();
    assert.equal(deviceAuthCount?.count ?? 0, 0);

    // Revoking Web session does not revoke Desktop session.
    const webSignedOut = await service.fetch("/api/auth/sign-out", {
      method: "POST",
      headers: {
        Origin: service.webOrigin,
        Authorization: `Bearer ${webToken}`,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    assert.equal(webSignedOut.status, 200);

    assert.equal(
      await (
        await service.fetch("/api/auth/get-session", {
          headers: { Origin: service.webOrigin, Authorization: `Bearer ${webToken}` },
        })
      ).json(),
      null,
    );
    const desktopAfterWebSignOut = accountSessionSchema.parse(
      await (
        await service.fetch("/api/auth/get-session", {
          headers: { Authorization: `Bearer ${desktopToken}` },
        })
      ).json(),
    );
    assert.equal(desktopAfterWebSignOut?.user.name, "Ada Lovelace");

    // Start a second sign-in to verify the reverse direction: revoking Desktop session does not revoke Web session.
    const second = createDesktopPkce();
    const secondResult = await signInFromDesktop(service, github, second);
    const secondDesktopHandoff = readDesktopHandoff(secondResult.deepLink);
    assert.ok(secondDesktopHandoff?.kind === "code");
    assert.ok(secondResult.webHandoff);
    const secondDesktopToken = (
      (await (
        await exchangeDesktopToken(service, {
          token: secondDesktopHandoff.code,
          state: second.state,
          code_verifier: second.verifier,
        })
      ).json()) as { token: string }
    ).token;
    const secondWebToken = (
      await service.fetch("/api/auth/one-time-token/verify", {
        method: "POST",
        headers: { Origin: service.webOrigin, "Content-Type": "application/json" },
        body: JSON.stringify({ token: secondResult.webHandoff }),
      })
    ).headers.get("set-auth-token");
    assert.ok(secondWebToken);

    const desktopSignedOut = await service.fetch("/api/auth/sign-out", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secondDesktopToken}`,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    assert.equal(desktopSignedOut.status, 200);
    assert.equal(
      await (
        await service.fetch("/api/auth/get-session", {
          headers: { Authorization: `Bearer ${secondDesktopToken}` },
        })
      ).json(),
      null,
    );
    const webAfterDesktopSignOut = accountSessionSchema.parse(
      await (
        await service.fetch("/api/auth/get-session", {
          headers: { Origin: service.webOrigin, Authorization: `Bearer ${secondWebToken}` },
        })
      ).json(),
    );
    assert.equal(webAfterDesktopSignOut?.user.name, "Ada Lovelace");
  });

  test("without configured webOrigin, desktop handoff falls back to direct deep link and ignores loopback origin", async () => {
    const github = fakeGitHub();
    service = await startService({ webOrigin: null, outbound: github.outbound });

    const metaResponse = await service.fetch("/.well-known/sigo");
    assert.equal(metaResponse.status, 200);
    const rawMeta = (await metaResponse.json()) as unknown;
    const metadata = serviceMetadataSchema.parse(rawMeta);
    assert.equal(metadata.web, undefined);
    // Clients without a Web origin (Desktop/mobile) and loopback pages can still use the service; hosted non-loopback Web origins are rejected.
    assert.equal(checkServiceMetadata(service.origin, rawMeta).ok, true);
    assert.equal(checkServiceMetadata(service.origin, rawMeta, "http://127.0.0.1:4173").ok, true);
    assert.deepEqual(checkServiceMetadata(service.origin, rawMeta, "https://app.sigo.test"), {
      ok: false,
      reason: "web_not_allowed",
    });

    // Without webOrigin and with multiple providers enabled, provider-less entry serves a minimal safe HTML chooser.
    const login = createDesktopPkce();
    const chooserResponse = await service.fetch(
      `/v1/desktop/sign-in?state=${login.state}&code_challenge=${login.challenge}&computer=${encodeURIComponent('Work <"Mac">')}`,
    );
    assert.equal(chooserResponse.status, 200);
    assert.equal(chooserResponse.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(chooserResponse.headers.get("cache-control"), "no-store");
    assert.equal(chooserResponse.headers.get("x-content-type-options"), "nosniff");
    assert.ok(
      chooserResponse.headers.get("content-security-policy")?.includes("default-src 'none'"),
    );
    const chooserHtml = await chooserResponse.text();
    const expectedGitHubHref = `/v1/desktop/sign-in/github?state=${login.state}&amp;code_challenge=${login.challenge}`;
    const expectedGoogleHref = `/v1/desktop/sign-in/google?state=${login.state}&amp;code_challenge=${login.challenge}`;
    assert.ok(chooserHtml.includes(`href="${expectedGitHubHref}"`), chooserHtml);
    assert.ok(chooserHtml.includes(`href="${expectedGoogleHref}"`), chooserHtml);
    assert.equal(chooserHtml.includes("computer="), false);

    // Following the GitHub link from the HTML chooser completes Desktop-only sign-in via PKCE.
    const { landing, deepLink, webHandoff, cookies } = await followDesktopSignIn(
      service,
      github,
      expectedGitHubHref.replaceAll("&amp;", "&"),
    );
    assert.equal(cookies, "");
    assert.equal(webHandoff, undefined);
    assert.equal(landing, deepLink);
    assert.ok(deepLink.startsWith(DESKTOP_CALLBACK_URL + "#"), deepLink);

    const handoff = readDesktopHandoff(deepLink);
    assert.ok(handoff?.kind === "code");
    assert.equal(handoff.state, login.state);

    const exchanged = await exchangeDesktopToken(service, {
      token: handoff.code,
      state: login.state,
      code_verifier: login.verifier,
    });
    assert.equal(exchanged.status, 200);

    // Failure without webOrigin still deep-links directly to Desktop with an error code.
    const failed = await service.fetch(
      "/v1/desktop/handoff?error=access_denied&origin=http://127.0.0.1:4173",
    );
    assert.equal(failed.status, 302);
    const failedLocation = failed.headers.get("location") ?? "";
    assert.equal(failedLocation, `${DESKTOP_CALLBACK_URL}#error=access_denied`);
    assert.deepEqual(readDesktopHandoff(failedLocation), { kind: "error" });
  });

  test("without configured webOrigin and with a single enabled provider, provider-less entry redirects directly to that provider and completes Desktop sign-in", async () => {
    const github = fakeGitHub();
    service = await startService({
      webOrigin: null,
      outbound: github.outbound,
      bindings: { GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "" },
    });
    const login = createDesktopPkce();
    const redirect = await service.fetch(
      `/v1/desktop/sign-in?state=${login.state}&code_challenge=${login.challenge}&computer=Work%20Mac`,
    );
    assert.equal(redirect.status, 302);
    assert.equal(redirect.headers.get("cache-control"), "no-store");
    const target = new URL(redirect.headers.get("location") ?? "", service.origin);
    assert.equal(target.pathname, "/v1/desktop/sign-in/github");
    assert.equal(target.searchParams.get("state"), login.state);
    assert.equal(target.searchParams.get("code_challenge"), login.challenge);
    assert.equal(target.searchParams.get("computer"), null);

    const { landing, deepLink, webHandoff, cookies } = await followDesktopSignIn(
      service,
      github,
      target.pathname + target.search,
    );
    assert.equal(cookies, "");
    assert.equal(webHandoff, undefined);
    assert.equal(landing, deepLink);
    const handoff = readDesktopHandoff(deepLink);
    assert.ok(handoff?.kind === "code");
    assert.equal(handoff.state, login.state);
    const exchanged = await exchangeDesktopToken(service, {
      token: handoff.code,
      state: login.state,
      code_verifier: login.verifier,
    });
    assert.equal(exchanged.status, 200);
  });

  test("without configured webOrigin and with zero enabled providers, provider-less entry returns 404", async () => {
    service = await startService({
      webOrigin: null,
      bindings: {
        GITHUB_CLIENT_ID: "",
        GITHUB_CLIENT_SECRET: "",
        GOOGLE_CLIENT_ID: "",
        GOOGLE_CLIENT_SECRET: "",
      },
    });
    const login = createDesktopPkce();
    const response = await service.fetch(
      `/v1/desktop/sign-in?state=${login.state}&code_challenge=${login.challenge}`,
    );
    assert.equal(response.status, 404);
  });

  test("malformed non-empty SIGO_WEB_ORIGIN fails closed on account routes", async () => {
    service = await startService({ bindings: { SIGO_WEB_ORIGIN: "not-a-valid-origin" } });
    const response = await service.fetch("/.well-known/sigo");
    assert.equal(response.status, 404);
  });

  test("intercepted authorization code without matching PKCE verifier cannot redeem a session", async () => {
    const github = fakeGitHub();
    service = await startService({ outbound: github.outbound });
    const login = createDesktopPkce();
    const handoff = readDesktopHandoff((await signInFromDesktop(service, github, login)).deepLink);
    assert.ok(handoff?.kind === "code");
    const stolen = await exchangeDesktopToken(service, {
      token: handoff.code,
      state: login.state,
      code_verifier: createDesktopPkce().verifier,
    });
    assert.equal(stolen.status, 400);
  });

  test("missing PKCE parameters are rejected; OAuth failure redirects to Connected to Sigo with error code in fragment", async () => {
    const github = fakeGitHub();
    service = await startService({ outbound: github.outbound });
    assert.equal((await service.fetch("/v1/desktop/sign-in/github?state=abc")).status, 404);

    const failed = await service.fetch("/v1/desktop/handoff?error=access_denied");
    assert.equal(failed.status, 302);
    const location = new URL(failed.headers.get("location") ?? "");
    assert.equal(location.origin, service.webOrigin);
    assert.equal(location.pathname, DESKTOP_CONNECTED_PATH);
    assert.equal(location.searchParams.get("service"), service.origin.origin);
    assert.deepEqual(readDesktopConnectedHandoff(location.hash), {
      kind: "error",
      error: "access_denied",
      deepLink: `${DESKTOP_CALLBACK_URL}#error=access_denied`,
    });
  });

  test("provider-less desktop sign-in redirects to the Web login page with PKCE params and completes via provider handoff", async () => {
    const github = fakeGitHub();
    service = await startService({ outbound: github.outbound });
    const login = createDesktopPkce();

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

    // Following the provider-less entry URL completes the PKCE handoff into both Desktop and Web sessions.
    const { landing, deepLink, webHandoff, cookies } = await followDesktopSignIn(
      service,
      github,
      entryPath,
    );
    assert.equal(cookies, "");
    assert.equal(new URL(landing).pathname, DESKTOP_CONNECTED_PATH);
    assert.ok(webHandoff);
    const handoff = readDesktopHandoff(deepLink);
    assert.ok(handoff?.kind === "code");
    assert.equal(handoff.state, login.state);
    assert.equal(handoff.provider, "github");

    const exchanged = await exchangeDesktopToken(service, {
      token: handoff.code,
      state: login.state,
      code_verifier: login.verifier,
    });
    assert.equal(exchanged.status, 200);
  });

  test("desktop sign-in forwards valid trimmed Computer name to Web /login and ignores invalid values without blocking sign-in", async () => {
    const github = fakeGitHub();
    service = await startService({ outbound: github.outbound });
    const login = createDesktopPkce();

    const validUrl = `/v1/desktop/sign-in?state=${login.state}&code_challenge=${login.challenge}&computer=${encodeURIComponent("  MacBook Pro  ")}`;
    const validRedirect = await service.fetch(validUrl);
    assert.equal(validRedirect.status, 302);
    const validTarget = new URL(validRedirect.headers.get("location") ?? "");
    assert.equal(validTarget.pathname, "/login");
    assert.equal(validTarget.searchParams.get("computer"), "MacBook Pro");

    // Invalid computer names (empty, whitespace-only, > 64 chars, control characters) are ignored and still redirect cleanly.
    const invalidNames = ["", "   ", "a".repeat(65), "Mac\nBook", "Mac\u0000Book", "Mac\u007fBook"];
    for (const invalid of invalidNames) {
      const response = await service.fetch(
        `/v1/desktop/sign-in?state=${login.state}&code_challenge=${login.challenge}&computer=${encodeURIComponent(invalid)}`,
      );
      assert.equal(
        response.status,
        302,
        `invalid computer name ${JSON.stringify(invalid)} must not block sign-in`,
      );
      const target = new URL(response.headers.get("location") ?? "");
      assert.equal(target.pathname, "/login");
      assert.equal(target.searchParams.get("computer"), null);
      assert.equal(target.searchParams.get("desktop_state"), login.state);
      assert.equal(target.searchParams.get("code_challenge"), login.challenge);
    }
  });

  test("Continue as authorize endpoint issues a single-use PKCE-bound Desktop code from a valid Web Bearer session yielding an independent Desktop session", async () => {
    const github = fakeGitHub();
    service = await startService({ outbound: github.outbound });
    const webToken = await signInOnWeb(service, github);
    const login = createDesktopPkce();

    const authorizeResponse = await service.fetch("/api/auth/desktop/authorize", {
      method: "POST",
      headers: {
        Origin: service.webOrigin,
        Authorization: `Bearer ${webToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ state: login.state, code_challenge: login.challenge }),
      ip: "203.0.113.10",
    });
    assert.equal(authorizeResponse.status, 200, await authorizeResponse.clone().text());
    assert.equal(authorizeResponse.headers.get("access-control-allow-origin"), service.webOrigin);
    assert.equal(authorizeResponse.headers.get("cache-control"), "no-store");
    const { token } = (await authorizeResponse.json()) as { token: string };

    const handoff = readDesktopHandoff(buildDesktopCallbackUrl(token));
    assert.ok(handoff?.kind === "code");
    assert.equal(handoff.state, login.state);

    // Wrong PKCE verifier cannot exchange the code.
    const wrongVerifier = await exchangeDesktopToken(service, {
      token: handoff.code,
      state: login.state,
      code_verifier: createDesktopPkce().verifier,
    });
    assert.equal(wrongVerifier.status, 400);

    // Issue a fresh code to redeem with the matching PKCE verifier.
    const secondLogin = createDesktopPkce();
    const secondAuth = await service.fetch("/api/auth/desktop/authorize", {
      method: "POST",
      headers: {
        Origin: service.webOrigin,
        Authorization: `Bearer ${webToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ state: secondLogin.state, code_challenge: secondLogin.challenge }),
      ip: "203.0.113.11",
    });
    assert.equal(secondAuth.status, 200);
    const { token: secondToken } = (await secondAuth.json()) as { token: string };
    const secondHandoff = readDesktopHandoff(buildDesktopCallbackUrl(secondToken));
    assert.ok(secondHandoff?.kind === "code");

    const exchanged = await exchangeDesktopToken(service, {
      token: secondHandoff.code,
      state: secondLogin.state,
      code_verifier: secondLogin.verifier,
    });
    assert.equal(exchanged.status, 200);
    const { token: desktopToken } = (await exchanged.json()) as { token: string };
    assert.ok(desktopToken);
    assert.notEqual(desktopToken, webToken);

    // Single-use: replaying the same code fails.
    assert.equal(
      (
        await exchangeDesktopToken(service, {
          token: secondHandoff.code,
          state: secondLogin.state,
          code_verifier: secondLogin.verifier,
        })
      ).status,
      404,
    );

    // Independent sessions: signing out Web does not revoke Desktop.
    const signedOutWeb = await service.fetch("/api/auth/sign-out", {
      method: "POST",
      headers: {
        Origin: service.webOrigin,
        Authorization: `Bearer ${webToken}`,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    assert.equal(signedOutWeb.status, 200);
    const desktopSession = accountSessionSchema.parse(
      await (
        await service.fetch("/api/auth/get-session", {
          headers: { Authorization: `Bearer ${desktopToken}` },
        })
      ).json(),
    );
    assert.equal(desktopSession?.user.name, "Ada Lovelace");
  });

  test("Continue as authorize endpoint rejects missing Bearer, cookie-only auth, bogus Bearer with valid cookie, expired sessions, PATs, and invalid PKCE/state", async () => {
    const github = fakeGitHub();
    service = await startService({ outbound: github.outbound });
    const webToken = await signInOnWeb(service, github);
    const login = createDesktopPkce();

    // Capture a real signed session cookie (from /electron/token) to prove cookie-only auth is rejected.
    const cookieLogin = createDesktopPkce();
    const fromDesktop = await signInFromDesktop(service, github, cookieLogin);
    const fromDesktopHandoff = readDesktopHandoff(fromDesktop.deepLink);
    assert.ok(fromDesktopHandoff?.kind === "code");
    const desktopExchanged = await exchangeDesktopToken(service, {
      token: fromDesktopHandoff.code,
      state: cookieLogin.state,
      code_verifier: cookieLogin.verifier,
    });
    assert.equal(desktopExchanged.status, 200);
    const jar = new CookieJar();
    jar.store(desktopExchanged);
    assert.ok(jar.header().length > 0, "expected signed session cookie from exchange");
    // Sanity check: the cookie genuinely authenticates cookie-accepting routes like /get-session.
    const cookieSession = accountSessionSchema.parse(
      await (
        await service.fetch("/api/auth/get-session", { headers: { cookie: jar.header() } })
      ).json(),
    );
    assert.equal(cookieSession?.user.name, "Ada Lovelace");

    const postAuthorize = (headers: Record<string, string>, body: unknown, ip: string) =>
      service!.fetch("/api/auth/desktop/authorize", {
        method: "POST",
        headers: { Origin: service!.webOrigin, "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
        ip,
      });

    // Missing Bearer.
    assert.equal(
      (
        await postAuthorize(
          {},
          { state: login.state, code_challenge: login.challenge },
          "203.0.113.20",
        )
      ).status,
      401,
    );

    // Cookie-only (no Bearer header).
    assert.equal(
      (
        await postAuthorize(
          { cookie: jar.header() },
          { state: login.state, code_challenge: login.challenge },
          "203.0.113.21",
        )
      ).status,
      401,
    );

    // Invalid Bearer paired with a valid session cookie must NOT fall back to the cookie.
    assert.equal(
      (
        await postAuthorize(
          { Authorization: "Bearer bogus-token-value", cookie: jar.header() },
          { state: login.state, code_challenge: login.challenge },
          "203.0.113.22",
        )
      ).status,
      401,
    );

    // Expired Bearer session.
    const expired = await createTestAccount(await service.d1(), { expiresInMs: -1000 });
    assert.equal(
      (
        await postAuthorize(
          { Authorization: `Bearer ${expired.sessionToken}` },
          { state: login.state, code_challenge: login.challenge },
          "203.0.113.23",
        )
      ).status,
      401,
    );

    // Valid Personal Access Token is strictly forbidden (403).
    const pat = await createPersonalAccessToken(service, webToken, {
      name: "ci-pat",
      expiresInDays: 7,
    });
    const patResponse = await postAuthorize(
      { Authorization: `Bearer ${pat.token}` },
      { state: login.state, code_challenge: login.challenge },
      "203.0.113.24",
    );
    assert.equal(patResponse.status, 403);
    assert.deepEqual(
      ((await patResponse.json()) as { code: string }).code,
      PERSONAL_ACCESS_TOKEN_FORBIDDEN_CODE,
    );

    // Invalid Personal Access Token returns 401.
    const badPatResponse = await postAuthorize(
      { Authorization: `Bearer sigo_pat_${"0".repeat(36)}` },
      { state: login.state, code_challenge: login.challenge },
      "203.0.113.25",
    );
    assert.equal(badPatResponse.status, 401);
    assert.deepEqual(
      ((await badPatResponse.json()) as { code: string }).code,
      INVALID_PERSONAL_ACCESS_TOKEN_CODE,
    );

    // Missing or invalid PKCE / state parameters return 400.
    const invalidBodies = [
      { state: login.state },
      { code_challenge: login.challenge },
      { state: "short", code_challenge: login.challenge },
      { state: login.state, code_challenge: "bad!challenge" },
      { state: "bad space state", code_challenge: login.challenge },
    ];
    for (const [index, body] of invalidBodies.entries()) {
      const response = await postAuthorize(
        { Authorization: `Bearer ${webToken}` },
        body,
        `203.0.113.${30 + index}`,
      );
      assert.equal(response.status, 400, `expected 400 for body ${JSON.stringify(body)}`);
    }
  });

  test("Continue as authorize endpoint enforces sign-in IP rate limiting per cf-connecting-ip", async () => {
    const github = fakeGitHub();
    service = await startService({ outbound: github.outbound });
    const webToken = await signInOnWeb(service, github);

    const attempt = (ip: string) => {
      const login = createDesktopPkce();
      return service!.fetch("/api/auth/desktop/authorize", {
        method: "POST",
        headers: {
          Origin: service!.webOrigin,
          Authorization: `Bearer ${webToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ state: login.state, code_challenge: login.challenge }),
        ip,
      });
    };

    const statuses: number[] = [];
    for (let index = 0; index < 4; index++) {
      statuses.push((await attempt("203.0.113.41")).status);
    }
    assert.deepEqual(statuses, [200, 200, 200, 429]);
    assert.equal((await attempt("203.0.113.42")).status, 200);
  });

  test("CLI browser PKCE sign-in does not mint appSession and Desktop rejects cli- states", async () => {
    const github = fakeGitHub();
    service = await startService({
      outbound: github.outbound,
      bindings: {
        SIGO_EXPLAINERS_ENABLED: "true",
        SIGO_PUBLIC_EXPLAINERS_ENABLED: "true",
        SIGO_PUBLIC_EXPLAINERS_ORIGIN: "https://pages.sigo.sh",
      },
    });
    const login = createDesktopPkce();
    const cliState = `cli-43210-${"a".repeat(43)}`;

    // Desktop sign-in routes and Continue-as authorize reject CLI loopback states so namespaces cannot collide.
    assert.equal(
      (
        await service.fetch(
          `/v1/desktop/sign-in?state=${cliState}&code_challenge=${login.challenge}`,
        )
      ).status,
      404,
    );
    assert.equal(
      (
        await service.fetch(
          `/v1/desktop/sign-in/github?state=${cliState}&code_challenge=${login.challenge}`,
        )
      ).status,
      404,
    );
    const webToken = await signInOnWeb(service, github);
    assert.equal(
      (
        await service.fetch("/api/auth/desktop/authorize", {
          method: "POST",
          headers: {
            Origin: service.webOrigin,
            Authorization: `Bearer ${webToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ state: cliState, code_challenge: login.challenge }),
          ip: "203.0.113.55",
        })
      ).status,
      400,
    );

    // Walk full CLI browser PKCE sign-in (`/v1/cli/sign-in/github` -> GitHub -> `/v1/cli/handoff` -> `/api/auth/electron/token`).
    const jar = new CookieJar();
    const start = await service.fetch(
      `/v1/cli/sign-in/github?state=${cliState}&code_challenge=${login.challenge}`,
    );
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
      assert.equal(response.status, 302);
      jar.store(response);
      next = new URL(response.headers.get("location") ?? "", service.origin);
    }
    assert.equal(next.origin, "http://127.0.0.1:43210");
    const rawCode = new URLSearchParams(next.hash.slice(1)).get("code");
    assert.ok(rawCode, `Expected CLI callback code in ${next.href}`);
    const decoded = decodePkceAuthorizationCode(rawCode);
    assert.ok(decoded && decoded.state === cliState);
    const exchanged = await exchangeDesktopToken(service, {
      token: decoded.identifier,
      state: cliState,
      code_verifier: login.verifier,
    });
    assert.equal(exchanged.status, 200);
    const { token: cliToken } = (await exchanged.json()) as { token: string };
    assert.ok(cliToken);
    const cliSession = accountSessionSchema.parse(
      await (
        await service.fetch("/api/auth/get-session", {
          headers: { Authorization: `Bearer ${cliToken}` },
        })
      ).json(),
    );
    assert.ok(cliSession?.user.id);

    // CLI PKCE token must NOT obtain appSession privilege even with a forged Web Origin.
    const draft = await service.fetch("/v1/explainers", {
      method: "POST",
      headers: { Authorization: `Bearer ${webToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "CLI provenance test",
        html: "<p>Architecture</p>",
        sourceNote: "Code.",
      }),
    });
    assert.equal(draft.status, 201);
    const { id } = (await draft.json()) as { id: string };
    const cliReview = await service.fetch(`/v1/explainers/${id}/public-link`, {
      method: "POST",
      headers: {
        Origin: service.webOrigin,
        Authorization: `Bearer ${cliToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "review", author: false }),
    });
    assert.equal(cliReview.status, 403);
    assert.deepEqual(await cliReview.json(), { code: "APP_SESSION_REQUIRED" });
    const cliReceipts = await service.fetch(`/v1/explainers/${id}/read-receipts`, {
      headers: { Origin: service.webOrigin, Authorization: `Bearer ${cliToken}` },
    });
    assert.equal(cliReceipts.status, 403);
    assert.deepEqual(await cliReceipts.json(), { code: "APP_SESSION_REQUIRED" });
  });
});
