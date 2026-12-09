import assert from "node:assert/strict";

import { afterEach, describe, test } from "vitest";

import { createTestAccount, type TestAccount } from "./accounts.ts";
import { startService, type TestService } from "./service.ts";

// Deleting and restoring Spaces (ADR-0043) through the built API Worker on miniflare D1. There are no fake timers:
// tests move a deletion into the past by backdating `deleted_at` in D1, like the Live Activity sweep tests.

const WEB = "https://web.test";
const DAY = 24 * 60 * 60 * 1000;

function headers(token: string): Record<string, string> {
  return { Origin: WEB, "Content-Type": "application/json", Authorization: `Bearer ${token}` };
}

async function json(response: Response): Promise<Record<string, unknown>> {
  const value: unknown = await response.json();
  assert.ok(value && typeof value === "object" && !Array.isArray(value));
  return { ...value };
}

async function array(response: Response): Promise<Record<string, unknown>[]> {
  assert.equal(response.status, 200);
  const value: unknown = await response.json();
  assert.ok(Array.isArray(value));
  const items: Record<string, unknown>[] = [];
  const entries: unknown[] = value;
  for (const item of entries) {
    assert.ok(item && typeof item === "object");
    items.push({ ...item });
  }
  return items;
}

async function errorCode(response: Response): Promise<unknown> {
  return (await json(response)).code;
}

