import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";

import {
  accountSessionSchema,
  checkServiceMetadata,
  DESKTOP_CALLBACK_URL,
  DESKTOP_CONNECTED_PATH,
  readDesktopConnectedHandoff,
  readDesktopHandoff,
  readWebHandoff,
  serviceMetadataSchema,
} from "@sigo/accounts/contract";
import { ACCOUNT_ENVIRONMENTS_PATH } from "@sigo/relay/contract";
import { afterEach, describe, test } from "vitest";

import { followDesktopSignIn } from "./desktop.ts";
import { DEFAULT_GITHUB_USER, fakeGitHub } from "./fake-github.ts";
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
    service = await startService({ outbound: github.outbound });
    const login = pkce();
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
    const desktopExchanged = await exchange(service, {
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
        await exchange(service, {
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
    const second = pkce();
    const secondResult = await signInFromDesktop(service, github, second);
    const secondDesktopHandoff = readDesktopHandoff(secondResult.deepLink);
    assert.ok(secondDesktopHandoff?.kind === "code");
    assert.ok(secondResult.webHandoff);
    const secondDesktopToken = (
      (await (
        await exchange(service, {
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

    // Provider-less entry requires a configured Web /login page.
    const login = pkce();
    assert.equal(
      (
        await service.fetch(
          `/v1/desktop/sign-in?state=${login.state}&code_challenge=${login.challenge}`,
        )
      ).status,
      404,
    );

    const { landing, deepLink, webHandoff, cookies } = await signInFromDesktop(
      service,
      github,
      login,
    );
    assert.equal(cookies, "");
    assert.equal(webHandoff, undefined);
    assert.equal(landing, deepLink);
    assert.ok(deepLink.startsWith(DESKTOP_CALLBACK_URL + "#"), deepLink);

    const handoff = readDesktopHandoff(deepLink);
    assert.ok(handoff?.kind === "code");
    assert.equal(handoff.state, login.state);

    const exchanged = await exchange(service, {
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

  test("malformed non-empty SIGO_WEB_ORIGIN fails closed on account routes", async () => {
    service = await startService({ bindings: { SIGO_WEB_ORIGIN: "not-a-valid-origin" } });
    const response = await service.fetch("/.well-known/sigo");
    assert.equal(response.status, 404);
  });

  test("intercepted authorization code without matching PKCE verifier cannot redeem a session", async () => {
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

    const exchanged = await exchange(service, {
      token: handoff.code,
      state: login.state,
      code_verifier: login.verifier,
    });
    assert.equal(exchanged.status, 200);
  });
});
