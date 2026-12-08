import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";

import { afterEach, describe, test } from "vitest";

import {
  APPLE_AUTHORIZE_URL,
  APPLE_BINDINGS,
  APPLE_BUNDLE_ID,
  APPLE_SERVICES_ID,
  fakeApple,
} from "./fake-apple.ts";
import { CookieJar, startService, type TestService } from "./service.ts";

// Seam 1: Sign in with Apple (Web callback and iOS native idToken) and revoking Apple tokens on account deletion.
// Miniflare runs the built Worker with D1 applying committed migrations; appleid.apple.com is handled by a fake.

const WEB = "https://web.test";
const APPLE = "https://appleid.apple.com";

type Apple = ReturnType<typeof fakeApple>;

function startAppleService(apple: Apple, bindings: Record<string, string> = {}) {
  return startService({ outbound: apple.outbound, bindings: { ...APPLE_BINDINGS, ...bindings } });
}

/**
 * Web sign-in: top-level redirect to Service -> Apple authorize page -> Apple cross-site form_post callback (browser omits Lax cookies)
 * -> Service converts to same-site GET -> handoff page -> back to Web. Returns the one-time token from the Web fragment.
 */
async function signInOnWeb(service: TestService, apple: Apple) {
  const jar = new CookieJar();
  const start = await service.fetch("/v1/web/sign-in/apple");
  assert.equal(start.status, 302);
  jar.store(start);
  const authorize = new URL(start.headers.get("location") ?? "");
  assert.equal(authorize.origin + authorize.pathname, APPLE_AUTHORIZE_URL);
  assert.equal(authorize.searchParams.get("client_id"), APPLE_SERVICES_ID);
  assert.equal(authorize.searchParams.get("response_mode"), "form_post");
  const callback = new URL(authorize.searchParams.get("redirect_uri") ?? "");
  assert.equal(callback.href, "https://service.test/api/auth/callback/apple");

  const posted = await service.fetch(callback.pathname, {
    method: "POST",
    headers: { Origin: APPLE, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code: apple.authorize(authorize),
      state: authorize.searchParams.get("state") ?? "",
      user: JSON.stringify({ name: { firstName: "Ada", lastName: "Lovelace" } }),
    }).toString(),
  });
  assert.equal(posted.status, 302);
  let next = new URL(posted.headers.get("location") ?? "", service.origin);
  for (let hop = 0; next.origin === service.origin.origin; hop++) {
    assert.ok(hop < 4, "服务域内重定向过多");
    const response = await service.fetch(next.pathname + next.search, {
      headers: { cookie: jar.header() },
    });
    assert.equal(response.status, 302, `${next.pathname} 应重定向`);
    jar.store(response);
    next = new URL(response.headers.get("location") ?? "", service.origin);
  }
  assert.equal(next.origin, WEB);
  const handoff = new URLSearchParams(next.hash.slice(1)).get("handoff");
  assert.ok(handoff, next.href);
  const redeemed = await service.fetch("/api/auth/one-time-token/verify", {
    method: "POST",
    headers: { Origin: WEB, "Content-Type": "application/json" },
    body: JSON.stringify({ token: handoff }),
  });
  const bearer = redeemed.headers.get("set-auth-token");
  assert.ok(bearer);
  return bearer;
}

/** iOS App: native Sign in with Apple obtains identityToken and authorization code, then exchanges them with the Service for a session (expoClient fetch). */
function signInNative(service: TestService, body: Record<string, unknown>) {
  return service.fetch("/api/auth/apple/native-sign-in", {
    method: "POST",
    headers: { "Content-Type": "application/json", "expo-origin": "sigo://" },
    body: JSON.stringify(body),
  });
}

async function nativeCredentials(apple: Apple) {
  const nonce = randomUUID();
  // App sends SHA-256 of the raw nonce to Apple, and sends the raw nonce to the Service.
  const hashed = createHash("sha256").update(nonce).digest("hex");
  return { nonce, ...(await apple.authorizeNative(hashed)) };
}

