import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { liveActivityInstallationPath, pushInstallationPath } from "@sigo/notifications/contract";
import { afterEach, describe, test } from "vitest";

import { createTestAccount, createTestSession, type TestAccount } from "./accounts.ts";
import { createEnvironment, link } from "./environments.ts";
import { startService, type TestService } from "./service.ts";

const WEB = "https://web.test";

function bearer(token: string) {
  return { Origin: WEB, Authorization: `Bearer ${token}` };
}

/** "Delete account" on Web: better-auth delete-user with Bearer session. */
function deleteAccount(service: TestService, token: string) {
  return service.fetch("/api/auth/delete-user", {
    method: "POST",
    headers: { ...bearer(token), "Content-Type": "application/json" },
    body: "{}",
  });
}

function requestGrant(service: TestService, token: string, environmentId: string) {
  const { kty, crv, x, y } = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({
    format: "jwk",
  });
  return service.fetch(`/v1/account/environments/${environmentId}/grant`, {
    method: "POST",
    headers: { ...bearer(token), "Content-Type": "application/json" },
    body: JSON.stringify({ key: { kty, crv, x, y } }),
  });
}

async function seedCleanupResources(
  service: TestService,
  accountId: string,
  environmentId: string,
) {
  const db = await service.d1();
  const backup = `backups/${environmentId}/backup-1.bin`;
  const snapshot = `read-snapshots/${environmentId}/bot/seq-1.enc`;
  const scopedSnapshot = `account-read-snapshots/${accountId}/${environmentId}/bot/seq-1-test.enc`;
  const migration = `migrations/${accountId}/0000.enc`;
  await db.batch([
    db
      .prepare("INSERT INTO push_registrations VALUES (?, 'device', 'test', 'ios', 1)")
      .bind(environmentId),
    db
      .prepare(
        "INSERT INTO push_forwards (environment_id, id, device, forwarded_at) VALUES (?, 'push', 'device', 1)",
      )
      .bind(environmentId),
    db
      .prepare(
        "INSERT INTO live_activity_reports (environment_id, waiting, working, done_today, reported_at) VALUES (?, 1, 0, 0, 1)",
      )
      .bind(environmentId),
    db
      .prepare(
        "INSERT INTO live_activity_installations (installation, account_id, apns_environment, waiting_seen, updated_at) VALUES (?, ?, 'sandbox', 0, 1)",
      )
      .bind(environmentId, accountId),
    db
      .prepare("INSERT INTO cloud_environments VALUES (?, ?, 'cloud', 'hibernated', ?, 1, 1)")
      .bind(environmentId, accountId, backup),
    db.prepare("INSERT INTO cloud_account_plans VALUES (?, 'free', 0, 1)").bind(accountId),
    db
      .prepare(
        "INSERT INTO cloud_runtime_buckets VALUES (?, ?, '2026-12-11', 'free', 60, 1, null, null, 1)",
      )
      .bind(environmentId, accountId),
    db
      .prepare("INSERT INTO cloud_runtime_ledger VALUES (?, ?, ?, '2026-12-11', 1, 1)")
      .bind(environmentId, accountId, environmentId),
    db
      .prepare("INSERT INTO bot_presence_snapshots VALUES (?, ?, 1, null, 'test', 1)")
      .bind(environmentId, accountId),
    db
      .prepare("INSERT INTO bot_read_snapshots VALUES (?, ?, ?, 'bot', 1, ?, 'test', 4, 1)")
      .bind(environmentId, environmentId, accountId, snapshot),
    db
      .prepare(
        "INSERT INTO account_bot_presence_snapshots (environment_id, account_id, snapshot_seq, key_id, ciphertext, updated_at) VALUES (?, ?, 1, null, 'test', 1)",
      )
      .bind(environmentId, accountId),
    db
      .prepare("INSERT INTO account_bot_read_snapshots VALUES (?, ?, 'bot', 1, ?, 'test', 4, 1)")
      .bind(environmentId, accountId, scopedSnapshot),
    db
      .prepare("INSERT INTO webhook_routes VALUES (?, ?, ?, 'bot', ?, 'test', 1, 1)")
      .bind(environmentId, environmentId, accountId, environmentId),
  ]);
  const bucket = await service.r2();
  const keys = [backup, snapshot, scopedSnapshot, migration] as const;
  await Promise.all(keys.map((key) => bucket.put(key, "synthetic ciphertext")));
  return keys;
}

