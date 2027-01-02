import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Miniflare } from "miniflare";
import { describe, test } from "vitest";

import { applyMigrations, migrationFiles } from "./d1.ts";

// The forward D1 migration that renames the shared container from Space to Workspace (ADR-0056) keeps every row.

describe("Workspace rename migration", () => {
  test("keeps Workspaces, members, key aliases, deleted state, and notifications, and leaves no space names", async () => {
    const mf = new Miniflare({
      modules: true,
      script: "export default { fetch() { return new Response(null); } };",
      d1Databases: { DB: randomUUID() },
    });
    try {
      const d1 = await mf.getD1Database("DB");
      const files = migrationFiles();
      const at = files.findIndex((file) => file.includes("0021_workspaces"));
      assert.ok(at > 0);
      await applyMigrations(d1, files.slice(0, at));
      await d1.batch(
        [
          "INSERT INTO spaces (id, owner_account_id, name, key, color, version, created_at, updated_at, deleted_at, members_can_invite) VALUES ('s1', 'leen', 'Payments', 'PAY', 'tile-1', 3, 10, 30, NULL, 1), ('s2', 'leen', 'Archive', 'ARC', 'tile-2', 2, 11, 40, 40, 0)",
          "INSERT INTO space_memberships (space_id, account_id, role, joined_at, invited_by, via) VALUES ('s1', 'leen', 'owner', 10, NULL, 'created'), ('s1', 'mei', 'member', 20, 'leen', 'invitation'), ('s2', 'leen', 'owner', 11, NULL, 'created')",
          "INSERT INTO space_member_events (id, space_id, kind, actor_account_id, subject_account_id, subject_email, role, via, created_at) VALUES ('e1', 's1', 'joined', 'mei', 'mei', NULL, 'member', 'invitation', 20)",
          "INSERT INTO space_invitations (id, space_id, email, role, invited_by, token_hash, status, expires_at, created_at, responded_at, accepted_by) VALUES ('i1', 's1', 'ada@example.com', 'guest', 'leen', 'hash-i1', 'pending', 99, 21, NULL, NULL)",
          "INSERT INTO space_invite_links (space_id, token_hash, enabled, role, expires, expires_at, created_by, created_at, updated_at) VALUES ('s1', 'hash-l1', 1, 'member', '7d', 700, 'leen', 22, 22)",
          "INSERT INTO space_key_aliases (space_id, owner_account_id, key, retired_at) VALUES ('s1', 'leen', 'PAYS', 25)",
          "INSERT INTO space_access_requests (id, space_id, account_id, message, status, decided_by, decided_at, created_at) VALUES ('r1', 's1', 'bo', 'Let me in', 'pending', NULL, NULL, 26)",
          "INSERT INTO space_ownership_transfers (id, space_id, from_account_id, to_account_id, status, created_at, responded_at) VALUES ('t1', 's1', 'leen', 'mei', 'pending', 27, NULL)",
          `INSERT INTO account_notifications (id, account_id, kind, payload, read_at, created_at) VALUES ('n1', 'mei', 'removed_from_space', '{"spaceId":"s1","spaceName":"Payments","spaceColor":"tile-1","actorAccountId":"leen"}', NULL, 28), ('n2', 'leen', 'invitation_accepted', '{"spaceId":"s1","spaceName":"Payments","spaceColor":"tile-1","actorAccountId":"mei","actorName":"Mei"}', 29, 29)`,
        ].map((statement) => d1.prepare(statement)),
      );

      await applyMigrations(d1, files.slice(at));

      const all = async (query: string) => (await d1.prepare(query).all()).results;
      assert.deepEqual(
        await all(
          "SELECT id, owner_account_id, name, key, color, version, deleted_at, members_can_invite FROM workspaces ORDER BY id",
        ),
        [
          {
            id: "s1",
            owner_account_id: "leen",
            name: "Payments",
            key: "PAY",
            color: "tile-1",
            version: 3,
            deleted_at: null,
            members_can_invite: 1,
          },
          {
            id: "s2",
            owner_account_id: "leen",
            name: "Archive",
            key: "ARC",
            color: "tile-2",
            version: 2,
            deleted_at: 40,
            members_can_invite: 0,
          },
        ],
      );
      assert.deepEqual(
        await all(
          "SELECT workspace_id, account_id, role, invited_by, via FROM workspace_memberships ORDER BY workspace_id, joined_at",
        ),
        [
          {
            workspace_id: "s1",
            account_id: "leen",
            role: "owner",
            invited_by: null,
            via: "created",
          },
          {
            workspace_id: "s1",
            account_id: "mei",
            role: "member",
            invited_by: "leen",
            via: "invitation",
          },
          {
            workspace_id: "s2",
            account_id: "leen",
            role: "owner",
            invited_by: null,
            via: "created",
          },
        ],
      );
      assert.deepEqual(
        await all(
          "SELECT workspace_id, owner_account_id, key, retired_at FROM workspace_key_aliases",
        ),
        [{ workspace_id: "s1", owner_account_id: "leen", key: "PAYS", retired_at: 25 }],
      );
      assert.deepEqual(await all("SELECT id, workspace_id, kind FROM workspace_member_events"), [
        { id: "e1", workspace_id: "s1", kind: "joined" },
      ]);
      assert.deepEqual(
        await all("SELECT id, workspace_id, email, status FROM workspace_invitations"),
        [{ id: "i1", workspace_id: "s1", email: "ada@example.com", status: "pending" }],
      );
      assert.deepEqual(
        await all("SELECT workspace_id, token_hash, expires FROM workspace_invite_links"),
        [{ workspace_id: "s1", token_hash: "hash-l1", expires: "7d" }],
      );
      assert.deepEqual(
        await all("SELECT id, workspace_id, account_id, status FROM workspace_access_requests"),
        [{ id: "r1", workspace_id: "s1", account_id: "bo", status: "pending" }],
      );
      assert.deepEqual(
        await all(
          "SELECT id, workspace_id, to_account_id, status FROM workspace_ownership_transfers",
        ),
        [{ id: "t1", workspace_id: "s1", to_account_id: "mei", status: "pending" }],
      );

      const notifications = await all(
        "SELECT id, kind, payload FROM account_notifications ORDER BY id",
      );
      assert.deepEqual(
        notifications.map((row) => ({
          id: row.id,
          kind: row.kind,
          payload: JSON.parse(String(row.payload)),
        })),
        [
          {
            id: "n1",
            kind: "removed_from_workspace",
            payload: {
              workspaceId: "s1",
              workspaceName: "Payments",
              workspaceColor: "tile-1",
              actorAccountId: "leen",
            },
          },
          {
            id: "n2",
            kind: "invitation_accepted",
            payload: {
              workspaceId: "s1",
              workspaceName: "Payments",
              workspaceColor: "tile-1",
              actorAccountId: "mei",
              actorName: "Mei",
            },
          },
        ],
      );

      // Constraints still hold under their new names.
      await assert.rejects(
        d1
          .prepare(
            "INSERT INTO workspace_memberships (workspace_id, account_id, role, joined_at, via) VALUES ('s1', 'bo', 'admin', 30, 'created')",
          )
          .run(),
        /CHECK constraint failed: workspace_memberships_role_check/,
      );

      // Table, index, column, and constraint names all live in sqlite_master's name and CREATE text.
      const schema = await all(
        "SELECT name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations'",
      );
      assert.ok(schema.some(({ name }) => name === "workspaces"));
      const leftovers = schema.filter(({ name, sql }) =>
        /(?<![a-z])space/i.test(`${String(name)} ${String(sql)}`.replaceAll(/workspace/gi, "")),
      );
      assert.deepEqual(leftovers, []);
    } finally {
      await mf.dispose();
    }
  });
});

