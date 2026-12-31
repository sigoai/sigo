import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { accountSessionSchema, accountTokenSchema } from "@sigo/accounts/contract";
import { createLocalJWKSet, decodeJwt, jwtVerify } from "jose";
import { afterEach, describe, test } from "vitest";

import {
  createTestAccount,
  seedSigningKey,
  TEST_SIGNING_KEY_ID,
  testSigningPublicKey,
} from "./accounts.ts";
import { DEFAULT_GITHUB_USER, fakeGitHub, GITHUB_AUTHORIZE_URL } from "./fake-github.ts";
import { CookieJar, startService, type TestService } from "./service.ts";

const WEB = "https://web.test";

test("the API keeps its issuer, discovery, and signed-in Accounts across a restart", async () => {
  const persistRoot = mkdtempSync(join(tmpdir(), "sigo-api-restart-"));
  const github = fakeGitHub();
  const service = await startService({ outbound: github.outbound, persistRoot });
  try {
    const { handoff } = await signInWithGitHub(service, github);
    assert.ok(handoff);
    const bearer = (await redeem(service, handoff)).headers.get("set-auth-token");
    assert.ok(bearer);
    const before = accountSessionSchema.parse(await (await getSession(service, bearer)).json());
    assert.ok(before);
    const issue = () =>
      service.fetch("/api/auth/token", { headers: { Authorization: `Bearer ${bearer}` } });
    const issued = await issue();
    assert.equal(issued.status, 200);
    const { token } = accountTokenSchema.parse(await issued.json());
    const discovery = await (await service.fetch("/.well-known/sigo")).json();
    assert.deepEqual(discovery, {
      service: "sigo",
      version: 2,
      providers: ["github", "google"],
      jwks: "https://service.test/api/auth/jwks",
      web: WEB,
      relay: "https://relay.service.test",
    });
    // Relay serves no Account route (ADR-0040).
    assert.equal((await service.relayFetch("/.well-known/sigo")).status, 404);

    await service.restart();
    assert.deepEqual(await (await service.fetch("/.well-known/sigo")).json(), discovery);
    assert.deepEqual(
      accountSessionSchema.parse(await (await getSession(service, bearer)).json()),
      before,
    );
    const jwks = createLocalJWKSet(
      (await (await service.fetch("/api/auth/jwks")).json()) as Parameters<
        typeof createLocalJWKSet
      >[0],
    );
    const identity = { issuer: "https://service.test", audience: "https://service.test" };
    const oldJwt = await jwtVerify(token, jwks, identity);
    const newlyIssued = await issue();
    assert.equal(newlyIssued.status, 200);
    const latest = accountTokenSchema.parse(await newlyIssued.json());
    const newJwt = await jwtVerify(latest.token, jwks, identity);
    assert.equal(newJwt.payload.sub, oldJwt.payload.sub);
    assert.equal(newJwt.protectedHeader.kid, oldJwt.protectedHeader.kid);

    const signOut = await service.fetch("/api/auth/sign-out", {
      method: "POST",
      headers: { Origin: WEB, Authorization: `Bearer ${bearer}` },
    });
    assert.equal(signOut.status, 200);
    assert.equal(await (await getSession(service, bearer)).json(), null);
  } finally {
    await service.dispose();
    rmSync(persistRoot, { recursive: true, force: true });
  }
});

/**
 * Walk through Web sign-in in browser order: top-level redirect to Service -> GitHub authorize -> callback -> handoff page -> back to Web.
 * Returns the result from the Web URL fragment: a one-time token or a sign-in error.
 */
