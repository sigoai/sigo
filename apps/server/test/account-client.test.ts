import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";

import {
  AccountApi,
  AccountSessionExpired,
  GrantRefused,
  OwnedWorkspacesRequireActionError,
  StaleSessionError,
} from "@sigo/accounts/client";
import { afterEach, describe, test, vi } from "vitest";

import { createTestAccount, seedSigningKey } from "./accounts.ts";
import { createEnvironment, link } from "./environments.ts";
import { connect } from "./host-daemon.ts";
import { startService, type TestService } from "./service.ts";
import { addWorkspaceMember } from "./workspaces.ts";

// Seam 1: shared AccountApi used by Web, mobile, and desktop issuing requests against the real Worker (Miniflare + D1).
// Session-authenticated calls throw AccountSessionExpired when missing or expired; grant delegation throws GrantRefused only when the computer belongs to another account.

function deviceKey() {
  const jwk = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({
    format: "jwk",
  });
  return { kty: "EC" as const, crv: "P-256" as const, x: jwk.x ?? "", y: jwk.y ?? "" };
}

/** Route AccountApi's global fetch into the Worker running inside Miniflare. */
function routeFetch(service: TestService) {
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    return service.fetch(url.pathname + url.search, {
      method: init.method ?? "GET",
      headers: Object.fromEntries(new Headers(init.headers)),
      ...(typeof init.body === "string" && { body: init.body }),
    });
  });
}

describe("AccountApi", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    vi.unstubAllGlobals();
    await service?.dispose();
    service = undefined;
  });

  test("有效会话：读账号、我的电脑、账号 JWT，并为自己的电脑代签", async () => {
    service = await startService();
    routeFetch(service);
    const d1 = await service.d1();
    await seedSigningKey(d1);
    const owner = await createTestAccount(d1, { name: "ada" });
    const environment = createEnvironment();
    await link(service, owner, environment);
    const api = new AccountApi(service.origin, { bearer: () => owner.sessionToken });

    assert.equal((await api.readSession())?.user.name, "ada");
    const { environments } = await api.readEnvironments();
    assert.deepEqual(
      environments.map(({ id }) => id),
      [environment.id],
    );
    assert.match(await api.readAccountToken(), /^[\w-]+\.[\w-]+\.[\w-]+$/);
    assert.match(
      await api.requestBootstrapGrant(environment.id, deviceKey()),
      /^[\w-]+\.[\w-]+\.[\w-]+$/,
    );
  });

  test("removeEnvironment releases an offline computer and refuses a stale generation", async () => {
    service = await startService();
    routeFetch(service);
    const owner = await createTestAccount(await service.d1());
    const environment = createEnvironment();
    await link(service, owner, environment);
    const api = new AccountApi(service.origin, { bearer: () => owner.sessionToken });

    const [listed] = (await api.readEnvironments()).environments;
    assert.ok(listed?.generation);
    assert.equal(await api.removeEnvironment(listed.id, listed.generation), "removed");
    assert.deepEqual((await api.readEnvironments()).environments, []);
    // The computer comes back with a new link: the old generation must not remove it.
    await link(service, owner, environment);
    assert.equal(await api.removeEnvironment(listed.id, listed.generation), "link_changed");
    assert.equal((await api.readEnvironments()).environments.length, 1);
  });

  test("removeEnvironment keeps a computer that came back online with the listed generation", async () => {
    service = await startService();
    routeFetch(service);
    const owner = await createTestAccount(await service.d1());
    const environment = createEnvironment();
    await link(service, owner, environment);
    const api = new AccountApi(service.origin, { bearer: () => owner.sessionToken });
    const [listed] = (await api.readEnvironments()).environments;
    assert.ok(listed?.generation && !listed.online);
    const socket = await connect(service, environment);
    assert.equal(await api.removeEnvironment(listed.id, listed.generation), "link_changed");
    assert.equal((await api.readEnvironments()).environments[0]?.online, true);
    socket.close();
  });

  test("没有会话或会话失效：要会话的请求都抛 AccountSessionExpired，读账号得到 null", async () => {
    service = await startService();
    routeFetch(service);
    const d1 = await service.d1();
    const expired = await createTestAccount(d1, { expiresInMs: -1000 });
    const environment = createEnvironment();
    for (const bearer of [undefined, expired.sessionToken, "not-a-session"]) {
      const api = new AccountApi(service.origin, { bearer: () => bearer });
      assert.equal(await api.readSession(), null);
      await assert.rejects(api.readEnvironments(), AccountSessionExpired);
      await assert.rejects(api.readAccountToken(), AccountSessionExpired);
      await assert.rejects(
        api.requestBootstrapGrant(environment.id, deviceKey()),
        AccountSessionExpired,
      );
      await assert.rejects(api.decideDevice("ABCDEFGH", "approve"), AccountSessionExpired);
      // Sign-out when the session is already gone still counts as signed out.
      await api.signOut();
    }
  });

  test("别人的电脑代签被拒：GrantRefused；会话太旧删号：StaleSessionError", async () => {
    service = await startService();
    routeFetch(service);
    const d1 = await service.d1();
    await seedSigningKey(d1);
    const owner = await createTestAccount(d1);
    const other = await createTestAccount(d1);
    // Session issued two days ago: account deletion requires re-authentication.
    await d1
      .prepare("UPDATE account_sessions SET created_at = ? WHERE token = ?")
      .bind(Date.now() - 2 * 24 * 60 * 60 * 1000, other.sessionToken)
      .run();
    const environment = createEnvironment();
    await link(service, owner, environment);
    const api = new AccountApi(service.origin, { bearer: () => other.sessionToken });
    await assert.rejects(api.requestBootstrapGrant(environment.id, deviceKey()), GrantRefused);
    await assert.rejects(api.deleteAccount(), StaleSessionError);
  });

  test("deleteAccount rejects with OwnedWorkspacesRequireActionError listing unresolved multi-member Workspaces", async () => {
    service = await startService();
    routeFetch(service);
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const mei = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const created = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers: {
        Origin: "https://web.test",
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner.sessionToken}`,
      },
      body: JSON.stringify({ name: "Payments", key: "PAY", address: "payments", color: "tile-1" }),
    });
    assert.equal(created.status, 201);
    const workspace = (await created.json()) as { id: string };
    await addWorkspaceMember(d1, workspace.id, mei);

    const api = new AccountApi(service.origin, { bearer: () => owner.sessionToken });
    await assert.rejects(api.deleteAccount(), (error: unknown) => {
      assert.ok(error instanceof OwnedWorkspacesRequireActionError);
      assert.equal(error.workspaces.length, 1);
      assert.deepEqual(error.workspaces[0], {
        id: workspace.id,
        name: "Payments",
        key: "PAY",
        color: "tile-1",
        version: 1,
        memberCount: 2,
        pendingTransfer: null,
      });
      return true;
    });
  });
});
