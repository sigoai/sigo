import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";

import {
  createAccountService,
  handleBootstrapGrant,
  type AccountServiceConfig,
} from "@sigo/accounts/server";
import { drizzle } from "drizzle-orm/d1";
import { decodeProtectedHeader, jwtVerify } from "jose";
import { afterEach, describe, test } from "vitest";

import { createTestAccount, seedSigningKey, testSigningPublicKey } from "./accounts.ts";
import { createEnvironment, link, readLinkTag } from "./environments.ts";
import { startService, TEST_AUTH_SECRET, type TestService } from "./service.ts";

const WEB = "https://web.test";

/** Device public key (public half of a non-extractable P-256 key stored in browser IndexedDB). */
function deviceKey() {
  const jwk = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({
    format: "jwk",
  });
  return { kty: "EC", crv: "P-256", x: jwk.x ?? "", y: jwk.y ?? "" };
}

/** RFC 7638 thumbprint: base64url SHA-256 of lexicographically sorted required members JSON, written independently of the implementation. */
function thumbprint(key: ReturnType<typeof deviceKey>) {
  const canonical = `{"crv":"P-256","kty":"EC","x":"${key.x}","y":"${key.y}"}`;
  return createHash("sha256").update(canonical).digest("base64url");
}

async function requestGrant(
  service: TestService,
  environmentId: string,
  init: { bearer?: string; body?: unknown },
) {
  return service.fetch(`/v1/account/environments/${environmentId}/grant`, {
    method: "POST",
    headers: {
      Origin: WEB,
      "Content-Type": "application/json",
      ...(init.bearer && { Authorization: `Bearer ${init.bearer}` }),
    },
    body: JSON.stringify(init.body),
  });
}