test("keeps keyed phones and removes keyless registrations on upgrade", async () => {
  const mf = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response(null); } };",
    d1Databases: { DB: randomUUID() },
  });
  try {
    const d1 = await mf.getD1Database("DB");
    const files = migrationFiles();
    const at = files.findIndex((file) => file.includes("0043_sealed_account_push"));
    assert.ok(at > 0);
    await applyMigrations(d1, files.slice(0, at));
    const key = Buffer.alloc(32).toString("base64");
    await d1
      .prepare(`INSERT INTO account_push_tokens
      (account_id, device, token, platform, registered_at, encryption_key, gateway_credential)
      VALUES ('mei', 'old', 'old', 'ios', 1, NULL, NULL),
             ('mei', 'keyed', 'new', 'android', 2, ?, 'gateway')`)
      .bind(key)
      .run();
    await applyMigrations(d1, files.slice(at));
    const phones = await d1
      .prepare("SELECT device, encryption_key, gateway_credential FROM account_push_tokens")
      .all();
    assert.deepEqual(phones.results, [
      { device: "keyed", encryption_key: key, gateway_credential: "gateway" },
    ]);
  } finally {
    await mf.dispose();
  }
});

test("Addresses survive the migration, including aliases and duplicate keys across Owners", async () => {
  const mf = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response(null); } };",
    d1Databases: { DB: randomUUID() },
  });
  try {
    const d1 = await mf.getD1Database("DB");
    const files = migrationFiles();
    const at = files.findIndex((file) => file.startsWith("0052_"));
    assert.ok(at > 0);
    const before = at;
    await applyMigrations(d1, files.slice(0, before));
    await d1.batch([
      d1.prepare(`INSERT INTO workspaces (id, owner_account_id, name, key, color, version, created_at, updated_at, address)
        VALUES ('a','one','Payments','PAY','tile-1',1,1,1,'payments'),
        ('b','two','Another','PAY','tile-1',1,2,2,NULL),
        ('c','three','Third','PAY','tile-1',1,3,3,NULL),
        ('d','four','Docs','DOCS','tile-1',1,4,4,NULL),
        ('e','five','Short','ZF','tile-1',1,5,5,NULL)`),
      d1.prepare("INSERT INTO workspace_recovery_notices VALUES ('a', 'op', 1, 1, 2, 3)"),
      d1.prepare(
        "INSERT INTO workspace_explainer_departures (workspace_id, account_id, author_name, due_at) VALUES ('a', 'alice', 'Alice', 1)",
      ),
      d1.prepare(
        "INSERT INTO workspace_lark_apps (workspace_id, connection_id, auto_join) VALUES ('a','lark-app',1)",
      ),
      d1.prepare("INSERT INTO workspace_addresses VALUES ('pay', 'a'), ('pay-3', 'a')"),
    ]);
    await applyMigrations(d1, files.slice(before));
    const rows = await d1.prepare("SELECT id, address FROM workspaces ORDER BY id").all();
    assert.deepEqual(rows.results, [
      { id: "a", address: "payments" },
      { id: "b", address: "pay-2" },
      { id: "c", address: "pay-4" },
      { id: "d", address: "docs-2" },
      { id: "e", address: "zf" },
    ]);
    assert.equal(await d1.prepare("SELECT count(*) FROM workspace_addresses").first("count(*)"), 7);
    await assert.rejects(
      d1.prepare("UPDATE workspaces SET address=NULL WHERE id='a'").run(),
      /NOT NULL/,
    );
    assert.equal(
      await d1.prepare("SELECT count(*) FROM workspace_recovery_notices").first("count(*)"),
      1,
    );
    assert.equal(
      await d1.prepare("SELECT count(*) FROM workspace_explainer_departures").first("count(*)"),
      1,
    );
    assert.equal(
      await d1
        .prepare("SELECT auto_join FROM workspace_lark_apps WHERE workspace_id='a'")
        .first("auto_join"),
      1,
    );
    assert.equal(await d1.prepare("SELECT count(*) FROM workspace_routes").first("count(*)"), 5);
  } finally {
    await mf.dispose();
  }
});