async function signInWithGitHub(
  service: TestService,
  github: ReturnType<typeof fakeGitHub>,
  suffix = "",
) {
  const jar = new CookieJar();
  const start = await service.fetch("/v1/web/sign-in/github" + suffix);
  assert.equal(start.status, 302);
  jar.store(start);
  const authorize = new URL(start.headers.get("location") ?? "");
  assert.equal(authorize.origin + authorize.pathname, GITHUB_AUTHORIZE_URL);
  const callback = new URL(authorize.searchParams.get("redirect_uri") ?? "");
  assert.equal(callback.href, "https://service.test/api/auth/callback/github");
  callback.searchParams.set("code", github.authorize());
  callback.searchParams.set("state", authorize.searchParams.get("state") ?? "");

  // Follow redirects within the Service origin until landing back on Web.
  let next = callback;
  for (let hop = 0; next.origin === service.origin.origin; hop++) {
    assert.ok(hop < 4, "服务域内重定向过多");
    const response = await service.fetch(next.pathname + next.search, {
      headers: { cookie: jar.header() },
    });
    assert.equal(response.status, 302, `${next.pathname} 应重定向`);
    jar.store(response);
    next = new URL(response.headers.get("location") ?? "", service.origin);
  }
  // After handoff, the Service origin keeps no cookie session; Web holds only the Bearer token.
  assert.equal(jar.header(), "");
  assert.equal(
    next.origin + next.pathname + next.search,
    `${WEB}/?service=https%3A%2F%2Fservice.test`,
  );
  const fragment = new URLSearchParams(next.hash.slice(1));
  return { handoff: fragment.get("handoff"), error: fragment.get("error") };
}

