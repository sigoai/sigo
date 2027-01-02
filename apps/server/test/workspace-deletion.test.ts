import assert from "node:assert/strict";

import { afterEach, describe, test } from "vitest";

import { createTestAccount, type TestAccount } from "./accounts.ts";
import { certifyGrantChange } from "./grant-fixtures.ts";
import { startService, type ServiceOptions, type TestService } from "./service.ts";
import { addWorkspaceMember, seedWorkspaces } from "./workspaces.ts";

// Deleting and restoring Workspaces (ADR-0045) through the built API Worker on miniflare D1. There are no fake timers:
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

describe("Workspace API: delete, listDeleted, restore", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  async function start(options: ServiceOptions = {}) {
    service = await startService(options);
    return service;
  }

  async function create(svc: TestService, account: TestAccount, body: Record<string, unknown>) {
    const response = await svc.fetch("/v1/workspaces", {
      method: "POST",
      headers: headers(account.sessionToken),
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 201);
    return json(response);
  }

  function remove(svc: TestService, account: TestAccount, id: unknown, version: unknown) {
    return svc.fetch(`/v1/workspaces/${String(id)}`, {
      method: "DELETE",
      headers: headers(account.sessionToken),
      body: JSON.stringify({ version }),
    });
  }

  function restore(svc: TestService, account: TestAccount, id: unknown) {
    return svc.fetch(`/v1/workspaces/${String(id)}/restore`, {
      method: "POST",
      headers: headers(account.sessionToken),
    });
  }

  async function list(svc: TestService, account: TestAccount) {
    return array(await svc.fetch("/v1/workspaces", { headers: headers(account.sessionToken) }));
  }

  async function listDeleted(svc: TestService, account: TestAccount) {
    return array(
      await svc.fetch("/v1/workspaces/deleted", { headers: headers(account.sessionToken) }),
    );
  }

  function get(svc: TestService, account: TestAccount, id: unknown) {
    return svc.fetch(`/v1/workspaces/${String(id)}`, { headers: headers(account.sessionToken) });
  }

  async function addMember(svc: TestService, workspaceId: unknown, account: TestAccount) {
    await addWorkspaceMember(await svc.d1(), workspaceId, account);
  }

  async function backdate(svc: TestService, workspaceId: unknown, ago: number) {
    const d1 = await svc.d1();
    await certifyGrantChange(d1, workspaceId, () =>
      d1
        .prepare("UPDATE workspaces SET deleted_at = ? WHERE id = ?")
        .bind(Date.now() - ago, workspaceId)
        .run(),
    );
  }

  test("the Owner deletes a Workspace; every member stops seeing it and only the Owner lists it as deleted", async () => {
    const svc = await start();
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1, { email: "owner@example.com" });
    const member = await createTestAccount(d1, { email: "member@example.com" });
    const workspace = await create(svc, owner, {
      name: "Payments",
      key: "PAY",
      address: "payments",
      color: "tile-2",
    });
    const kept = await create(svc, owner, {
      name: "Platform",
      key: "PLT",
      address: "platform",
      color: "tile-1",
    });
    await addMember(svc, workspace.id, member);

    const before = Date.now();
    const response = await remove(svc, owner, workspace.id, 1);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), WEB);
    const deleted = await json(response);
    assert.deepEqual(
      { ...deleted, deletedAt: undefined, restoreUntil: undefined },
      {
        id: workspace.id,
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
      const got = await get(svc, account, workspace.id);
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
    const workspace = await create(svc, owner, {
      name: "Payments",
      key: "PAY",
      address: "payments",
      color: "tile-1",
    });
    await addMember(svc, workspace.id, member);

    const asMember = await remove(svc, member, workspace.id, 1);
    assert.equal(asMember.status, 403);
    assert.equal(await errorCode(asMember), "OWNER_ONLY");
    for (const [account, id] of [
      [stranger, workspace.id],
      [owner, "01930000-0000-7000-8000-000000000000"],
    ] as const) {
      const response = await remove(svc, account, id, 1);
      assert.equal(response.status, 404);
      assert.equal(await errorCode(response), "NOT_FOUND");
    }

    const renamed = await json(
      await svc.fetch(`/v1/workspaces/${String(workspace.id)}`, {
        method: "PUT",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({
          name: "Billing",
          key: "PAY",
          address: "billing-team",
          color: "tile-1",
          version: 1,
        }),
      }),
    );
    const stale = await remove(svc, owner, workspace.id, 1);
    assert.equal(stale.status, 409);
    const body = await json(stale);
    assert.equal(body.code, "VERSION_CONFLICT");
    assert.deepEqual(body.data, renamed);
    assert.equal((await list(svc, member)).length, 1);

    assert.equal((await remove(svc, owner, workspace.id, 2)).status, 200);
    const again = await remove(svc, owner, workspace.id, 3);
    assert.equal(again.status, 404);
    assert.equal(await errorCode(again), "NOT_FOUND");
  });

  test("a deleted Workspace keeps its key and former keys reserved", async () => {
    const svc = await start();
    const owner = await createTestAccount(await svc.d1());
    const workspace = await create(svc, owner, {
      name: "Payments",
      key: "PAY",
      address: "payments",
      color: "tile-1",
    });
    await svc.fetch(`/v1/workspaces/${String(workspace.id)}`, {
      method: "PUT",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({
        name: "Payments",
        key: "PMT",
        address: "payments",
        color: "tile-1",
        version: 1,
      }),
    });
    assert.equal((await remove(svc, owner, workspace.id, 2)).status, 200);

    for (const key of ["PMT", "PAY"]) {
      const response = await svc.fetch("/v1/workspaces", {
        method: "POST",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ name: "New", key, address: key.toLowerCase(), color: "tile-1" }),
      });
      assert.equal(response.status, 409, key);
      assert.equal(await errorCode(response), "WORKSPACE_KEY_TAKEN", key);
    }
  });

  test("restore brings back name, key, color, and every membership within 7 days", async () => {
    const svc = await start();
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1, { email: "owner@example.com" });
    const member = await createTestAccount(d1, { email: "member@example.com" });
    const workspace = await create(svc, owner, {
      name: "Payments",
      key: "PAY",
      address: "payments",
      color: "tile-3",
    });
    await addMember(svc, workspace.id, member);
    const [shared] = await list(svc, member);
    assert.ok(shared);
    assert.equal((await remove(svc, owner, workspace.id, 1)).status, 200);
    await backdate(svc, workspace.id, 7 * DAY - 60_000);

    const asMember = await restore(svc, member, workspace.id);
    assert.equal(asMember.status, 403);
    assert.equal(await errorCode(asMember), "OWNER_ONLY");

    const response = await restore(svc, owner, workspace.id);
    assert.equal(response.status, 200);
    const restored = await json(response);
    const same = { version: undefined, updatedAt: undefined };
    assert.deepEqual({ ...restored, ...same }, { ...workspace, memberCount: 2, ...same });
    assert.ok(Number(restored.version) > Number(workspace.version));
    const [memberView, ...others] = await list(svc, member);
    assert.deepEqual(others, []);
    assert.deepEqual({ ...memberView, ...same }, { ...shared, ...same });
    assert.deepEqual(await listDeleted(svc, owner), []);
    assert.equal((await get(svc, owner, workspace.id)).status, 200);

    // A live Workspace has nothing to restore.
    const live = await restore(svc, owner, workspace.id);
    assert.equal(live.status, 404);
    assert.equal(await errorCode(live), "NOT_FOUND");
  });

  test("after 7 days restore answers RESTORE_EXPIRED and the Workspace leaves Recently deleted", async () => {
    const svc = await start();
    const owner = await createTestAccount(await svc.d1());
    const stranger = await createTestAccount(await svc.d1(), { email: "stranger@example.com" });
    const workspace = await create(svc, owner, {
      name: "Payments",
      key: "PAY",
      address: "payments",
      color: "tile-1",
    });
    const recent = await create(svc, owner, {
      name: "Platform",
      key: "PLT",
      address: "platform",
      color: "tile-1",
    });
    assert.equal((await remove(svc, owner, workspace.id, 1)).status, 200);
    assert.equal((await remove(svc, owner, recent.id, 1)).status, 200);
    await backdate(svc, workspace.id, 7 * DAY + 60_000);
    await backdate(svc, recent.id, DAY);

    const expired = await restore(svc, owner, workspace.id);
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

  test("restoring past the live Workspace limit answers WORKSPACE_LIMIT_REACHED", async () => {
    const svc = await start();
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1);
    const workspace = await create(svc, owner, {
      name: "Payments",
      key: "PAY",
      address: "payments",
      color: "tile-1",
    });
    assert.equal((await remove(svc, owner, workspace.id, 1)).status, 200);
    const now = Date.now();
    await d1.batch(
      Array.from({ length: 100 }, (_, index) =>
        d1
          .prepare(
            "INSERT INTO workspaces (id, owner_account_id, name, key, address, color, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'tile-1', 1, ?, ?)",
          )
          .bind(
            `seed-${index}`,
            owner.accountId,
            `Seed ${index}`,
            `seed-${index}`,
            `S${String.fromCharCode(65 + Math.floor(index / 26))}${String.fromCharCode(65 + (index % 26))}`,
            now,
            now,
          ),
      ),
    );

    const response = await restore(svc, owner, workspace.id);
    assert.equal(response.status, 409);
    assert.equal(await errorCode(response), "WORKSPACE_LIMIT_REACHED");
  });

  test("a denying entitlement refuses delete and restore with ENTITLEMENT_REQUIRED", async () => {
    const svc = await start({ workspaceEntitlement: "deny" });
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1);
    await seedWorkspaces(d1, owner, [
      { id: "live", name: "Live", key: "LIV" },
      { id: "gone", name: "Gone", key: "GON", deletedAt: Date.now() },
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