describe("Space API: delete, listDeleted, restore", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  async function start(bindings?: Record<string, string>) {
    service = await startService(bindings ? { bindings } : {});
    return service;
  }

  async function create(svc: TestService, account: TestAccount, body: Record<string, unknown>) {
    const response = await svc.fetch("/v1/spaces", {
      method: "POST",
      headers: headers(account.sessionToken),
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 201);
    return json(response);
  }

  function remove(svc: TestService, account: TestAccount, id: unknown, version: unknown) {
    return svc.fetch(`/v1/spaces/${String(id)}`, {
      method: "DELETE",
      headers: headers(account.sessionToken),
      body: JSON.stringify({ version }),
    });
  }

  function restore(svc: TestService, account: TestAccount, id: unknown) {
    return svc.fetch(`/v1/spaces/${String(id)}/restore`, {
      method: "POST",
      headers: headers(account.sessionToken),
    });
  }

  async function list(svc: TestService, account: TestAccount) {
    return array(await svc.fetch("/v1/spaces", { headers: headers(account.sessionToken) }));
  }

  async function listDeleted(svc: TestService, account: TestAccount) {
    return array(await svc.fetch("/v1/spaces/deleted", { headers: headers(account.sessionToken) }));
  }

  function get(svc: TestService, account: TestAccount, id: unknown) {
    return svc.fetch(`/v1/spaces/${String(id)}`, { headers: headers(account.sessionToken) });
  }

  async function addMember(svc: TestService, spaceId: unknown, account: TestAccount) {
    await (
      await svc.d1()
    )
      .prepare(
        "INSERT INTO space_memberships (space_id, account_id, role, joined_at) VALUES (?, ?, 'member', ?)",
      )
      .bind(spaceId, account.accountId, Date.now())
      .run();
  }

  async function backdate(svc: TestService, spaceId: unknown, ago: number) {
    await (
      await svc.d1()
    )
      .prepare("UPDATE spaces SET deleted_at = ? WHERE id = ?")
      .bind(Date.now() - ago, spaceId)
      .run();
  }

  test("the Owner deletes a Space; every member stops seeing it and only the Owner lists it as deleted", async () => {
    const svc = await start();
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1, { email: "owner@example.com" });
    const member = await createTestAccount(d1, { email: "member@example.com" });
    const space = await create(svc, owner, { name: "Payments", key: "PAY", color: "tile-2" });
    const kept = await create(svc, owner, { name: "Platform", key: "PLT", color: "tile-1" });
    await addMember(svc, space.id, member);

    const before = Date.now();
    const response = await remove(svc, owner, space.id, 1);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), WEB);
    const deleted = await json(response);
    assert.deepEqual(
      { ...deleted, deletedAt: undefined, restoreUntil: undefined },
      {
        id: space.id,
        name: "Payments",
        key: "PAY",
        color: "tile-2",
        memberCount: 2,
        deletedAt: undefined,
        restoreUntil: undefined,
      },
    );
    const deletedAt = Number(deleted.deletedAt);
    assert.ok(deletedAt >= before && deletedAt <= Date.now());
    assert.equal(deleted.restoreUntil, deletedAt + 7 * DAY);

    assert.deepEqual(
      (await list(svc, owner)).map(({ id }) => id),
      [kept.id],
    );
    assert.deepEqual(await list(svc, member), []);
    for (const account of [owner, member]) {
      const got = await get(svc, account, space.id);
      assert.equal(got.status, 404);
      assert.equal(await errorCode(got), "NOT_FOUND");
    }
    assert.deepEqual(await listDeleted(svc, owner), [deleted]);
    assert.deepEqual(await listDeleted(svc, member), []);
  });

  test("Members get OWNER_ONLY, others NOT_FOUND, and a stale version VERSION_CONFLICT", async () => {
    const svc = await start();
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1, { email: "owner@example.com" });
    const member = await createTestAccount(d1, { email: "member@example.com" });
    const stranger = await createTestAccount(d1, { email: "stranger@example.com" });
    const space = await create(svc, owner, { name: "Payments", key: "PAY", color: "tile-1" });
    await addMember(svc, space.id, member);

    const asMember = await remove(svc, member, space.id, 1);
    assert.equal(asMember.status, 403);
    assert.equal(await errorCode(asMember), "OWNER_ONLY");
    for (const [account, id] of [
      [stranger, space.id],
      [owner, "01930000-0000-7000-8000-000000000000"],
    ] as const) {
      const response = await remove(svc, account, id, 1);
      assert.equal(response.status, 404);
      assert.equal(await errorCode(response), "NOT_FOUND");
    }

    const renamed = await json(
      await svc.fetch(`/v1/spaces/${String(space.id)}`, {
        method: "PUT",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ name: "Billing", key: "PAY", color: "tile-1", version: 1 }),
      }),
    );
    const stale = await remove(svc, owner, space.id, 1);
    assert.equal(stale.status, 409);
    const body = await json(stale);
    assert.equal(body.code, "VERSION_CONFLICT");
    assert.deepEqual(body.data, renamed);
    assert.equal((await list(svc, member)).length, 1);

    assert.equal((await remove(svc, owner, space.id, 2)).status, 200);
    const again = await remove(svc, owner, space.id, 3);
    assert.equal(again.status, 404);
    assert.equal(await errorCode(again), "NOT_FOUND");
  });

  test("a deleted Space keeps its key and former keys reserved", async () => {
    const svc = await start();
    const owner = await createTestAccount(await svc.d1());
    const space = await create(svc, owner, { name: "Payments", key: "PAY", color: "tile-1" });
    await svc.fetch(`/v1/spaces/${String(space.id)}`, {
      method: "PUT",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ name: "Payments", key: "PMT", color: "tile-1", version: 1 }),
    });
    assert.equal((await remove(svc, owner, space.id, 2)).status, 200);

    for (const key of ["PMT", "PAY"]) {
      const response = await svc.fetch("/v1/spaces", {
        method: "POST",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ name: "New", key, color: "tile-1" }),
      });
      assert.equal(response.status, 409, key);
      assert.equal(await errorCode(response), "SPACE_KEY_TAKEN", key);
    }
  });

  test("restore brings back name, key, color, and every membership within 7 days", async () => {
    const svc = await start();
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1, { email: "owner@example.com" });
    const member = await createTestAccount(d1, { email: "member@example.com" });
    const space = await create(svc, owner, { name: "Payments", key: "PAY", color: "tile-3" });
    await addMember(svc, space.id, member);
    const [shared] = await list(svc, member);
    assert.ok(shared);
    assert.equal((await remove(svc, owner, space.id, 1)).status, 200);
    await backdate(svc, space.id, 7 * DAY - 60_000);

    const asMember = await restore(svc, member, space.id);
    assert.equal(asMember.status, 403);
    assert.equal(await errorCode(asMember), "OWNER_ONLY");

    const response = await restore(svc, owner, space.id);
    assert.equal(response.status, 200);
    const restored = await json(response);
    const same = { version: undefined, updatedAt: undefined };
    assert.deepEqual({ ...restored, ...same }, { ...space, memberCount: 2, ...same });
    assert.ok(Number(restored.version) > Number(space.version));
    const [memberView, ...others] = await list(svc, member);
    assert.deepEqual(others, []);
    assert.deepEqual({ ...memberView, ...same }, { ...shared, ...same });
    assert.deepEqual(await listDeleted(svc, owner), []);
    assert.equal((await get(svc, owner, space.id)).status, 200);

    // A live Space has nothing to restore.
    const live = await restore(svc, owner, space.id);
    assert.equal(live.status, 404);
    assert.equal(await errorCode(live), "NOT_FOUND");
  });

  test("after 7 days restore answers RESTORE_EXPIRED and the Space leaves Recently deleted", async () => {
    const svc = await start();
    const owner = await createTestAccount(await svc.d1());
    const stranger = await createTestAccount(await svc.d1(), { email: "stranger@example.com" });
    const space = await create(svc, owner, { name: "Payments", key: "PAY", color: "tile-1" });
    const recent = await create(svc, owner, { name: "Platform", key: "PLT", color: "tile-1" });
    assert.equal((await remove(svc, owner, space.id, 1)).status, 200);
    assert.equal((await remove(svc, owner, recent.id, 1)).status, 200);
    await backdate(svc, space.id, 7 * DAY + 60_000);
    await backdate(svc, recent.id, DAY);

    const expired = await restore(svc, owner, space.id);
    assert.equal(expired.status, 410);
    assert.equal(await errorCode(expired), "RESTORE_EXPIRED");
    assert.deepEqual(
      (await listDeleted(svc, owner)).map(({ id }) => id),
      [recent.id],
    );
    const hidden = await restore(svc, stranger, recent.id);
    assert.equal(hidden.status, 404);
    assert.equal(await errorCode(hidden), "NOT_FOUND");
  });

  test("restoring past the live Space limit answers SPACE_LIMIT_REACHED", async () => {
    const svc = await start();
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1);
    const space = await create(svc, owner, { name: "Payments", key: "PAY", color: "tile-1" });
    assert.equal((await remove(svc, owner, space.id, 1)).status, 200);
    const now = Date.now();
    await d1.batch(
      Array.from({ length: 100 }, (_, index) =>
        d1
          .prepare(
            "INSERT INTO spaces (id, owner_account_id, name, key, color, version, created_at, updated_at) VALUES (?, ?, ?, ?, 'tile-1', 1, ?, ?)",
          )
          .bind(
            `seed-${index}`,
            owner.accountId,
            `Seed ${index}`,
            `S${String.fromCharCode(65 + Math.floor(index / 26))}${String.fromCharCode(65 + (index % 26))}`,
            now,
            now,
          ),
      ),
    );

    const response = await restore(svc, owner, space.id);
    assert.equal(response.status, 409);
    assert.equal(await errorCode(response), "SPACE_LIMIT_REACHED");
  });

  test("a denying entitlement refuses delete and restore with ENTITLEMENT_REQUIRED", async () => {
    const svc = await start({ SIGO_SPACE_ENTITLEMENT: "deny" });
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1);
    const now = Date.now();
    await d1.batch([
      d1
        .prepare(
          "INSERT INTO spaces (id, owner_account_id, name, key, color, version, created_at, updated_at, deleted_at) VALUES ('live', ?, 'Live', 'LIV', 'tile-1', 1, ?, ?, NULL), ('gone', ?, 'Gone', 'GON', 'tile-1', 1, ?, ?, ?)",
        )
        .bind(owner.accountId, now, now, owner.accountId, now, now, now),
      d1
        .prepare(
          "INSERT INTO space_memberships (space_id, account_id, role, joined_at) VALUES ('live', ?, 'owner', ?), ('gone', ?, 'owner', ?)",
        )
        .bind(owner.accountId, now, owner.accountId, now),
    ]);

    for (const response of [
      await remove(svc, owner, "live", 1),
      await restore(svc, owner, "gone"),
    ]) {
      assert.equal(response.status, 402);
      assert.equal(await errorCode(response), "ENTITLEMENT_REQUIRED");
    }
  });
});