/** Web exchanges the one-time token for a Bearer session token (read from the set-auth-token response header). */
function redeem(service: TestService, token: string) {
  return service.fetch("/api/auth/one-time-token/verify", {
    method: "POST",
    headers: { Origin: WEB, "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
  });
}

function getSession(service: TestService, bearer: string) {
  return service.fetch("/api/auth/get-session", {
    headers: { Origin: WEB, Authorization: `Bearer ${bearer}` },
  });
}

// Seam 1: cloud Service HTTP entrypoint. Miniflare runs the built Worker with D1 applying committed migrations, no database mocks.
describe("accounts 服务入口", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  test("/.well-known/sigo 公布服务版本、已配置的登录方式和 JWKS 地址", async () => {
    service = await startService({ bindings: { GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "" } });
    const response = await service.fetch("/.well-known/sigo");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), "*");
    assert.deepEqual(await response.json(), {
      service: "sigo",
      version: 2,
      providers: ["github"],
      jwks: "https://service.test/api/auth/jwks",
      web: "https://web.test",
      relay: "https://relay.service.test",
    });
  });

  test("GitHub 登录经交接页把一次性 token 交给 Web，换到的 Bearer 会话 7 天有效且 token 只能兑换一次", async () => {
    const github = fakeGitHub();
    service = await startService({ outbound: github.outbound });
    const { handoff } = await signInWithGitHub(service, github);
    assert.ok(handoff);
    assert.match(handoff, /^[A-Za-z0-9_-]{32}$/);

    const redeemed = await redeem(service, handoff);
    assert.equal(redeemed.status, 200);
    assert.equal(redeemed.headers.get("access-control-allow-origin"), WEB);
    assert.match(redeemed.headers.get("access-control-expose-headers") ?? "", /set-auth-token/);
    const bearer = redeemed.headers.get("set-auth-token") ?? "";
    assert.notEqual(bearer, "");

    const session = await getSession(service, bearer);
    assert.equal(session.status, 200);
    const body = (await session.json()) as {
      user: { name: string; email: string };
      session: { expiresAt: string };
    };
    assert.equal(body.user.name, "Ada Lovelace");
    assert.equal(body.user.email, "ada@example.test");
    const days = (Date.parse(body.session.expiresAt) - Date.now()) / 86_400_000;
    assert.ok(days > 6.9 && days <= 7, `会话有效期 ${days} 天`);

    assert.equal((await redeem(service, handoff)).status, 400);
  });

  test("限流按 cf-connecting-ip 分桶：同一 IP 连续发起登录被拒，其他 IP 不受影响", async () => {
    service = await startService();
    const attempt = (ip: string) => service!.fetch("/v1/web/sign-in/github", { ip });
    const first = [];
    for (let index = 0; index < 4; index++) first.push((await attempt("203.0.113.7")).status);
    assert.deepEqual(first, [302, 302, 302, 429]);
    assert.equal((await attempt("203.0.113.8")).status, 302);
  });

  test("过期会话读不到账号也换不到 JWT；退出后 Bearer 立即失效", async () => {
    service = await startService();
    const d1 = await service.d1();
    const expired = await createTestAccount(d1, { expiresInMs: -1000 });
    assert.equal(await (await getSession(service, expired.sessionToken)).json(), null);
    const token = (bearer: string) =>
      service!.fetch("/api/auth/token", { headers: { Authorization: `Bearer ${bearer}` } });
    assert.equal((await token(expired.sessionToken)).status, 401);

    const active = await createTestAccount(d1, { name: "grace" });
    const session = (await (await getSession(service, active.sessionToken)).json()) as {
      user: { id: string; name: string };
    };
    assert.deepEqual([session.user.id, session.user.name], [active.accountId, "grace"]);
    const signOut = await service.fetch("/api/auth/sign-out", {
      method: "POST",
      headers: { Origin: WEB, Authorization: `Bearer ${active.sessionToken}` },
    });
    assert.equal(signOut.status, 200);
    assert.equal(await (await getSession(service, active.sessionToken)).json(), null);
    assert.equal((await token(active.sessionToken)).status, 401);
  });

  test("账号 JWT 用服务公布的 JWKS 验签，只带账号 id；篡改后验签失败", async () => {
    service = await startService();
    const d1 = await service.d1();
    await seedSigningKey(d1);
    const account = await createTestAccount(d1);
    const issued = await service.fetch("/api/auth/token", {
      headers: { Authorization: `Bearer ${account.sessionToken}` },
    });
    assert.equal(issued.status, 200);
    const { token } = (await issued.json()) as { token: string };

    const jwks = createLocalJWKSet(
      (await (await service.fetch("/api/auth/jwks")).json()) as Parameters<
        typeof createLocalJWKSet
      >[0],
    );
    const options = { issuer: "https://service.test", audience: "https://service.test" };
    const { payload, protectedHeader } = await jwtVerify(token, jwks, options);
    assert.equal(protectedHeader.kid, TEST_SIGNING_KEY_ID);
    assert.equal(payload.sub, account.accountId);
    assert.equal((payload.exp ?? 0) - (payload.iat ?? 0), 15 * 60);
    assert.equal("email" in payload, false);
    // Fixture's static public key verifies directly, so later tests need not fetch JWKS first.
    await jwtVerify(token, await testSigningPublicKey(), options);

    const [header, , signature] = token.split(".");
    const forged = `${header}.${Buffer.from(
      JSON.stringify({ ...decodeJwt(token), sub: "someone-else" }),
    ).toString("base64url")}.${signature}`;
    await assert.rejects(jwtVerify(forged, jwks, options));
  });

  test("只给 Web 来源开 CORS；Google 登录跳到 Google 授权页，未配置的方式不可用", async () => {
    service = await startService({ bindings: { GITHUB_CLIENT_ID: "" } });
    const preflight = (origin: string) =>
      service!.fetch("/api/auth/get-session", {
        method: "OPTIONS",
        headers: { Origin: origin, "Access-Control-Request-Headers": "authorization" },
      });
    const allowed = await preflight(WEB);
    assert.equal(allowed.status, 204);
    assert.equal(allowed.headers.get("access-control-allow-origin"), WEB);
    assert.equal((await preflight("https://evil.test")).status, 403);
    const other = await service.fetch("/api/auth/get-session", {
      headers: { Origin: "https://evil.test" },
    });
    assert.equal(other.headers.get("access-control-allow-origin"), null);

    const google = await service.fetch("/v1/web/sign-in/google");
    assert.equal(google.status, 302);
    assert.equal(new URL(google.headers.get("location") ?? "").host, "accounts.google.com");
    assert.equal((await service.fetch("/v1/web/sign-in/github")).status, 404);
  });

  test("已有账号再次登录沿用同一账号，并各自签发独立会话", async () => {
    const github = fakeGitHub();
    service = await startService({ outbound: github.outbound });
    const sessions = [];
    for (let index = 0; index < 2; index++) {
      const { handoff } = await signInWithGitHub(service, github);
      const bearer = (await redeem(service, handoff ?? "")).headers.get("set-auth-token") ?? "";
      sessions.push({
        bearer,
        ...((await (await getSession(service, bearer)).json()) as {
          user: { id: string };
        }),
      });
    }
    const [first, second] = sessions;
    assert.equal(first?.user.id, second?.user.id);
    assert.notEqual(first?.bearer, second?.bearer);
  });

  // Consequence of ADR-0003: with transactions disabled in drizzleAdapter, first sign-in writes accounts -> account_identities ->
  // account_sessions sequentially, leaving earlier rows behind if any step fails. Use a SQLite trigger to fail an insert, then drop it and retry.
  test.each([
    {
      table: "accounts",
      emailVerified: true,
      left: { accounts: 0, account_identities: 0, account_sessions: 0 },
      retry: { accounts: 1, account_identities: 1, account_sessions: 1 },
    },
    {
      // Failing on identity insert initially leaves an orphan account with no login identity; the callback cleanup deletes the newly created orphan so retry succeeds.
      table: "account_identities",
      emailVerified: true,
      left: { accounts: 0, account_identities: 0, account_sessions: 0 },
      retry: { accounts: 1, account_identities: 1, account_sessions: 1 },
    },
    {
      // Same as above when GitHub email is unverified: better-auth does not auto-link to an existing account, so a leftover orphan would fail retries via the unique email constraint.
      table: "account_identities",
      emailVerified: false,
      left: { accounts: 0, account_identities: 0, account_sessions: 0 },
      retry: { accounts: 1, account_identities: 1, account_sessions: 1 },
    },
    {
      // Account and identity exist, only the session is missing; retry takes the existing-account path and signs in normally.
      table: "account_sessions",
      emailVerified: true,
      left: { accounts: 1, account_identities: 1, account_sessions: 0 },
      retry: { accounts: 1, account_identities: 1, account_sessions: 1 },
    },
  ])(
    "首次登录写 $table 失败（邮箱已验证 $emailVerified）留下的行与重试结果",
    async ({ table, emailVerified, left, retry }) => {
      const github = fakeGitHub({ ...DEFAULT_GITHUB_USER, emailVerified });
      service = await startService({ outbound: github.outbound });
      const d1 = await service.d1();
      const rows = async () =>
        Object.fromEntries(
          await Promise.all(
            Object.keys(left).map(async (name) => [
              name,
              (await d1.prepare(`SELECT count(*) AS n FROM ${name}`).first<{ n: number }>())?.n,
            ]),
          ),
        );
      await d1.exec(
        `CREATE TRIGGER fail_insert BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'injected'); END;`,
      );
      // Failures always land on Web's error fragment rather than staying on a Service 500 page.
      assert.deepEqual(await signInWithGitHub(service, github), {
        handoff: null,
        error: "sign_in_failed",
      });
      assert.deepEqual(await rows(), left);
      await d1.exec("DROP TRIGGER fail_insert");
      const second = await signInWithGitHub(service, github);
      assert.equal(second.error, retry.account_sessions ? null : "sign_in_failed");
      assert.deepEqual(await rows(), retry);
    },
  );
});