// Only sessions for the Account that owns the EnvironmentLink receive a BootstrapGrant.
describe("BootstrapGrant 代签", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  test("the API Worker serves the grant route and Relay does not", async () => {
    service = await startService();
    const owner = await createTestAccount(await service.d1());
    const environment = createEnvironment();
    await link(service, owner, environment);
    const path = `/v1/account/environments/${environment.id}/grant`;
    const request = {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner.sessionToken}`,
      },
      body: JSON.stringify({ key: deviceKey() }),
    };
    assert.equal((await service.relayFetch(path, request)).status, 404);
    const response = await service.fetch(path, request);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
  });

  test.each(["pending unlink", "replacement link"])(
    "issuance refuses a %s created during signing",
    async (change) => {
      service = await startService();
      const d1 = await service.d1();
      const owner = await createTestAccount(d1);
      const environment = createEnvironment();
      await link(service, owner, environment);
      const tag = await readLinkTag(service, owner, environment.id);
      const config: AccountServiceConfig = {
        serviceOrigin: service.origin.origin,
        webOrigin: WEB,
        relayOrigin: service.relayOrigin.origin,
        secret: TEST_AUTH_SECRET,
        providers: {},
      };
      const db = drizzle(d1);
      const accounts = createAccountService(db, config);
      accounts.signTypedToken = async ({ claims }) => {
        assert.equal(claims.link_generation, tag.slice(1, -1));
        const update =
          change === "pending unlink"
            ? d1
                .prepare("UPDATE environment_links SET unlinking = 1 WHERE environment_id = ?")
                .bind(environment.id)
            : d1
                .prepare("UPDATE environment_links SET generation = ? WHERE environment_id = ?")
                .bind(crypto.randomUUID(), environment.id);
        await update.run();
        return "synthetic-signed-token";
      };
      const request = new Request(
        new URL(`/v1/account/environments/${environment.id}/grant`, service.origin),
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${owner.sessionToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ key: deviceKey() }),
        },
      );
      const response = await handleBootstrapGrant(request, environment.id, accounts, config, db);
      assert.equal(response.status, 404);
      assert.deepEqual(await response.json(), { error: "unknown_environment" });
    },
  );

  test("所属账号拿到 60 秒、aud 为环境、cnf 绑定设备公钥、带 jti 的专用 typ JWT", async () => {
    service = await startService();
    const d1 = await service.d1();
    await seedSigningKey(d1);
    const owner = await createTestAccount(d1);
    const environment = createEnvironment();
    await link(service, owner, environment);
    const key = deviceKey();

    const first = await requestGrant(service, environment.id, {
      bearer: owner.sessionToken,
      body: { key },
    });
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("access-control-allow-origin"), WEB);
    const { grant } = (await first.json()) as { grant: string };

    assert.equal(decodeProtectedHeader(grant).typ, "sigo-grant+jwt");
    const { payload } = await jwtVerify(grant, await testSigningPublicKey(), {
      issuer: "https://service.test",
      audience: environment.id,
      typ: "sigo-grant+jwt",
    });
    assert.equal(payload.sub, owner.accountId);
    assert.equal(
      payload.link_generation,
      (await readLinkTag(service, owner, environment.id)).slice(1, -1),
    );
    assert.deepEqual(payload.cnf, { jkt: thumbprint(key) });
    assert.equal((payload.exp ?? 0) - (payload.iat ?? 0), 60);
    assert.ok(Math.abs((payload.iat ?? 0) * 1000 - Date.now()) < 10_000);
    assert.equal(typeof payload.jti, "string");

    const second = await requestGrant(service, environment.id, {
      bearer: owner.sessionToken,
      body: { key },
    });
    const again = (await second.json()) as { grant: string };
    const { payload: next } = await jwtVerify(again.grant, await testSigningPublicKey(), {
      audience: environment.id,
    });
    assert.notEqual(next.jti, payload.jti);
  });

  test("其他账号、未登记的环境、无会话、坏设备公钥都签不出", async () => {
    service = await startService();
    const d1 = await service.d1();
    const owner = await createTestAccount(d1);
    const other = await createTestAccount(d1);
    const environment = createEnvironment();
    await link(service, owner, environment);
    const body = { key: deviceKey() };

    const stolen = await requestGrant(service, environment.id, {
      bearer: other.sessionToken,
      body,
    });
    assert.equal(stolen.status, 404);
    assert.deepEqual(await stolen.json(), { error: "unknown_environment" });

    const unknown = await requestGrant(service, createEnvironment().id, {
      bearer: owner.sessionToken,
      body,
    });
    assert.equal(unknown.status, 404);

    const anonymous = await requestGrant(service, environment.id, { body });
    assert.equal(anonymous.status, 401);
    assert.deepEqual(await anonymous.json(), { error: "session_required" });

    const invalid = await requestGrant(service, environment.id, {
      bearer: owner.sessionToken,
      body: { key: { ...body.key, crv: "P-384" } },
    });
    assert.equal(invalid.status, 400);
    assert.deepEqual(await invalid.json(), { error: "invalid_request" });
  });

  test("代签按 cf-connecting-ip 限流：同一 IP 一分钟内超过 20 次被拒（429，Web 仍能读到），其他 IP 不受影响", async () => {
    service = await startService();
    const d1 = await service.d1();
    await seedSigningKey(d1);
    const owner = await createTestAccount(d1);
    const environment = createEnvironment();
    await link(service, owner, environment);
    const attempt = (ip: string) =>
      service!.fetch(`/v1/account/environments/${environment.id}/grant`, {
        method: "POST",
        ip,
        headers: {
          Origin: WEB,
          "Content-Type": "application/json",
          Authorization: `Bearer ${owner.sessionToken}`,
        },
        body: JSON.stringify({ key: deviceKey() }),
      });
    const statuses = [];
    for (let index = 0; index < 21; index++) statuses.push((await attempt("203.0.113.7")).status);
    assert.deepEqual(statuses, [...Array.from({ length: 20 }, () => 200), 429]);
    const limited = await attempt("203.0.113.7");
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("access-control-allow-origin"), WEB);
    assert.deepEqual(await limited.json(), { error: "rate_limited" });
    assert.equal((await attempt("203.0.113.8")).status, 200);
  });

  test("Web 预检只放行 Web origin 的 POST", async () => {
    service = await startService();
    const environment = createEnvironment();
    const path = `/v1/account/environments/${environment.id}/grant`;
    const preflight = await service.fetch(path, {
      method: "OPTIONS",
      headers: { Origin: WEB, "Access-Control-Request-Method": "POST" },
    });
    assert.equal(preflight.status, 204);
    assert.match(preflight.headers.get("access-control-allow-methods") ?? "", /POST/);
    assert.match(preflight.headers.get("access-control-allow-headers") ?? "", /Authorization/);
    const foreign = await service.fetch(path, {
      method: "OPTIONS",
      headers: { Origin: "https://evil.test", "Access-Control-Request-Method": "POST" },
    });
    assert.equal(foreign.status, 403);
  });

  test("旧的发现密钥路由已删除，浏览器隧道只认账号 JWT", async () => {
    service = await startService();
    const discovery = await service.fetch("/v1/environments", {
      headers: { Origin: WEB, Authorization: `Bearer ${"a".repeat(43)}` },
    });
    assert.equal(discovery.status, 404);
    const path = `/v1/environments/${createEnvironment().id}/browser`;
    // The API never serves Relay paths (ADR-0040); the tunnel lives on the Relay origin only.
    assert.equal((await service.fetch(path, { headers: { Origin: WEB } })).status, 404);
    assert.equal((await service.relayFetch(path, { headers: { Origin: WEB } })).status, 426);
  });
});
