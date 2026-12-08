import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { afterEach, describe, test } from "vitest";

import { createTestAccount, seedSigningKey } from "./accounts.ts";
import { fakeGitHub, GITHUB_AUTHORIZE_URL } from "./fake-github.ts";
import { CookieJar, startService, type TestService } from "./service.ts";

// Seam 1: mobile signs in with @better-auth/expo. In-app fetch initiates sign-in/social (with expo-origin), system browser goes through
// expo-authorization-proxy to GitHub, and on callback the service returns the session Set-Cookie via a `sigo://` deep link to the App;
// the session token (from Set-Cookie) is used as a Bearer token to read "My computers" and exchange for an account JWT, which opens the Relay tunnel from the App's origin.

const MOBILE_ORIGIN = "sigo://";
const CALLBACK = "sigo://auth";
const RELAY_PROTOCOL = "sigo-v1";

/** App-side fetch (expoClient behavior): sends expo-origin without a browser Origin, and stores cookies in the App's own jar. */
async function startFromApp(service: TestService, app: CookieJar) {
  const response = await service.fetch("/api/auth/sign-in/social", {
    method: "POST",
    headers: { "Content-Type": "application/json", "expo-origin": MOBILE_ORIGIN },
    body: JSON.stringify({ provider: "github", callbackURL: CALLBACK }),
  });
  app.store(response);
  return { status: response.status, body: (await response.json()) as { url?: string } };
}

/** System browser: open expo-authorization-proxy -> GitHub authorize -> callback, returning the final redirect URL back to the App. */
async function followInBrowser(
  service: TestService,
  github: ReturnType<typeof fakeGitHub>,
  authorizationURL: string,
) {
  const browser = new CookieJar();
  const proxy = await service.fetch(
    `/api/auth/expo-authorization-proxy?${new URLSearchParams({ authorizationURL })}`,
  );
  assert.equal(proxy.status, 302);
  browser.store(proxy);
  const authorize = new URL(proxy.headers.get("location") ?? "");
  assert.equal(authorize.origin + authorize.pathname, GITHUB_AUTHORIZE_URL);
  const callback = new URL(authorize.searchParams.get("redirect_uri") ?? "");
  callback.searchParams.set("code", github.authorize());
  callback.searchParams.set("state", authorize.searchParams.get("state") ?? "");
  const response = await service.fetch(callback.pathname + callback.search, {
    headers: { cookie: browser.header() },
  });
  assert.equal(response.status, 302);
  return new URL(response.headers.get("location") ?? "");
}

/** The deep-link `cookie` param is the service's raw Set-Cookie header; the session token is the value of session_token inside it. */
function sessionToken(setCookie: string) {
  const match = /(?:^|[\s,;])(?:__Secure-)?better-auth\.session_token=([^;,\s]+)/.exec(setCookie);
  assert.ok(match?.[1], setCookie);
  return decodeURIComponent(match[1]);
}

describe("手机登录（@better-auth/expo）", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  test("GitHub 登录后深链带回会话，App 凭它读「我的电脑」并换账号 JWT", async () => {
    const github = fakeGitHub();
    service = await startService({ outbound: github.outbound });
    const app = new CookieJar();
    const started = await startFromApp(service, app);
    assert.equal(started.status, 200);
    assert.ok(started.body.url);

    const back = await followInBrowser(service, github, started.body.url);
    assert.equal(back.protocol + "//" + back.host + back.pathname, CALLBACK);
    const bearer = sessionToken(back.searchParams.get("cookie") ?? "");

    const session = await service.fetch("/api/auth/get-session", {
      headers: { Authorization: `Bearer ${bearer}` },
    });
    assert.equal(((await session.json()) as { user: { name: string } }).user.name, "Ada Lovelace");
    const environments = await service.fetch("/v1/account/environments", {
      headers: { Authorization: `Bearer ${bearer}` },
    });
    assert.equal(environments.status, 200);
    const token = await service.fetch("/api/auth/token", {
      headers: { Authorization: `Bearer ${bearer}` },
    });
    assert.equal(token.status, 200);
  });

  test("登录完成后的落点只能是受信的 App scheme", async () => {
    service = await startService({ outbound: fakeGitHub().outbound });
    const response = await service.fetch("/api/auth/sign-in/social", {
      method: "POST",
      headers: { "Content-Type": "application/json", "expo-origin": MOBILE_ORIGIN },
      body: JSON.stringify({ provider: "github", callbackURL: "evilapp://auth" }),
    });
    assert.equal(response.status, 403);
  });
});

describe("App 以自己的来源开中继隧道", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  async function upgrade(path: string, origin: string, token: string) {
    assert.ok(service);
    const response = await service.dispatchRelay(path, {
      headers: {
        Upgrade: "websocket",
        "Sec-WebSocket-Protocol": `${RELAY_PROTOCOL}, ${token}`,
        Origin: origin,
      },
    });
    response.webSocket?.accept();
    response.webSocket?.close(1000);
    return response.status;
  }

  test("App 来源（手机、桌面工作台）放行；其他网页来源仍被拒", async () => {
    service = await startService();
    const d1 = await service.d1();
    await seedSigningKey(d1);
    const owner = await createTestAccount(d1);
    const environmentId = randomUUID();
    await d1
      .prepare(
        "INSERT INTO environment_links (environment_id, account_id, public_key, name, linked_at) VALUES (?, ?, ?, ?, ?)",
      )
      .bind(environmentId, owner.accountId, "A".repeat(87), "vps-tokyo", Date.now())
      .run();
    const jwt = (await (
      await service.fetch("/api/auth/token", {
        headers: { Authorization: `Bearer ${owner.sessionToken}` },
      })
    ).json()) as { token: string };
    const path = `/v1/environments/${environmentId}/browser`;
    // DO returns 503 when the environment is offline; reaching the DO proves the Worker's origin and account checks allowed it.
    assert.notEqual(await upgrade(path, MOBILE_ORIGIN, jwt.token), 403);
    // Desktop workbench renderer reuses Web's Relay client (SIGO-167), using the canonical origin of the workbench protocol page.
    assert.notEqual(await upgrade(path, "sigo-local://workbench", jwt.token), 403);
    // Allow only this exact canonical string: the main process no longer opens Relay connections, legacy deep-link origins are rejected,
    // and other hosts on the same scheme, ports, paths, or case variants are all rejected.
    for (const origin of [
      "https://evil.test",
      "sh.sigo.desktop://",
      "sigo-local://",
      "sigo-local://evil",
      "sigo-local://workbench.evil",
      "sigo-local://workbench:443",
      "sigo-local://workbench/",
      "SIGO-LOCAL://workbench",
    ])
      assert.equal(await upgrade(path, origin, jwt.token), 403, origin);
  });
});