async function sessionOf(service: TestService, bearer: string) {
  const response = await service.fetch("/api/auth/get-session", {
    headers: { Authorization: `Bearer ${bearer}` },
  });
  return (await response.json()) as { user: { id: string; name: string; email: string } } | null;
}

function deleteAccount(service: TestService, bearer: string) {
  return service.fetch("/api/auth/delete-user", {
    method: "POST",
    headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
    body: "{}",
  });
}

/** Raw session token value from the deep-link/response Set-Cookie header (which is what expoClient stores). */
function sessionCookie(response: Response) {
  for (const line of response.headers.getSetCookie()) {
    const match = /^(?:__Secure-)?better-auth\.session_token=([^;]+)/.exec(line);
    if (match?.[1]) return decodeURIComponent(match[1]);
  }
}

describe("Sign in with Apple", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  test("配置了 Apple 时 /.well-known/sigo 列出它；缺开发者密钥时不列", async () => {
    const apple = fakeApple();
    service = await startAppleService(apple);
    const listed = (await (await service.fetch("/.well-known/sigo")).json()) as {
      providers: string[];
    };
    assert.ok(listed.providers.includes("apple"));
    await service.dispose();
    service = await startAppleService(apple, { APPLE_PRIVATE_KEY: "" });
    const unlisted = (await (await service.fetch("/.well-known/sigo")).json()) as {
      providers: string[];
    };
    assert.ok(!unlisted.providers.includes("apple"));
  });

  test("Web：Apple form_post 回调后经交接页拿到 Bearer 会话", async () => {
    const apple = fakeApple();
    service = await startAppleService(apple);
    const bearer = await signInOnWeb(service, apple);
    const session = await sessionOf(service, bearer);
    assert.equal(session?.user.email, apple.user.email);
    assert.equal(session?.user.name, "Ada Lovelace");
    // Service obtained the refresh token using Services ID, so revocation on account deletion uses it too.
    assert.deepEqual(
      apple.liveRefreshTokens().map((token) => token.clientId),
      [APPLE_SERVICES_ID],
    );
  });

  test("iOS 原生：identityToken + 授权码换到会话，服务用 bundle id 换到 refresh token", async () => {
    const apple = fakeApple();
    service = await startAppleService(apple);
    const { nonce, identityToken, authorizationCode } = await nativeCredentials(apple);
    const response = await signInNative(service, {
      identityToken,
      nonce,
      authorizationCode,
      givenName: "Ada",
      familyName: "Lovelace",
    });
    assert.equal(response.status, 200);
    const bearer = sessionCookie(response);
    assert.ok(bearer);
    const session = await sessionOf(service, bearer);
    assert.equal(session?.user.email, apple.user.email);
    assert.equal(session?.user.name, "Ada Lovelace");
    assert.deepEqual(
      apple.liveRefreshTokens().map((token) => token.clientId),
      [APPLE_BUNDLE_ID],
    );
  });

  test("iOS 原生：identityToken 不带 email 时按 Apple sub 登进同一账号；全新用户也能建账号", async () => {
    const apple = fakeApple();
    service = await startAppleService(apple);
    const webBearer = await signInOnWeb(service, apple);
    const webAccount = await sessionOf(service, webBearer);

    apple.withholdEmail();
    const response = await signInNative(service, await nativeCredentials(apple));
    assert.equal(response.status, 200);
    const bearer = sessionCookie(response);
    assert.ok(bearer);
    const session = await sessionOf(service, bearer);
    assert.equal(session?.user.id, webAccount?.user.id);
    assert.equal(session?.user.email, apple.user.email);

    const stranger = fakeApple({ sub: "000777.no-email", email: "unused@example.test" });
    stranger.withholdEmail();
    await service.dispose();
    service = await startAppleService(stranger);
    const fresh = await signInNative(service, await nativeCredentials(stranger));
    assert.equal(fresh.status, 200);
    const freshBearer = sessionCookie(fresh);
    assert.ok(freshBearer);
    assert.ok((await sessionOf(service, freshBearer))?.user.id);
  });

  test("iOS 原生：nonce 不符、授权码与 identityToken 不是同一用户、授权码无效时都不建会话", async () => {
    const apple = fakeApple();
    service = await startAppleService(apple);
    const wrongNonce = await nativeCredentials(apple);
    const foreign = await nativeCredentials(apple);
    const attempts = [
      { ...wrongNonce, nonce: randomUUID() },
      { ...foreign, identityToken: await apple.foreignIdToken(foreign.nonce) },
      { ...(await nativeCredentials(apple)), authorizationCode: "c-unknown" },
    ];
    for (const { nonce, identityToken, authorizationCode } of attempts) {
      const response = await signInNative(service, { identityToken, nonce, authorizationCode });
      assert.equal(response.status, 401);
      assert.equal(sessionCookie(response), undefined);
    }
    const d1 = await service.d1();
    const accounts = await d1.prepare("SELECT count(*) AS n FROM accounts").first<{ n: number }>();
    assert.equal(accounts?.n, 0);
    // Immediately revoke any exchanged but unused refresh token so no authorization is left behind on Apple's side.
    assert.deepEqual(apple.liveRefreshTokens(), []);
  });

  test("请求体不合规时 400", async () => {
    service = await startAppleService(fakeApple());
    const response = await signInNative(service, { identityToken: "x" });
    assert.equal(response.status, 400);
  });
});

