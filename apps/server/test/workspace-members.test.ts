import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { accountAcceptsRegistration, readAccountProfiles } from "@sigo/accounts/server";
import {
  alwaysAllowWorkspaceEntitlement,
  handleWorkspacesRequest,
  resolveWorkspaceAuthors,
  type WorkspaceMembershipEffects,
} from "@sigo/workspaces/server";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";
import { Miniflare } from "miniflare";
import { afterEach, describe, test } from "vitest";

import { createTestAccount, type TestAccount } from "./accounts.ts";
import { applyMigrations, migrationFiles } from "./d1.ts";
import { startService, type TestService } from "./service.ts";
import { addWorkspaceMember } from "./workspaces.ts";

// Workspace roles and the read-only member list (ADR-0052, SIGO-581) through the built API Worker on miniflare D1.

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

async function createWorkspace(svc: TestService, owner: TestAccount, key = "PAY") {
  const response = await svc.fetch("/v1/workspaces", {
    method: "POST",
    headers: headers(owner.sessionToken),
    body: JSON.stringify({ name: "Payments", key, color: "tile-1" }),
  });
  assert.equal(response.status, 201);
  return json(response);
}

function getWorkspace(svc: TestService, account: TestAccount, id: unknown) {
  return svc.fetch(`/v1/workspaces/${String(id)}`, { headers: headers(account.sessionToken) });
}

function listMembers(svc: TestService, account: TestAccount, id: unknown) {
  return svc.fetch(`/v1/workspaces/${String(id)}/members`, {
    headers: headers(account.sessionToken),
  });
}

