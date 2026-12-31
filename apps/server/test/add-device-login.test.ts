import assert from "node:assert/strict";

import { afterEach, describe, test } from "vitest";

import { createTestAccount } from "./accounts.ts";
import { startService, type TestService } from "./service.ts";

// Seam 1: one-time Account sign-in handoff credential embedded in the "Add phone" QR code. Desktop issues it using its own Bearer session;
// mobile redeems it for a new session on the same Account (distinct from desktop's), valid for 5 minutes, single-use, and cancellable early by desktop.

const APP = "sigo://";

function issue(service: TestService, bearer: string) {
  return service.fetch("/api/auth/add-device-login/issue", {
    method: "POST",
    headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
    body: "{}",
  });
}

function redeem(service: TestService, token: string) {
  return service.fetch("/api/auth/add-device-login/redeem", {
    method: "POST",
    headers: { Origin: APP, "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
  });
}

function preview(service: TestService, token: string) {
  return service.fetch("/api/auth/add-device-login/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
  });
}

function cancel(service: TestService, bearer: string, token: string) {
  return service.fetch("/api/auth/add-device-login/cancel", {
    method: "POST",
    headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
  });
}

async function sessionAccount(service: TestService, bearer: string) {
  const response = await service.fetch("/api/auth/get-session", {
    headers: { Authorization: `Bearer ${bearer}` },
  });
  const body = (await response.json()) as { user?: { id: string } } | null;
  return body?.user?.id;
}

async function issued(service: TestService, bearer: string) {
  const response = await issue(service, bearer);
  assert.equal(response.status, 200);
  const body = (await response.json()) as { token: string; expiresAt: number };
  assert.match(body.token, /^[A-Za-z0-9_-]{43}$/);
  return body;
}

describe("添加手机的一次性登录交接", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  test("A phone handoff preserves the source sign-in age for method changes", async () => {
    service = await startService({ bindings: { SIGO_LARK_ENABLED: "true" } });
    const db = await service.d1();
    const owner = await createTestAccount(db);
    await db
      .prepare("UPDATE account_sessions SET created_at = ? WHERE token = ?")
      .bind(Date.now() - 25 * 60 * 60_000, owner.sessionToken)
      .run();
    const { token } = await issued(service, owner.sessionToken);
    const response = await redeem(service, token);
    assert.equal(response.status, 200);
    const bearer = response.headers.get("set-auth-token") ?? "";
    assert.equal(await sessionAccount(service, bearer), owner.accountId);
    const methods = await service.fetch("/v1/account/sign-in-methods", {
      headers: { origin: service.webOrigin, Authorization: "Bearer " + bearer },
    });
    assert.equal(methods.status, 200);
    assert.equal(((await methods.json()) as { fresh: boolean }).fresh, false);
  });

  test("preview authenticates the target account without minting or consuming a session", async () => {
    service = await startService();
    const owner = await createTestAccount(await service.d1(), { name: "ada" });
    const { token } = await issued(service, owner.sessionToken);
    const response = await preview(service, token);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { id: owner.accountId, name: "ada" });
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal(response.headers.get("set-auth-token"), null);
    assert.equal((await redeem(service, token)).status, 200);
    assert.equal((await preview(service, token)).status, 401);
  });

  test("兑换得到同一账号的新会话（带会话 cookie），5 分钟有效，第二次兑换被拒", async () => {
    service = await startService();
    const owner = await createTestAccount(await service.d1(), { name: "ada" });
    // Issuance falls between the two clock readings around the request: bracket expiresAt by both ends without assuming the request is fast (it can take seconds under load).
    const before = Date.now();
    const { token, expiresAt } = await issued(service, owner.sessionToken);
    const after = Date.now();
    assert.ok(
      expiresAt >= before + 5 * 60_000 && expiresAt <= after + 5 * 60_000,
      `有效期终点 ${expiresAt} 不在 [${before}, ${after}] + 5 分钟内`,
    );

    const redeemed = await redeem(service, token);
    assert.equal(redeemed.status, 200);
    assert.match(redeemed.headers.get("set-cookie") ?? "", /better-auth\.session_token=/);
    const bearer = redeemed.headers.get("set-auth-token") ?? "";
    assert.notEqual(bearer, "");
    assert.notEqual(bearer, owner.sessionToken);
    const body = (await redeemed.json()) as { user: { id: string; name: string } };
    assert.equal(body.user.id, owner.accountId);
    assert.equal(body.user.name, "ada");
    assert.equal(await sessionAccount(service, bearer), owner.accountId);

    assert.equal((await redeem(service, token)).status, 401);
    // Desktop's session remains unaffected.
    assert.equal(await sessionAccount(service, owner.sessionToken), owner.accountId);
  });

  test("过期的凭据兑换不了", async () => {
    service = await startService();
    const d1 = await service.d1();
    const owner = await createTestAccount(d1);
    const { token } = await issued(service, owner.sessionToken);
    await d1
      .prepare(
        "UPDATE auth_verifications SET expires_at = ? WHERE identifier LIKE 'add-device-login:%'",
      )
      .bind(Date.now() - 1000)
      .run();
    assert.equal((await preview(service, token)).status, 401);
    assert.equal((await redeem(service, token)).status, 401);
  });

  test("没有账号会话签发不了；桌面作废后兑换不了", async () => {
    service = await startService();
    const owner = await createTestAccount(await service.d1());
    assert.equal((await issue(service, "not-a-session")).status, 401);

    const { token } = await issued(service, owner.sessionToken);
    assert.equal((await cancel(service, owner.sessionToken, token)).status, 200);
    assert.equal((await preview(service, token)).status, 401);
    assert.equal((await redeem(service, token)).status, 401);
  });
});