describe("删号撤销 Apple token", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  test("Web 登录的账号删号时用 Services ID 撤销 refresh token，账号数据清空", async () => {
    const apple = fakeApple();
    service = await startAppleService(apple);
    const bearer = await signInOnWeb(service, apple);
    const [issued] = apple.liveRefreshTokens();
    assert.ok(issued);

    const response = await deleteAccount(service, bearer);
    assert.equal(response.status, 200);
    assert.deepEqual(apple.revoked, [
      { clientId: APPLE_SERVICES_ID, token: issued.token, tokenTypeHint: "refresh_token" },
    ]);
    assert.deepEqual(apple.liveRefreshTokens(), []);
    assert.equal(await sessionOf(service, bearer), null);
  });

  test("原生登录的账号删号时用 bundle id 撤销", async () => {
    const apple = fakeApple();
    service = await startAppleService(apple);
    const { nonce, identityToken, authorizationCode } = await nativeCredentials(apple);
    const bearer = sessionCookie(
      await signInNative(service, { identityToken, nonce, authorizationCode }),
    );
    assert.ok(bearer);
    const [issued] = apple.liveRefreshTokens();
    assert.ok(issued);

    assert.equal((await deleteAccount(service, bearer)).status, 200);
    assert.deepEqual(apple.revoked, [
      { clientId: APPLE_BUNDLE_ID, token: issued.token, tokenTypeHint: "refresh_token" },
    ]);
  });

  test("Apple 撤销失败时删号中止并返回可重试错误，账号原样保留；恢复后可再删", async () => {
    const apple = fakeApple();
    service = await startAppleService(apple);
    const bearer = await signInOnWeb(service, apple);

    for (const behavior of ["unavailable", "invalid_client"] as const) {
      apple.setRevokeBehavior(behavior);
      const refused = await deleteAccount(service, bearer);
      assert.equal(refused.status, 503);
      assert.deepEqual(await refused.json(), {
        code: "APPLE_REVOKE_FAILED",
        message: "Apple sign-in could not be revoked. Try again later.",
      });
      assert.equal((await sessionOf(service, bearer))?.user.email, apple.user.email);
    }

    apple.setRevokeBehavior("ok");
    assert.equal((await deleteAccount(service, bearer)).status, 200);
    assert.equal(apple.revoked.length, 1);
  });

  test("用户已在 Apple ID 里停用（invalid_grant）视为已撤销，删号照常完成", async () => {
    const apple = fakeApple();
    service = await startAppleService(apple);
    const bearer = await signInOnWeb(service, apple);
    apple.setRevokeBehavior("invalid_grant");
    assert.equal((await deleteAccount(service, bearer)).status, 200);
    assert.equal(await sessionOf(service, bearer), null);
  });
});