describe("Workspace membership foundations", () => {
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

  test("creating a Workspace records the Owner's joined event via created", async () => {
    const { svc, d1, owner } = await people();
    const workspace = await createWorkspace(svc, owner);

    const events = await d1
      .prepare(
        "SELECT kind, actor_account_id, subject_account_id, role, via, created_at FROM workspace_member_events WHERE workspace_id = ?",
      )
      .bind(workspace.id)
      .all();
    assert.deepEqual(events.results, [
      {
        kind: "joined",
        actor_account_id: owner.accountId,
        subject_account_id: owner.accountId,
        role: "owner",
        via: "created",
        created_at: workspace.createdAt,
      },
    ]);
    const membership = await d1
      .prepare("SELECT role, via, invited_by FROM workspace_memberships WHERE workspace_id = ?")
      .bind(workspace.id)
      .first();
    assert.deepEqual(membership, { role: "owner", via: "created", invited_by: null });
  });

  test("the database accepts only the owner, member, and guest roles", async () => {
    const { svc, d1, owner, stranger } = await people();
    const workspace = await createWorkspace(svc, owner);
    await assert.rejects(
      d1
        .prepare(
          "INSERT INTO workspace_memberships (workspace_id, account_id, role, joined_at, via) VALUES (?, ?, 'admin', ?, 'invitation')",
        )
        .bind(workspace.id, stranger.accountId, Date.now())
        .run(),
      /CHECK constraint failed/,
    );
    await assert.rejects(
      d1
        .prepare(
          "INSERT INTO workspace_memberships (workspace_id, account_id, role, joined_at, via) VALUES (?, ?, 'member', ?, 'magic')",
        )
        .bind(workspace.id, stranger.accountId, Date.now())
        .run(),
      /CHECK constraint failed/,
    );
  });

  test("members.list shows emails to the Owner only and hides the Workspace from non-members", async () => {
    const { svc, d1, owner, member, guest, stranger } = await people();
    const workspace = await createWorkspace(svc, owner);
    await addWorkspaceMember(d1, workspace.id, member, { invitedBy: owner, joinedAt: 1_000 });
    await addWorkspaceMember(d1, workspace.id, guest, {
      role: "guest",
      via: "link",
      joinedAt: 2_000,
    });

    const asOwner = await array(await listMembers(svc, owner, workspace.id));
    assert.deepEqual(asOwner, [
      {
        accountId: owner.accountId,
        name: "Leen",
        email: "leen@example.com",
        role: "owner",
        via: "created",
        joinedAt: workspace.createdAt,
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
      const rows = await array(await listMembers(svc, viewer, workspace.id));
      assert.deepEqual(
        rows.map((row) => [row.name, "email" in row, row.you]),
        [
          ["Leen", false, viewer === owner],
          ["Mei", false, viewer === member],
          ["Sam", false, viewer === guest],
        ],
      );
    }

    const hidden = await listMembers(svc, stranger, workspace.id);
    assert.equal(hidden.status, 404);
    assert.equal((await json(hidden)).code, "NOT_FOUND");
    const unknown = await listMembers(svc, owner, "01930000-0000-7000-8000-000000000000");
    assert.equal(unknown.status, 404);
  });

  test("canInvite follows the role and the Members can invite switch", async () => {
    const { svc, d1, owner, member, guest } = await people();
    const workspace = await createWorkspace(svc, owner);
    await addWorkspaceMember(d1, workspace.id, member);
    await addWorkspaceMember(d1, workspace.id, guest, { role: "guest" });

    const canInvite = async (account: TestAccount) =>
      (await json(await getWorkspace(svc, account, workspace.id))).canInvite;
    assert.equal(workspace.canInvite, true);
    assert.equal(await canInvite(owner), true);
    assert.equal(await canInvite(member), true);
    assert.equal(await canInvite(guest), false);

    await d1
      .prepare("UPDATE workspaces SET members_can_invite = 0 WHERE id = ?")
      .bind(workspace.id)
      .run();
    assert.equal(await canInvite(owner), true);
    assert.equal(await canInvite(member), false);
    assert.equal(await canInvite(guest), false);
    const listed = await array(
      await svc.fetch("/v1/workspaces", { headers: headers(member.sessionToken) }),
    );
    assert.deepEqual(
      listed.map((item) => [item.role, item.canInvite]),
      [["member", false]],
    );
  });

  test("Guests are refused every Workspace write with GUEST_READ_ONLY and nothing changes", async () => {
    const { svc, d1, owner, guest } = await people();
    const workspace = await createWorkspace(svc, owner);
    await addWorkspaceMember(d1, workspace.id, guest, { role: "guest" });
    const guestHeaders = headers(guest.sessionToken);

    const update = await svc.fetch(`/v1/workspaces/${String(workspace.id)}`, {
      method: "PUT",
      headers: guestHeaders,
      body: JSON.stringify({ name: "Hijacked", version: 1 }),
    });
    const remove = await svc.fetch(`/v1/workspaces/${String(workspace.id)}`, {
      method: "DELETE",
      headers: guestHeaders,
      body: JSON.stringify({ version: 1 }),
    });
    for (const response of [update, remove]) {
      assert.equal(response.status, 403);
      assert.equal((await json(response)).code, "GUEST_READ_ONLY");
    }
    assert.deepEqual(
      { ...(await json(await getWorkspace(svc, owner, workspace.id))) },
      { ...workspace, memberCount: 2 },
    );

    await d1
      .prepare("UPDATE workspaces SET deleted_at = ? WHERE id = ?")
      .bind(Date.now(), workspace.id)
      .run();
    const restore = await svc.fetch(`/v1/workspaces/${String(workspace.id)}/restore`, {
      method: "POST",
      headers: guestHeaders,
    });
    assert.equal(restore.status, 403);
    assert.equal((await json(restore)).code, "GUEST_READ_ONLY");
  });

  test("members.remove removes the member, returns NOT_FOUND on every Workspace route, writes removed event, and is idempotent", async () => {
    const { svc, d1, owner, member, guest, stranger } = await people();
    const workspace = await createWorkspace(svc, owner);
    await addWorkspaceMember(d1, workspace.id, member, { invitedBy: owner, joinedAt: 1_000 });
    await addWorkspaceMember(d1, workspace.id, guest, {
      role: "guest",
      via: "link",
      joinedAt: 2_000,
    });

    // Member cannot remove anyone; Guest gets GUEST_READ_ONLY; non-member gets NOT_FOUND.
    const byMember = await svc.fetch(
      `/v1/workspaces/${String(workspace.id)}/members/${guest.accountId}`,
      {
        method: "DELETE",
        headers: headers(member.sessionToken),
      },
    );
    assert.equal(byMember.status, 403);
    assert.equal((await json(byMember)).code, "OWNER_ONLY");

    const byGuest = await svc.fetch(
      `/v1/workspaces/${String(workspace.id)}/members/${member.accountId}`,
      {
        method: "DELETE",
        headers: headers(guest.sessionToken),
      },
    );
    assert.equal(byGuest.status, 403);
    assert.equal((await json(byGuest)).code, "GUEST_READ_ONLY");

    const byStranger = await svc.fetch(
      `/v1/workspaces/${String(workspace.id)}/members/${member.accountId}`,
      {
        method: "DELETE",
        headers: headers(stranger.sessionToken),
      },
    );
    assert.equal(byStranger.status, 404);
    assert.equal((await json(byStranger)).code, "NOT_FOUND");

    // Owner cannot remove themselves.
    const selfRemove = await svc.fetch(
      `/v1/workspaces/${String(workspace.id)}/members/${owner.accountId}`,
      {
        method: "DELETE",
        headers: headers(owner.sessionToken),
      },
    );
    assert.equal(selfRemove.status, 409);
    assert.equal((await json(selfRemove)).code, "OWNER_CANNOT_LEAVE");

    // Invalid reassignTasksTo (Guest, target itself, or non-member) is rejected and changes nothing.
    for (const badTarget of [guest.accountId, member.accountId, stranger.accountId]) {
      const invalid = await svc.fetch(
        `/v1/workspaces/${String(workspace.id)}/members/${member.accountId}`,
        {
          method: "DELETE",
          headers: headers(owner.sessionToken),
          body: JSON.stringify({ reassignTasksTo: badTarget }),
        },
      );
      assert.equal(invalid.status, 400);
      assert.equal((await json(invalid)).code, "INVALID_REASSIGN_TARGET");
    }

    // Owner removes member, reassigning open tasks to Owner.
    const removed = await svc.fetch(
      `/v1/workspaces/${String(workspace.id)}/members/${member.accountId}`,
      {
        method: "DELETE",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ reassignTasksTo: owner.accountId }),
      },
    );
    assert.equal(removed.status, 200);
    assert.deepEqual(await json(removed), { removed: true });

    // Workspace version does not bump on membership changes.
    const afterWorkspace = await json(await getWorkspace(svc, owner, workspace.id));
    assert.equal(afterWorkspace.version, 1);
    assert.equal(afterWorkspace.memberCount, 2);

    // Every Workspace route returns NOT_FOUND for the removed member, and list omits the Workspace.
    assert.deepEqual(
      await array(await svc.fetch("/v1/workspaces", { headers: headers(member.sessionToken) })),
      [],
    );
    const removedRoutes = [
      await getWorkspace(svc, member, workspace.id),
      await listMembers(svc, member, workspace.id),
      await svc.fetch(`/v1/workspaces/${String(workspace.id)}/members/events`, {
        headers: headers(member.sessionToken),
      }),
      await svc.fetch(`/v1/workspaces/${String(workspace.id)}/members/${member.accountId}/impact`, {
        headers: headers(member.sessionToken),
      }),
      await svc.fetch(`/v1/workspaces/${String(workspace.id)}`, {
        method: "PUT",
        headers: headers(member.sessionToken),
        body: JSON.stringify({ name: "Nope", version: 1 }),
      }),
      await svc.fetch(`/v1/workspaces/${String(workspace.id)}`, {
        method: "DELETE",
        headers: headers(member.sessionToken),
        body: JSON.stringify({ version: 1 }),
      }),
      await svc.fetch(`/v1/workspaces/${String(workspace.id)}/members/${guest.accountId}/role`, {
        method: "PUT",
        headers: headers(member.sessionToken),
        body: JSON.stringify({ role: "member" }),
      }),
      await svc.fetch(`/v1/workspaces/${String(workspace.id)}/members/${guest.accountId}`, {
        method: "DELETE",
        headers: headers(member.sessionToken),
      }),
      await svc.fetch(`/v1/workspaces/${String(workspace.id)}/leave`, {
        method: "POST",
        headers: headers(member.sessionToken),
      }),
    ];
    for (const response of removedRoutes) {
      assert.equal(response.status, 404);
      assert.equal((await json(response)).code, "NOT_FOUND");
    }

    // Repeat removal is idempotent and does not write a second removed event.
    const repeat = await svc.fetch(
      `/v1/workspaces/${String(workspace.id)}/members/${member.accountId}`,
      {
        method: "DELETE",
        headers: headers(owner.sessionToken),
      },
    );
    assert.equal(repeat.status, 200);
    assert.deepEqual(await json(repeat), { removed: false });

    const removedEvents = await d1
      .prepare(
        "SELECT kind, actor_account_id, subject_account_id, role FROM workspace_member_events WHERE workspace_id = ? AND kind = 'removed'",
      )
      .bind(workspace.id)
      .all();
    assert.deepEqual(removedEvents.results, [
      {
        kind: "removed",
        actor_account_id: owner.accountId,
        subject_account_id: member.accountId,
        role: "member",
      },
    ]);

    // Former member resolution derives directly from workspace_memberships.
    const db = drizzle(d1);
    const authors = await resolveWorkspaceAuthors(
      db,
      (ids) => readAccountProfiles(db, ids),
      String(workspace.id),
      [owner.accountId, member.accountId, guest.accountId],
    );
    assert.deepEqual(authors.get(owner.accountId), { name: "Leen", former: false });
    assert.deepEqual(authors.get(guest.accountId), { name: "Sam", former: false });
    assert.deepEqual(authors.get(member.accountId), { name: "Former member", former: true });
  });

  test("leave allows Members and Guests, rejects Owner, and hides the Workspace from non-members", async () => {
    const { svc, d1, owner, member, guest, stranger } = await people();
    const workspace = await createWorkspace(svc, owner);
    await addWorkspaceMember(d1, workspace.id, member, { invitedBy: owner });
    await addWorkspaceMember(d1, workspace.id, guest, { role: "guest" });

    const ownerLeave = await svc.fetch(`/v1/workspaces/${String(workspace.id)}/leave`, {
      method: "POST",
      headers: headers(owner.sessionToken),
    });
    assert.equal(ownerLeave.status, 409);
    assert.equal((await json(ownerLeave)).code, "OWNER_CANNOT_LEAVE");

    const strangerLeave = await svc.fetch(`/v1/workspaces/${String(workspace.id)}/leave`, {
      method: "POST",
      headers: headers(stranger.sessionToken),
    });
    assert.equal(strangerLeave.status, 404);
    assert.equal((await json(strangerLeave)).code, "NOT_FOUND");

    for (const leaver of [member, guest]) {
      const left = await svc.fetch(`/v1/workspaces/${String(workspace.id)}/leave`, {
        method: "POST",
        headers: headers(leaver.sessionToken),
      });
      assert.equal(left.status, 200);
      assert.deepEqual(await json(left), { left: true });
      assert.equal((await getWorkspace(svc, leaver, workspace.id)).status, 404);
    }

    const events = await d1
      .prepare(
        "SELECT kind, actor_account_id, subject_account_id, role FROM workspace_member_events WHERE workspace_id = ? AND kind = 'left' ORDER BY created_at",
      )
      .bind(workspace.id)
      .all();
    assert.deepEqual(events.results, [
      {
        kind: "left",
        actor_account_id: member.accountId,
        subject_account_id: member.accountId,
        role: "member",
      },
      {
        kind: "left",
        actor_account_id: guest.accountId,
        subject_account_id: guest.accountId,
        role: "guest",
      },
    ]);
  });

  test("members.setRole toggles Member and Guest, updates write permissions, and records events", async () => {
    const { svc, d1, owner, member, guest, stranger } = await people();
    const workspace = await createWorkspace(svc, owner);
    await addWorkspaceMember(d1, workspace.id, member, { invitedBy: owner });

    // Non-owner and non-member refusals.
    const byMember = await svc.fetch(
      `/v1/workspaces/${String(workspace.id)}/members/${member.accountId}/role`,
      {
        method: "PUT",
        headers: headers(member.sessionToken),
        body: JSON.stringify({ role: "guest" }),
      },
    );
    assert.equal(byMember.status, 403);
    assert.equal((await json(byMember)).code, "OWNER_ONLY");

    const ownerRole = await svc.fetch(
      `/v1/workspaces/${String(workspace.id)}/members/${owner.accountId}/role`,
      {
        method: "PUT",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ role: "member" }),
      },
    );
    assert.equal(ownerRole.status, 409);
    assert.equal((await json(ownerRole)).code, "OWNER_ROLE_IMMUTABLE");

    const missingTarget = await svc.fetch(
      `/v1/workspaces/${String(workspace.id)}/members/${stranger.accountId}/role`,
      {
        method: "PUT",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ role: "guest" }),
      },
    );
    assert.equal(missingTarget.status, 404);

    // Member -> Guest: cannot write (GUEST_READ_ONLY), canInvite becomes false.
    const demoted = await svc.fetch(
      `/v1/workspaces/${String(workspace.id)}/members/${member.accountId}/role`,
      {
        method: "PUT",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ role: "guest" }),
      },
    );
    assert.equal(demoted.status, 200);
    assert.equal((await json(demoted)).role, "guest");
    const asGuestWorkspace = await json(await getWorkspace(svc, member, workspace.id));
    assert.equal(asGuestWorkspace.role, "guest");
    assert.equal(asGuestWorkspace.canInvite, false);
    const guestWrite = await svc.fetch(`/v1/workspaces/${String(workspace.id)}`, {
      method: "PUT",
      headers: headers(member.sessionToken),
      body: JSON.stringify({ name: "Nope", version: 1 }),
    });
    assert.equal(guestWrite.status, 403);
    assert.equal((await json(guestWrite)).code, "GUEST_READ_ONLY");

    // Idempotent no-op when already Guest writes no duplicate event.
    const sameRole = await svc.fetch(
      `/v1/workspaces/${String(workspace.id)}/members/${member.accountId}/role`,
      {
        method: "PUT",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ role: "guest" }),
      },
    );
    assert.equal(sameRole.status, 200);

    // Guest -> Member: canInvite restored, writes no longer rejected as GUEST_READ_ONLY.
    const promoted = await svc.fetch(
      `/v1/workspaces/${String(workspace.id)}/members/${member.accountId}/role`,
      {
        method: "PUT",
        headers: headers(owner.sessionToken),
        body: JSON.stringify({ role: "member" }),
      },
    );
    assert.equal(promoted.status, 200);
    assert.equal((await json(promoted)).role, "member");
    const asMemberWorkspace = await json(await getWorkspace(svc, member, workspace.id));
    assert.equal(asMemberWorkspace.role, "member");
    assert.equal(asMemberWorkspace.canInvite, true);
    const memberWrite = await svc.fetch(`/v1/workspaces/${String(workspace.id)}`, {
      method: "PUT",
      headers: headers(member.sessionToken),
      body: JSON.stringify({ name: "Nope", version: 1 }),
    });
    assert.equal(memberWrite.status, 403);
    assert.equal((await json(memberWrite)).code, "OWNER_ONLY");

    // History is Owner-only and returns events newest first.
    await addWorkspaceMember(d1, workspace.id, guest, { role: "guest" });
    assert.equal(
      (
        await svc.fetch(`/v1/workspaces/${String(workspace.id)}/members/events`, {
          headers: headers(member.sessionToken),
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await svc.fetch(`/v1/workspaces/${String(workspace.id)}/members/events`, {
          headers: headers(guest.sessionToken),
        })
      ).status,
      403,
    );
    const history = await array(
      await svc.fetch(`/v1/workspaces/${String(workspace.id)}/members/events`, {
        headers: headers(owner.sessionToken),
      }),
    );
    const roleEvents = history.filter((event) => event.kind === "role_changed");
    assert.equal(roleEvents.length, 2);
    assert.deepEqual(
      roleEvents.map((event) => [event.actorName, event.subjectName, event.role]),
      [
        ["Leen", "Mei", "member"],
        ["Leen", "Mei", "guest"],
      ],
    );
  });
});

