import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Miniflare } from "miniflare";
import { afterEach, describe, test } from "vitest";

import { createTestAccount, type TestAccount } from "./accounts.ts";
import { applyMigrations, migrationFiles } from "./d1.ts";
import { startService, type TestService } from "./service.ts";
import { addSpaceMember } from "./spaces.ts";

// Space roles and the read-only member list (ADR-0052, SIGO-581) through the built API Worker on miniflare D1.

const WEB = "https://web.test";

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
  return value.map((item: unknown) => {
    assert.ok(item && typeof item === "object");
    return Object.fromEntries(Object.entries(item));
  });
}

async function createSpace(svc: TestService, owner: TestAccount, key = "PAY") {
  const response = await svc.fetch("/v1/spaces", {
    method: "POST",
    headers: headers(owner.sessionToken),
    body: JSON.stringify({ name: "Payments", key, color: "tile-1" }),
  });
  assert.equal(response.status, 201);
  return json(response);
}

function getSpace(svc: TestService, account: TestAccount, id: unknown) {
  return svc.fetch(`/v1/spaces/${String(id)}`, { headers: headers(account.sessionToken) });
}

function listMembers(svc: TestService, account: TestAccount, id: unknown) {
  return svc.fetch(`/v1/spaces/${String(id)}/members`, { headers: headers(account.sessionToken) });
}

describe("Space membership foundations", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  async function people() {
    service = await startService();
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
    const member = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
    const guest = await createTestAccount(d1, { name: "Sam", email: "sam@studio.dev" });
    const stranger = await createTestAccount(d1, { name: "Eve", email: "eve@example.com" });
    return { svc: service, d1, owner, member, guest, stranger };
  }

  test("creating a Space records the Owner's joined event via created", async () => {
    const { svc, d1, owner } = await people();
    const space = await createSpace(svc, owner);

    const events = await d1
      .prepare(
        "SELECT kind, actor_account_id, subject_account_id, role, via, created_at FROM space_member_events WHERE space_id = ?",
      )
      .bind(space.id)
      .all();
    assert.deepEqual(events.results, [
      {
        kind: "joined",
        actor_account_id: owner.accountId,
        subject_account_id: owner.accountId,
        role: "owner",
        via: "created",
        created_at: space.createdAt,
      },
    ]);
    const membership = await d1
      .prepare("SELECT role, via, invited_by FROM space_memberships WHERE space_id = ?")
      .bind(space.id)
      .first();
    assert.deepEqual(membership, { role: "owner", via: "created", invited_by: null });
  });

  test("the database accepts only the owner, member, and guest roles", async () => {
    const { svc, d1, owner, stranger } = await people();
    const space = await createSpace(svc, owner);
    await assert.rejects(
      d1
        .prepare(
          "INSERT INTO space_memberships (space_id, account_id, role, joined_at, via) VALUES (?, ?, 'admin', ?, 'invitation')",
        )
        .bind(space.id, stranger.accountId, Date.now())
        .run(),
      /CHECK constraint failed/,
    );
    await assert.rejects(
      d1
        .prepare(
          "INSERT INTO space_memberships (space_id, account_id, role, joined_at, via) VALUES (?, ?, 'member', ?, 'magic')",
        )
        .bind(space.id, stranger.accountId, Date.now())
        .run(),
      /CHECK constraint failed/,
    );
  });

  test("members.list shows emails to the Owner only and hides the Space from non-members", async () => {
    const { svc, d1, owner, member, guest, stranger } = await people();
    const space = await createSpace(svc, owner);
    await addSpaceMember(d1, space.id, member, { invitedBy: owner, joinedAt: 1_000 });
    await addSpaceMember(d1, space.id, guest, { role: "guest", via: "link", joinedAt: 2_000 });

    const asOwner = await array(await listMembers(svc, owner, space.id));
    assert.deepEqual(asOwner, [
      {
        accountId: owner.accountId,
        name: "Leen",
        email: "leen@example.com",
        role: "owner",
        via: "created",
        joinedAt: space.createdAt,
        you: true,
      },
      {
        accountId: member.accountId,
        name: "Mei",
        email: "mei@example.com",
        role: "member",
        via: "invitation",
        joinedAt: 1_000,
        you: false,
      },
      {
        accountId: guest.accountId,
        name: "Sam",
        email: "sam@studio.dev",
        role: "guest",
        via: "link",
        joinedAt: 2_000,
        you: false,
      },
    ]);

    for (const viewer of [member, guest]) {
      const rows = await array(await listMembers(svc, viewer, space.id));
      assert.deepEqual(
        rows.map((row) => [row.name, "email" in row, row.you]),
        [
          ["Leen", false, viewer === owner],
          ["Mei", false, viewer === member],
          ["Sam", false, viewer === guest],
        ],
      );
    }

    const hidden = await listMembers(svc, stranger, space.id);
    assert.equal(hidden.status, 404);
    assert.equal((await json(hidden)).code, "NOT_FOUND");
    const unknown = await listMembers(svc, owner, "01930000-0000-7000-8000-000000000000");
    assert.equal(unknown.status, 404);
  });

  test("canInvite follows the role and the Members can invite switch", async () => {
    const { svc, d1, owner, member, guest } = await people();
    const space = await createSpace(svc, owner);
    await addSpaceMember(d1, space.id, member);
    await addSpaceMember(d1, space.id, guest, { role: "guest" });

    const canInvite = async (account: TestAccount) =>
      (await json(await getSpace(svc, account, space.id))).canInvite;
    assert.equal(space.canInvite, true);
    assert.equal(await canInvite(owner), true);
    assert.equal(await canInvite(member), true);
    assert.equal(await canInvite(guest), false);

    await d1.prepare("UPDATE spaces SET members_can_invite = 0 WHERE id = ?").bind(space.id).run();
    assert.equal(await canInvite(owner), true);
    assert.equal(await canInvite(member), false);
    assert.equal(await canInvite(guest), false);
    const listed = await array(
      await svc.fetch("/v1/spaces", { headers: headers(member.sessionToken) }),
    );
    assert.deepEqual(
      listed.map((item) => [item.role, item.canInvite]),
      [["member", false]],
    );
  });

  test("Guests are refused every Space write with GUEST_READ_ONLY and nothing changes", async () => {
    const { svc, d1, owner, guest } = await people();
    const space = await createSpace(svc, owner);
    await addSpaceMember(d1, space.id, guest, { role: "guest" });
    const guestHeaders = headers(guest.sessionToken);

    const update = await svc.fetch(`/v1/spaces/${String(space.id)}`, {
      method: "PUT",
      headers: guestHeaders,
      body: JSON.stringify({ name: "Hijacked", version: 1 }),
    });
    const remove = await svc.fetch(`/v1/spaces/${String(space.id)}`, {
      method: "DELETE",
      headers: guestHeaders,
      body: JSON.stringify({ version: 1 }),
    });
    for (const response of [update, remove]) {
      assert.equal(response.status, 403);
      assert.equal((await json(response)).code, "GUEST_READ_ONLY");
    }
    assert.deepEqual(
      { ...(await json(await getSpace(svc, owner, space.id))) },
      { ...space, memberCount: 2 },
    );

    await d1
      .prepare("UPDATE spaces SET deleted_at = ? WHERE id = ?")
      .bind(Date.now(), space.id)
      .run();
    const restore = await svc.fetch(`/v1/spaces/${String(space.id)}/restore`, {
      method: "POST",
      headers: guestHeaders,
    });
    assert.equal(restore.status, 403);
    assert.equal((await json(restore)).code, "GUEST_READ_ONLY");
  });
});