test.each([false, true])(
  "Verified GitHub email on an existing Account with Lark enabled=%s",
  async (enabled) => {
    const github = fakeGitHub();
    const service = await startService({
      outbound: github.outbound,
      bindings: { SIGO_LARK_ENABLED: String(enabled) },
    });
    try {
      const owner = await createTestAccount(await service.d1(), {
        email: DEFAULT_GITHUB_USER.email,
      });
      const result = await signInWithGitHub(service, github);
      if (enabled) {
        assert.deepEqual(result, { handoff: null, error: "sign_in_failed" });
        return;
      }
      assert.ok(result.handoff);
      const bearer = (await redeem(service, result.handoff)).headers.get("set-auth-token");
      assert.ok(bearer);
      const session = accountSessionSchema.parse(await (await getSession(service, bearer)).json());
      assert.equal(session?.user.id, owner.accountId);
    } finally {
      await service.dispose();
    }
  },
);

test("Signing in to link Lark rejects a new social account", async () => {
  const github = fakeGitHub();
  const service = await startService({ outbound: github.outbound });
  try {
    const result = await signInWithGitHub(service, github, "?lark=link");
    assert.equal(result.handoff, null);
    assert.equal(result.error, "sign_in_failed");
  } finally {
    await service.dispose();
  }
});