async function assertCleanupRows(
  service: TestService,
  accountId: string,
  environmentId: string,
  n: number,
) {
  const db = await service.d1();
  for (const [column, id, tables] of [
    [
      "environment_id",
      environmentId,
      ["push_registrations", "push_forwards", "live_activity_reports"],
    ],
    [
      "account_id",
      accountId,
      [
        "live_activity_installations",
        "cloud_environments",
        "cloud_account_plans",
        "cloud_runtime_buckets",
        "cloud_runtime_ledger",
        "bot_presence_snapshots",
        "bot_read_snapshots",
        "account_bot_presence_snapshots",
        "account_bot_read_snapshots",
        "webhook_routes",
      ],
    ],
  ] as const) {
    for (const table of tables) {
      assert.deepEqual(
        await db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${column} = ?`).bind(id).first(),
        { n },
        table,
      );
    }
  }
}

/** Add a GitHub identity row to simulate a real sign-in record. */
async function addIdentity(service: TestService, account: TestAccount) {
  const now = Date.now();
  await (
    await service.d1()
  )
    .prepare(
      "INSERT INTO account_identities (id, account_id, provider_id, provider_account_id, created_at, updated_at) VALUES (?, ?, 'github', ?, ?, ?)",
    )
    .bind(randomUUID(), account.accountId, randomUUID(), now, now)
    .run();
}

/** Remaining row counts for the account across tables; account deletion removes rows, so verify in the DB. */
async function rowsOf(service: TestService, accountId: string) {
  const d1 = await service.d1();
  const count = async (table: string, column: string) =>
    (
      await d1
        .prepare(`SELECT count(*) AS n FROM ${table} WHERE ${column} = ?`)
        .bind(accountId)
        .first<{ n: number }>()
    )?.n;
  return {
    accounts: await count("accounts", "id"),
    account_sessions: await count("account_sessions", "account_id"),
    account_identities: await count("account_identities", "account_id"),
    device_authorizations: await count("device_authorizations", "account_id"),
    environment_links: await count("environment_links", "account_id"),
  };
}

/** Request a device code and claim it with an Account session (what happens when Web opens the approval page). */
async function claimDeviceCode(service: TestService, account: TestAccount) {
  const code = await service.fetch("/api/auth/device/code", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: "sigo-cli" }),
  });
  const { user_code: userCode } = (await code.json()) as { user_code: string };
  const review = await service.fetch(`/api/auth/device?user_code=${userCode}`, {
    headers: bearer(account.sessionToken),
  });
  assert.equal(review.status, 200);
  return userCode;
}

// Seam 1: account deletion. Miniflare runs the built Worker with D1 applying committed migrations, no database mocks.
describe("删除账号", () => {
  let service: TestService | undefined;
  let persistRoot: string | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
    if (persistRoot) rmSync(persistRoot, { recursive: true, force: true });
    persistRoot = undefined;
  });

  test("cleans up Account resources and all pages of staged migrations", async () => {
    service = await startService();
    const db = await service.d1();
    const owner = await createTestAccount(db);
    const other = await createTestAccount(db);
    const removed = createEnvironment();
    const kept = createEnvironment();
    assert.equal((await link(service, owner, removed)).status, 200);
    assert.equal((await link(service, other, kept)).status, 200);
    const removedKeys = await seedCleanupResources(service, owner.accountId, removed.id);
    const keptKeys = await seedCleanupResources(service, other.accountId, kept.id);
    const bucket = await service.r2();
    const prefix = `migrations/${owner.accountId}/`;
    for (let start = 1; start <= 1000; start += 50) {
      await Promise.all(
        Array.from({ length: 50 }, (_, offset) =>
          bucket.put(`${prefix}${start + offset}.enc`, "synthetic ciphertext"),
        ),
      );
    }

    const response = await deleteAccount(service, owner.sessionToken);
    assert.equal(response.status, 200, await response.text());
    await assertCleanupRows(service, owner.accountId, removed.id, 0);
    await assertCleanupRows(service, other.accountId, kept.id, 1);
    assert.deepEqual((await bucket.list({ prefix })).objects, []);
    for (const key of removedKeys) assert.equal(await bucket.head(key), null);
    for (const key of keptKeys) assert.ok(await bucket.head(key), key);
  }, 20_000);

  test("a failed Cloud D1 transaction preserves its R2 objects for the original-session retry", async () => {
    service = await startService();
    const db = await service.d1();
    const owner = await createTestAccount(db);
    const environment = createEnvironment();
    assert.equal((await link(service, owner, environment)).status, 200);
    const keys = await seedCleanupResources(service, owner.accountId, environment.id);
    const bucket = await service.r2();
    await db
      .prepare(`CREATE TRIGGER reject_cloud_cleanup BEFORE DELETE ON cloud_environments
      BEGIN SELECT RAISE(ABORT, 'simulated cloud cleanup failure'); END`)
      .run();
    const failed = await deleteAccount(service, owner.sessionToken);
    assert.equal(failed.status, 500);
    assert.equal(failed.headers.get("access-control-allow-origin"), WEB);
    assert.equal((await rowsOf(service, owner.accountId)).account_sessions, 1);
    await assertCleanupRows(service, owner.accountId, environment.id, 1);
    assert.deepEqual(
      await db.prepare("SELECT count(*) AS n FROM cloud_account_deletion_objects").first(),
      { n: 0 },
    );
    for (const key of keys) assert.ok(await bucket.head(key), key);
    const exported = await service.fetch(
      `/v1/cloud/environments/${environment.id}/migration-export`,
      {
        headers: bearer(owner.sessionToken),
      },
    );
    assert.equal(exported.status, 200);
    assert.equal(await exported.text(), "synthetic ciphertext");

    await db.prepare("DROP TRIGGER reject_cloud_cleanup").run();
    assert.equal((await deleteAccount(service, owner.sessionToken)).status, 200);
    await assertCleanupRows(service, owner.accountId, environment.id, 0);
    assert.equal((await rowsOf(service, owner.accountId)).accounts, 0);
    for (const key of keys) assert.equal(await bucket.head(key), null);
  });

  test("a storage outage preserves the Account manifest across Worker restart and retry", async () => {
    persistRoot = mkdtempSync(join(tmpdir(), "sigo-deletion-manifest-"));
    service = await startService({ persistRoot });
    let db = await service.d1();
    const owner = await createTestAccount(db);
    const other = await createTestAccount(db);
    const environment = createEnvironment();
    const kept = createEnvironment();
    assert.equal((await link(service, owner, environment)).status, 200);
    assert.equal((await link(service, other, kept)).status, 200);
    const keys = await seedCleanupResources(service, owner.accountId, environment.id);
    const keptKeys = await seedCleanupResources(service, other.accountId, kept.id);
    const [backup, legacySnapshot, scopedSnapshot] = keys;
    const otherPending = `backups/${kept.id}/backup-2.bin`;
    await (await service.r2()).put(otherPending, "synthetic ciphertext");
    await db
      .prepare("INSERT INTO cloud_account_deletion_objects VALUES (?, ?)")
      .bind(other.accountId, otherPending)
      .run();

    await service.reconfigure({ cloudStorageUnavailable: true });
    db = await service.d1();
    const failed = await deleteAccount(service, owner.sessionToken);
    assert.equal(failed.status, 500);
    assert.equal((await rowsOf(service, owner.accountId)).account_sessions, 1);
    assert.deepEqual(
      await db
        .prepare("SELECT count(*) AS n FROM cloud_environments WHERE account_id = ?")
        .bind(owner.accountId)
        .first(),
      { n: 0 },
    );
    const manifest = await db
      .prepare(
        "SELECT object_key FROM cloud_account_deletion_objects WHERE account_id = ? ORDER BY object_key",
      )
      .bind(owner.accountId)
      .all();
    assert.deepEqual(
      manifest.results,
      [backup, legacySnapshot, scopedSnapshot].sort().map((object_key) => ({ object_key })),
    );

    await service.reconfigure({});
    const bucket = await service.r2();
    for (const key of keys) assert.ok(await bucket.head(key), key);
    // Replay after one previously recorded object was already removed.
    await bucket.delete(backup);
    assert.equal((await deleteAccount(service, owner.sessionToken)).status, 200);
    await assertCleanupRows(service, owner.accountId, environment.id, 0);
    await assertCleanupRows(service, other.accountId, kept.id, 1);
    for (const key of keys) assert.equal(await bucket.head(key), null);
    for (const key of [...keptKeys, otherPending]) assert.ok(await bucket.head(key), key);
    const remaining = await (
      await service.d1()
    )
      .prepare("SELECT account_id, object_key FROM cloud_account_deletion_objects")
      .all();
    assert.deepEqual(remaining.results, [
      { account_id: other.accountId, object_key: otherPending },
    ]);
  });

  test("a Relay disconnect error leaves pending work for a retry once Relay recovers", async () => {
    service = await startService({ relayCleanupUnavailable: true });
    const owner = await createTestAccount(await service.d1());
    const environment = createEnvironment();
    assert.equal((await link(service, owner, environment)).status, 200);
    const failed = await deleteAccount(service, owner.sessionToken);
    assert.equal(failed.status, 500);
    assert.equal((await rowsOf(service, owner.accountId)).account_sessions, 1);
    assert.equal((await rowsOf(service, owner.accountId)).environment_links, 1);
    assert.equal((await link(service, owner, createEnvironment())).status, 401);
    const grant = await requestGrant(service, owner.sessionToken, environment.id);
    assert.equal(grant.status, 404);
    assert.deepEqual(await grant.json(), { error: "unknown_environment" });

    await service.reconfigure({});
    assert.equal((await deleteAccount(service, owner.sessionToken)).status, 200);
    assert.equal((await rowsOf(service, owner.accountId)).environment_links, 0);
    assert.equal((await requestGrant(service, owner.sessionToken, environment.id)).status, 401);
  });

  test("deletes exact link generations above the default Computer quota", async () => {
    service = await startService();
    const db = await service.d1();
    const owner = await createTestAccount(db);
    const source = createEnvironment();
    const insert =
      "INSERT INTO environment_links (environment_id, account_id, public_key, linked_at, generation) VALUES (?, ?, ?, ?, ?)";
    await db.batch(
      Array.from({ length: 52 }, () =>
        db
          .prepare(insert)
          .bind(randomUUID(), owner.accountId, source.publicKey, Date.now(), randomUUID()),
      ),
    );
    assert.equal((await rowsOf(service, owner.accountId)).environment_links, 52);
    assert.equal((await deleteAccount(service, owner.sessionToken)).status, 200);
    assert.equal((await rowsOf(service, owner.accountId)).environment_links, 0);
  });

  test("pending Account deletion prevents Live Activity re-registration", async () => {
    service = await startService({ relayCleanupUnavailable: true });
    const db = await service.d1();
    const owner = await createTestAccount(db);
    const other = await createTestAccount(db);
    assert.equal((await link(service, owner, createEnvironment())).status, 200);
    const installation = randomUUID();
    const kept = randomUUID();
    const accountless = randomUUID();
    const secret = randomBytes(32).toString("base64url");
    const register = (path: string, token: string) =>
      service!.fetch(path, {
        method: "PUT",
        headers: { ...bearer(token), "Content-Type": "application/json" },
        body: JSON.stringify({ apnsEnvironment: "sandbox", startToken: "fa".repeat(32) }),
      });
    const path = liveActivityInstallationPath(installation);
    assert.equal((await register(path, owner.sessionToken)).status, 200);
    assert.equal((await deleteAccount(service, owner.sessionToken)).status, 500);
    assert.equal((await rowsOf(service, owner.accountId)).account_sessions, 1);

    const refused = await register(path, owner.sessionToken);
    assert.equal(refused.status, 401);
    assert.deepEqual(await refused.json(), { error: "session_required" });
    assert.equal(
      (await register(liveActivityInstallationPath(kept), other.sessionToken)).status,
      200,
    );
    assert.equal(
      (await register(liveActivityInstallationPath(kept), owner.sessionToken)).status,
      401,
    );
    assert.equal(
      (await register(pushInstallationPath(accountless, "live-activity"), secret)).status,
      200,
    );

    await service.reconfigure({});
    assert.equal((await register(path, owner.sessionToken)).status, 401);
    assert.equal((await deleteAccount(service, owner.sessionToken)).status, 200);
    const recoveredDb = await service.d1();
    const remaining = await recoveredDb
      .prepare(
        "SELECT installation, account_id FROM live_activity_installations ORDER BY account_id IS NULL",
      )
      .all();
    assert.deepEqual(remaining.results, [
      { installation: kept, account_id: other.accountId },
      { installation: accountless, account_id: null },
    ]);
  });

  test("删号连带解除全部 EnvironmentLink，删除会话、登录身份与设备码；其他账号不受影响", async () => {
    service = await startService();
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "ada" });
    const other = await createTestAccount(d1, { name: "grace" });
    await addIdentity(service, owner);
    await createTestSession(d1, owner.accountId);
    await claimDeviceCode(service, owner);
    for (const environment of [createEnvironment(), createEnvironment()])
      assert.equal((await link(service, owner, environment)).status, 200);
    const kept = createEnvironment();
    assert.equal((await link(service, other, kept)).status, 200);
    assert.deepEqual(await rowsOf(service, owner.accountId), {
      accounts: 1,
      account_sessions: 2,
      account_identities: 1,
      device_authorizations: 1,
      environment_links: 2,
    });

    const response = await deleteAccount(service, owner.sessionToken);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), WEB);

    assert.deepEqual(await rowsOf(service, owner.accountId), {
      accounts: 0,
      account_sessions: 0,
      account_identities: 0,
      device_authorizations: 0,
      environment_links: 0,
    });
    const listed = await service.fetch("/v1/account/environments", {
      headers: bearer(other.sessionToken),
    });
    const { environments } = (await listed.json()) as { environments: { id: string }[] };
    assert.deepEqual(
      environments.map((environment) => environment.id),
      [kept.id],
    );
  });

  test("删号后该账号的任何会话都换不到账号 JWT、读不到账号，也不能登记环境或认领设备码", async () => {
    service = await startService();
    const d1 = await service.d1();
    const account = await createTestAccount(d1);
    const otherDevice = await createTestSession(d1, account.accountId);
    assert.equal(
      (await service.fetch("/api/auth/token", { headers: bearer(otherDevice) })).status,
      200,
    );

    assert.equal((await deleteAccount(service, account.sessionToken)).status, 200);

    for (const token of [account.sessionToken, otherDevice]) {
      const session = await service.fetch("/api/auth/get-session", { headers: bearer(token) });
      assert.equal(await session.json(), null);
      assert.equal(
        (await service.fetch("/api/auth/token", { headers: bearer(token) })).status,
        401,
      );
      const listed = await service.fetch("/v1/account/environments", { headers: bearer(token) });
      assert.equal(listed.status, 401);
      const linked = await link(service, { ...account, sessionToken: token }, createEnvironment());
      assert.deepEqual(linked, { status: 401, body: { error: "session_required" } });
      assert.equal((await deleteAccount(service, token)).status, 401);
    }
    // Device code confirmation page: sessions of a deleted account cannot claim or approve short codes.
    const code = await service.fetch("/api/auth/device/code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: "sigo-cli" }),
    });
    const { user_code: userCode } = (await code.json()) as { user_code: string };
    const approve = await service.fetch("/api/auth/device/approve", {
      method: "POST",
      headers: { ...bearer(otherDevice), "Content-Type": "application/json" },
      body: JSON.stringify({ userCode }),
    });
    assert.equal(approve.status, 401);
  });

  test("会话签发超过一天时拒绝删号，账号和环境链接原样保留", async () => {
    service = await startService();
    const d1 = await service.d1();
    const account = await createTestAccount(d1);
    assert.equal((await link(service, account, createEnvironment())).status, 200);
    await d1
      .prepare("UPDATE account_sessions SET created_at = ? WHERE token = ?")
      .bind(Date.now() - 25 * 60 * 60 * 1000, account.sessionToken)
      .run();

    const response = await deleteAccount(service, account.sessionToken);
    assert.equal(response.status, 400);
    assert.equal(((await response.json()) as { code: string }).code, "SESSION_EXPIRED");
    assert.deepEqual(await rowsOf(service, account.accountId), {
      accounts: 1,
      account_sessions: 1,
      account_identities: 0,
      device_authorizations: 0,
      environment_links: 1,
    });
  });

  test("环境本机查询链接：删号前仍挂在账号上，删号后得到已解除；账号不符同样视为已解除", async () => {
    service = await startService();
    const account = await createTestAccount(await service.d1());
    const environment = createEnvironment();
    assert.equal((await link(service, account, environment)).status, 200);
    const status = async (accountId: string) => {
      const response = await service!.fetch("/v1/environment-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ environmentId: environment.id, accountId }),
      });
      return { status: response.status, body: await response.json() };
    };
    assert.deepEqual(await status(account.accountId), { status: 200, body: { linked: true } });
    assert.deepEqual(await status(randomUUID()), { status: 200, body: { linked: false } });

    assert.equal((await deleteAccount(service, account.sessionToken)).status, 200);
    assert.deepEqual(await status(account.accountId), { status: 200, body: { linked: false } });

    const invalid = await service.fetch("/v1/environment-link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ environmentId: "../x" }),
    });
    assert.deepEqual(
      { status: invalid.status, body: await invalid.json() },
      { status: 400, body: { error: "invalid_request" } },
    );
  });
});