describe("Space membership migration", () => {
  test("existing Owners become via created with a joined event, and other rows become invited Members", async () => {
    const mf = new Miniflare({
      modules: true,
      script: "export default { fetch() { return new Response(null); } };",
      d1Databases: { DB: randomUUID() },
    });
    try {
      const d1 = await mf.getD1Database("DB");
      const files = migrationFiles();
      const at = files.findIndex((file) => file.includes("space_membership_roles"));
      assert.ok(at > 0);
      await applyMigrations(d1, files.slice(0, at));
      await d1.batch([
        d1.prepare(
          "INSERT INTO spaces (id, owner_account_id, name, key, color, version, created_at, updated_at) VALUES ('s1', 'leen', 'Payments', 'PAY', 'tile-1', 1, 10, 10)",
        ),
        d1.prepare(
          "INSERT INTO space_memberships (space_id, account_id, role, joined_at) VALUES ('s1', 'leen', 'owner', 10), ('s1', 'mei', 'member', 20)",
        ),
      ]);

      await applyMigrations(d1, files.slice(at));

      const members = await d1
        .prepare(
          "SELECT account_id, role, via, invited_by, joined_at FROM space_memberships ORDER BY joined_at",
        )
        .all();
      assert.deepEqual(members.results, [
        { account_id: "leen", role: "owner", via: "created", invited_by: null, joined_at: 10 },
        { account_id: "mei", role: "member", via: "invitation", invited_by: null, joined_at: 20 },
      ]);
      const events = await d1
        .prepare(
          "SELECT space_id, kind, actor_account_id, subject_account_id, role, via, created_at FROM space_member_events",
        )
        .all();
      assert.deepEqual(events.results, [
        {
          space_id: "s1",
          kind: "joined",
          actor_account_id: "leen",
          subject_account_id: "leen",
          role: "owner",
          via: "created",
          created_at: 10,
        },
      ]);
      const space = await d1.prepare("SELECT members_can_invite FROM spaces").first();
      assert.deepEqual(space, { members_can_invite: 1 });
    } finally {
      await mf.dispose();
    }
  });
});