describe("Workspace membership transactional side effects", () => {
  test("removal, leave, and demotion execute review, invitation, Bot, attempt, and Task effects atomically", async () => {
    const mf = new Miniflare({
      modules: true,
      script: "export default { fetch() { return new Response(null); } };",
      d1Databases: { DB: randomUUID() },
    });
    try {
      const d1 = await mf.getD1Database("DB");
      await applyMigrations(d1);
      // Test-only D1 tables stand in for Workspace Tasks, Review Requests, Workspace Bots, Attempts, and Invitations
      // to prove WorkspaceMembershipEffects executes atomically in the same db.batch as membership writes.
      await d1.batch([
        d1.prepare(
          "CREATE TABLE test_workspace_tasks (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, owner_account_id TEXT, status TEXT NOT NULL)",
        ),
        d1.prepare(
          "CREATE TABLE test_review_requests (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, reviewer_account_id TEXT NOT NULL, status TEXT NOT NULL)",
        ),
        d1.prepare(
          "CREATE TABLE test_workspace_bots (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, owner_account_id TEXT NOT NULL)",
        ),
        d1.prepare(
          "CREATE TABLE test_bot_attempts (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, bot_owner_account_id TEXT NOT NULL, status TEXT NOT NULL)",
        ),
        d1.prepare(
          "CREATE TABLE test_workspace_invitations (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, invited_by TEXT NOT NULL, status TEXT NOT NULL)",
        ),
      ]);

      const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
      const ken = await createTestAccount(d1, { name: "Ken", email: "ken@example.com" });
      const mei = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
      const db = drizzle(d1);

      const testTasks = sqliteTable("test_workspace_tasks", {
        id: text("id").primaryKey(),
        workspaceId: text("workspace_id").notNull(),
        ownerAccountId: text("owner_account_id"),
        status: text("status").notNull(),
      });
      const testReviews = sqliteTable("test_review_requests", {
        id: text("id").primaryKey(),
        workspaceId: text("workspace_id").notNull(),
        reviewerAccountId: text("reviewer_account_id").notNull(),
        status: text("status").notNull(),
      });
      const testBots = sqliteTable("test_workspace_bots", {
        id: text("id").primaryKey(),
        workspaceId: text("workspace_id").notNull(),
        ownerAccountId: text("owner_account_id").notNull(),
      });
      const testAttempts = sqliteTable("test_bot_attempts", {
        id: text("id").primaryKey(),
        workspaceId: text("workspace_id").notNull(),
        botOwnerAccountId: text("bot_owner_account_id").notNull(),
        status: text("status").notNull(),
      });
      const testInvitations = sqliteTable("test_workspace_invitations", {
        id: text("id").primaryKey(),
        workspaceId: text("workspace_id").notNull(),
        invitedBy: text("invited_by").notNull(),
        status: text("status").notNull(),
      });

      const effects: WorkspaceMembershipEffects = {
        async impact(_db, workspaceId, accountId) {
          const [tasks, bots, attempts, reviews, invites] = await Promise.all([
            d1
              .prepare(
                "SELECT count(*) AS n FROM test_workspace_tasks WHERE workspace_id = ? AND owner_account_id = ? AND status = 'open'",
              )
              .bind(workspaceId, accountId)
              .first<{ n: number }>(),
            d1
              .prepare(
                "SELECT count(*) AS n FROM test_workspace_bots WHERE workspace_id = ? AND owner_account_id = ?",
              )
              .bind(workspaceId, accountId)
              .first<{ n: number }>(),
            d1
              .prepare(
                "SELECT count(*) AS n FROM test_bot_attempts WHERE workspace_id = ? AND bot_owner_account_id = ? AND status = 'running'",
              )
              .bind(workspaceId, accountId)
              .first<{ n: number }>(),
            d1
              .prepare(
                "SELECT count(*) AS n FROM test_review_requests WHERE workspace_id = ? AND reviewer_account_id = ? AND status = 'pending'",
              )
              .bind(workspaceId, accountId)
              .first<{ n: number }>(),
            d1
              .prepare(
                "SELECT count(*) AS n FROM test_workspace_invitations WHERE workspace_id = ? AND invited_by = ? AND status = 'pending'",
              )
              .bind(workspaceId, accountId)
              .first<{ n: number }>(),
          ]);
          return {
            openTasks: tasks?.n ?? 0,
            bots: bots?.n ?? 0,
            inProgressAttempts: attempts?.n ?? 0,
            reviewRequests: reviews?.n ?? 0,
            pendingInvitations: invites?.n ?? 0,
          };
        },
        onMemberDeparting(targetDb, { workspaceId, accountId, reassignTasksTo, guard }) {
          return [
            targetDb
              .update(testReviews)
              .set({ status: "canceled" })
              .where(
                and(
                  eq(testReviews.workspaceId, workspaceId),
                  eq(testReviews.reviewerAccountId, accountId),
                  eq(testReviews.status, "pending"),
                  guard,
                ),
              ),
            targetDb
              .update(testInvitations)
              .set({ status: "revoked" })
              .where(
                and(
                  eq(testInvitations.workspaceId, workspaceId),
                  eq(testInvitations.invitedBy, accountId),
                  eq(testInvitations.status, "pending"),
                  guard,
                ),
              ),
            targetDb
              .update(testAttempts)
              .set({ status: "stopped" })
              .where(
                and(
                  eq(testAttempts.workspaceId, workspaceId),
                  eq(testAttempts.botOwnerAccountId, accountId),
                  eq(testAttempts.status, "running"),
                  guard,
                ),
              ),
            targetDb
              .delete(testBots)
              .where(
                and(
                  eq(testBots.workspaceId, workspaceId),
                  eq(testBots.ownerAccountId, accountId),
                  guard,
                ),
              ),
            targetDb
              .update(testTasks)
              .set({ ownerAccountId: reassignTasksTo })
              .where(
                and(
                  eq(testTasks.workspaceId, workspaceId),
                  eq(testTasks.ownerAccountId, accountId),
                  eq(testTasks.status, "open"),
                  guard,
                ),
              ),
          ];
        },
        onMemberDemotedToGuest(targetDb, { workspaceId, accountId, guard }) {
          return [
            targetDb
              .update(testAttempts)
              .set({ status: "stopped" })
              .where(
                and(
                  eq(testAttempts.workspaceId, workspaceId),
                  eq(testAttempts.botOwnerAccountId, accountId),
                  eq(testAttempts.status, "running"),
                  guard,
                ),
              ),
            targetDb
              .delete(testBots)
              .where(
                and(
                  eq(testBots.workspaceId, workspaceId),
                  eq(testBots.ownerAccountId, accountId),
                  guard,
                ),
              ),
          ];
        },
      };

      const call = async (
        actor: TestAccount,
        method: string,
        path: string,
        body?: Record<string, unknown>,
      ) => {
        const response = await handleWorkspacesRequest(
          new Request(`https://service.test${path}`, {
            method,
            headers: { "Content-Type": "application/json" },
            ...(body !== undefined && { body: JSON.stringify(body) }),
          }),
          {
            db,
            accountId: actor.accountId,
            entitlement: alwaysAllowWorkspaceEntitlement,
            memberProfiles: (ids) => readAccountProfiles(db, ids),
            membershipEffects: effects,
            now: () => 5_000,
            accountNotDeleting: (id) => accountAcceptsRegistration(db, id),
          },
        );
        assert.ok(response);
        return response;
      };

      const workspace = await json(
        await call(owner, "POST", "/v1/workspaces", {
          name: "Payments",
          key: "PAY",
          color: "tile-1",
        }),
      );
      await addWorkspaceMember(d1, workspace.id, ken, { invitedBy: owner });
      await addWorkspaceMember(d1, workspace.id, mei, { invitedBy: owner });

      await d1.batch([
        d1
          .prepare(
            "INSERT INTO test_workspace_tasks VALUES ('t1', ?, ?, 'open'), ('t2', ?, ?, 'done'), ('t3', ?, ?, 'open')",
          )
          .bind(
            workspace.id,
            ken.accountId,
            workspace.id,
            ken.accountId,
            workspace.id,
            mei.accountId,
          ),
        d1
          .prepare(
            "INSERT INTO test_review_requests VALUES ('r1', ?, ?, 'pending'), ('r2', ?, ?, 'pending')",
          )
          .bind(workspace.id, ken.accountId, workspace.id, mei.accountId),
        d1
          .prepare("INSERT INTO test_workspace_bots VALUES ('b1', ?, ?), ('b2', ?, ?)")
          .bind(workspace.id, ken.accountId, workspace.id, mei.accountId),
        d1
          .prepare(
            "INSERT INTO test_bot_attempts VALUES ('a1', ?, ?, 'running'), ('a2', ?, ?, 'running')",
          )
          .bind(workspace.id, ken.accountId, workspace.id, mei.accountId),
        d1
          .prepare(
            "INSERT INTO test_workspace_invitations VALUES ('i1', ?, ?, 'pending'), ('i2', ?, ?, 'pending')",
          )
          .bind(workspace.id, ken.accountId, workspace.id, mei.accountId),
      ]);

      // Impact endpoint reports Ken's exact consequences to Owner and to Ken, but refuses Mei.
      assert.deepEqual(
        await json(
          await call(
            owner,
            "GET",
            `/v1/workspaces/${String(workspace.id)}/members/${ken.accountId}/impact`,
          ),
        ),
        { openTasks: 1, bots: 1, inProgressAttempts: 1, reviewRequests: 1, pendingInvitations: 1 },
      );
      assert.deepEqual(
        await json(
          await call(
            ken,
            "GET",
            `/v1/workspaces/${String(workspace.id)}/members/${ken.accountId}/impact`,
          ),
        ),
        { openTasks: 1, bots: 1, inProgressAttempts: 1, reviewRequests: 1, pendingInvitations: 1 },
      );
      assert.equal(
        (
          await call(
            mei,
            "GET",
            `/v1/workspaces/${String(workspace.id)}/members/${ken.accountId}/impact`,
          )
        ).status,
        403,
      );

      // Demoting Mei to Guest removes only Mei's Bot and stops Mei's attempt; Tasks & reviews stay.
      assert.equal(
        (
          await call(
            owner,
            "PUT",
            `/v1/workspaces/${String(workspace.id)}/members/${mei.accountId}/role`,
            {
              role: "guest",
            },
          )
        ).status,
        200,
      );
      assert.deepEqual(
        (await d1.prepare("SELECT id FROM test_workspace_bots ORDER BY id").all()).results,
        [{ id: "b1" }],
      );
      assert.deepEqual(
        (await d1.prepare("SELECT id, status FROM test_bot_attempts ORDER BY id").all()).results,
        [
          { id: "a1", status: "running" },
          { id: "a2", status: "stopped" },
        ],
      );
      assert.deepEqual(
        (await d1.prepare("SELECT id, status FROM test_review_requests ORDER BY id").all()).results,
        [
          { id: "r1", status: "pending" },
          { id: "r2", status: "pending" },
        ],
      );

      // Removing Ken with reassignTasksTo=owner cleans up Ken's reviews, invites, Bots, attempts, and reassigns open Tasks only.
      assert.equal(
        (
          await call(
            owner,
            "DELETE",
            `/v1/workspaces/${String(workspace.id)}/members/${ken.accountId}`,
            {
              reassignTasksTo: owner.accountId,
            },
          )
        ).status,
        200,
      );
      assert.deepEqual(
        (
          await d1
            .prepare("SELECT id, owner_account_id, status FROM test_workspace_tasks ORDER BY id")
            .all()
        ).results,
        [
          { id: "t1", owner_account_id: owner.accountId, status: "open" },
          { id: "t2", owner_account_id: ken.accountId, status: "done" },
          { id: "t3", owner_account_id: mei.accountId, status: "open" },
        ],
      );
      assert.deepEqual(
        (await d1.prepare("SELECT id, status FROM test_review_requests ORDER BY id").all()).results,
        [
          { id: "r1", status: "canceled" },
          { id: "r2", status: "pending" },
        ],
      );
      assert.deepEqual(
        (await d1.prepare("SELECT id, status FROM test_workspace_invitations ORDER BY id").all())
          .results,
        [
          { id: "i1", status: "revoked" },
          { id: "i2", status: "pending" },
        ],
      );
      assert.deepEqual((await d1.prepare("SELECT id FROM test_workspace_bots").all()).results, []);
      assert.deepEqual(
        (await d1.prepare("SELECT id, status FROM test_bot_attempts ORDER BY id").all()).results,
        [
          { id: "a1", status: "stopped" },
          { id: "a2", status: "stopped" },
        ],
      );

      // Mei leaving clears owner on Mei's open Task and cancels Mei's review & invitation.
      assert.equal(
        (await call(mei, "POST", `/v1/workspaces/${String(workspace.id)}/leave`)).status,
        200,
      );
      assert.deepEqual(
        await d1
          .prepare("SELECT id, owner_account_id FROM test_workspace_tasks WHERE id = 't3'")
          .first(),
        { id: "t3", owner_account_id: null },
      );
      assert.deepEqual(
        await d1.prepare("SELECT id, status FROM test_review_requests WHERE id = 'r2'").first(),
        { id: "r2", status: "canceled" },
      );
      assert.deepEqual(
        await d1
          .prepare("SELECT id, status FROM test_workspace_invitations WHERE id = 'i2'")
          .first(),
        { id: "i2", status: "revoked" },
      );
    } finally {
      await mf.dispose();
    }
  });
});

describe("Workspace membership migration", () => {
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
          "SELECT account_id, role, via, invited_by, joined_at FROM workspace_memberships ORDER BY joined_at",
        )
        .all();
      assert.deepEqual(members.results, [
        { account_id: "leen", role: "owner", via: "created", invited_by: null, joined_at: 10 },
        { account_id: "mei", role: "member", via: "invitation", invited_by: null, joined_at: 20 },
      ]);
      const events = await d1
        .prepare(
          "SELECT workspace_id, kind, actor_account_id, subject_account_id, role, via, created_at FROM workspace_member_events",
        )
        .all();
      assert.deepEqual(events.results, [
        {
          workspace_id: "s1",
          kind: "joined",
          actor_account_id: "leen",
          subject_account_id: "leen",
          role: "owner",
          via: "created",
          created_at: 10,
        },
      ]);
      const workspace = await d1.prepare("SELECT members_can_invite FROM workspaces").first();
      assert.deepEqual(workspace, { members_can_invite: 1 });
    } finally {
      await mf.dispose();
    }
  });
});
