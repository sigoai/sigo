import assert from "node:assert/strict";

import { afterEach, describe, test } from "vitest";

import { createTestAccount, type TestAccount } from "./accounts.ts";
import { startService, type TestService } from "./service.ts";

// Purging Spaces for good (ADR-0043) through the built API Worker on miniflare D1: the cron sweep removes Spaces deleted
// more than 7 days ago, and deleting an Account removes the Spaces it owns plus its memberships elsewhere.
// There are no fake timers: tests backdate `deleted_at` in D1 and then fire the scheduled handler.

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

async function create(svc: TestService, account: TestAccount, key: string) {
  const response = await svc.fetch("/v1/spaces", {
    method: "POST",
    headers: headers(account.sessionToken),
    body: JSON.stringify({ name: `Space ${key}`, key, color: "tile-1" }),
  });
  assert.equal(response.status, 201, key);
  return json(response);
}

async function rekey(
  svc: TestService,
  account: TestAccount,
  space: Record<string, unknown>,
  key: string,
) {
  const response = await svc.fetch(`/v1/spaces/${String(space.id)}`, {
    method: "PUT",
    headers: headers(account.sessionToken),
    body: JSON.stringify({ name: space.name, key, color: space.color, version: space.version }),
  });
  assert.equal(response.status, 200);
  return json(response);
}

async function remove(svc: TestService, account: TestAccount, space: Record<string, unknown>) {
  const response = await svc.fetch(`/v1/spaces/${String(space.id)}`, {
    method: "DELETE",
    headers: headers(account.sessionToken),
    body: JSON.stringify({ version: space.version }),
  });
  assert.equal(response.status, 200);
}

function restore(svc: TestService, account: TestAccount, id: unknown) {
  return svc.fetch(`/v1/spaces/${String(id)}/restore`, {
    method: "POST",
    headers: headers(account.sessionToken),
  });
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

async function scheduled(svc: TestService) {
  const worker = await svc.miniflare.getWorker();
  return worker.scheduled({ cron: "*/5 * * * *" });
}

/** Space ids that still have any row in `spaces`, `space_memberships`, or `space_key_aliases`. */
async function storedSpaceIds(svc: TestService): Promise<string[]> {
  const { results } = await (
    await svc.d1()
  )
    .prepare(
      `SELECT id FROM spaces UNION SELECT space_id FROM space_memberships UNION SELECT space_id FROM space_key_aliases`,
    )
    .all<{ id: string }>();
  return results.map(({ id }) => id).sort();
}

async function memberships(svc: TestService, accountId: string): Promise<string[]> {
  const { results } = await (
    await svc.d1()
  )
    .prepare("SELECT space_id FROM space_memberships WHERE account_id = ? ORDER BY space_id")
    .bind(accountId)
    .all<{ space_id: string }>();
  return results.map(({ space_id }) => space_id);
}

describe("Space purge: cron sweep and Account deletion", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  test("the sweep purges Spaces deleted over 7 days ago with memberships and aliases, and releases their keys", async () => {
    service = await startService();
    const svc = service;
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1, { email: "owner@example.com" });
    const member = await createTestAccount(d1, { email: "member@example.com" });
    const expired = await rekey(svc, owner, await create(svc, owner, "PAY"), "PMT");
    const recent = await create(svc, owner, "PLT");
    const live = await create(svc, owner, "OPS");
    await addMember(svc, expired.id, member);
    await addMember(svc, recent.id, member);
    await remove(svc, owner, expired);
    await remove(svc, owner, recent);
    await backdate(svc, expired.id, 7 * DAY + 60_000);
    await backdate(svc, recent.id, 7 * DAY - 60_000);

    await scheduled(svc);

    assert.deepEqual(await storedSpaceIds(svc), [String(recent.id), String(live.id)].sort());
    const purged = await restore(svc, owner, expired.id);
    assert.equal(purged.status, 404);
    assert.equal((await json(purged)).code, "NOT_FOUND");
    assert.equal((await restore(svc, owner, recent.id)).status, 200);
    for (const key of ["PMT", "PAY"]) await create(svc, owner, key);

    // A second sweep with nothing expired changes nothing.
    await scheduled(svc);
    assert.equal((await storedSpaceIds(svc)).length, 4);
  });

  test("a failing Live Activity sweep neither stops the purge nor hides the failure", async () => {
    service = await startService();
    const svc = service;
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1);
    const expired = await create(svc, owner, "PAY");
    await remove(svc, owner, expired);
    await backdate(svc, expired.id, 7 * DAY + 60_000);
    // The Live Activity sweep starts by pruning this table, so without it that sweep throws at once.
    await d1.prepare("DROP TABLE live_activity_reports").run();

    const result = await scheduled(svc);

    assert.equal(result.outcome, "exception");
    assert.deepEqual(await storedSpaceIds(svc), []);
  });

  test("deleting an Account purges every Space it owns and removes its memberships elsewhere", async () => {
    service = await startService();
    const svc = service;
    const d1 = await svc.d1();
    const leaving = await createTestAccount(d1, { email: "leaving@example.com" });
    const other = await createTestAccount(d1, { email: "other@example.com" });
    const owned = await rekey(svc, leaving, await create(svc, leaving, "PAY"), "PMT");
    const deleted = await create(svc, leaving, "OLD");
    await remove(svc, leaving, deleted);
    await addMember(svc, owned.id, other);
    const shared = await create(svc, other, "PAY");
    await addMember(svc, shared.id, leaving);

    const response = await svc.fetch("/api/auth/delete-user", {
      method: "POST",
      headers: headers(leaving.sessionToken),
      body: "{}",
    });
    assert.equal(response.status, 200);

    assert.deepEqual(await storedSpaceIds(svc), [String(shared.id)]);
    assert.deepEqual(await memberships(svc, leaving.accountId), []);
    assert.deepEqual(await memberships(svc, other.accountId), [String(shared.id)]);
    const kept = await svc.fetch(`/v1/spaces/${String(shared.id)}`, {
      headers: headers(other.sessionToken),
    });
    assert.equal(kept.status, 200);
    assert.equal((await json(kept)).memberCount, 1);
  });
});
