import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { accountAcceptsRegistration, readAccountProfiles } from "@sigo/accounts/server";
import {
  alwaysAllowWorkspaceEntitlement,
  handleWorkspacesRequest,
  type WorkspaceMembershipEffects,
} from "@sigo/workspaces/server";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";
import { Miniflare } from "miniflare";
import { describe, test } from "vitest";

import { createTestAccount, type TestAccount } from "./accounts.ts";
import { applyMigrations, migrationFiles } from "./d1.ts";
import { json } from "./workspace-members-helpers.ts";
import { addWorkspaceMember } from "./workspaces.ts";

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
