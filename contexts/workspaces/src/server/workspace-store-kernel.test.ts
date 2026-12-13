import {
  listSchemaObjects,
  openNodeSqliteStore,
  type NamespaceMigrationSet,
} from "@sigo/sqlite-store";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { WORKSPACE_RESTORE_WINDOW_MS } from "../contract.ts";
import {
  WORKSPACE_CHANGE_LOG_RETENTION_MS,
  WORKSPACE_MUTATION_RETENTION_MS,
} from "../sync-contract.ts";
import {
  WorkspaceStoreError,
  WorkspaceStoreKernel,
  type WorkspaceContentModule,
} from "./workspace-store-kernel.ts";
import { buildInitialSyncEvents } from "./workspace-sync-router.ts";

const NOTE_MIGRATIONS: NamespaceMigrationSet = {
  namespace: "notes",
  prefix: "note_",
  migrations: [
    {
      version: 1,
      name: "create_note_items",
      sql: `
        CREATE TABLE note_items (
          id TEXT PRIMARY KEY,
          number INTEGER NOT NULL UNIQUE,
          title TEXT NOT NULL,
          deleted_at INTEGER
        );
      `,
    },
  ],
};

function createTestNotesModule(hookLog: string[]): WorkspaceContentModule {
  return {
    name: "notes",
    migrations: NOTE_MIGRATIONS,
    mutations: {
      "notes.create": (ctx, rawPayload) => {
        const payload = z.object({ id: z.string(), title: z.string() }).parse(rawPayload);
        const number = ctx.nextCounter("note_number");
        ctx.tx.run(
          "INSERT INTO note_items (id, number, title, deleted_at) VALUES (?, ?, ?, NULL)",
          payload.id,
          number,
          payload.title,
        );
        const row = {
          id: payload.id,
          number,
          identifier: `${ctx.workspaceKey}-${String(number)}`,
          title: payload.title,
        };
        ctx.emitChange({
          collection: "notes",
          op: "upsert",
          entityId: payload.id,
          payload: row,
        });
        return { note: row };
      },
      "notes.delete": (ctx, rawPayload) => {
        const payload = z
          .object({ id: z.string(), failAfterEmit: z.boolean().optional() })
          .parse(rawPayload);
        ctx.tx.run("UPDATE note_items SET deleted_at = ? WHERE id = ?", ctx.now, payload.id);
        ctx.emitChange({
          collection: "notes",
          op: "delete",
          entityId: payload.id,
          payload: null,
        });
        ctx.emitLifecycleEvent({
          kind: "entity_deleted",
          workspaceId: ctx.workspaceId,
          entityType: "note",
          entityId: payload.id,
          actorAccountId: ctx.actorAccountId,
          now: ctx.now,
        });
        if (payload.failAfterEmit) {
          throw new WorkspaceStoreError("CONFLICT", "simulated_rollback");
        }
        return { deleted: true };
      },
      "notes.restore": (ctx, rawPayload) => {
        const payload = z.object({ id: z.string() }).parse(rawPayload);
        ctx.tx.run("UPDATE note_items SET deleted_at = NULL WHERE id = ?", payload.id);
        ctx.emitLifecycleEvent({
          kind: "entity_restored",
          workspaceId: ctx.workspaceId,
          entityType: "note",
          entityId: payload.id,
          actorAccountId: ctx.actorAccountId,
          now: ctx.now,
        });
        return { restored: true };
      },
      "notes.purge": (ctx, rawPayload) => {
        const payload = z.object({ id: z.string() }).parse(rawPayload);
        ctx.tx.run("DELETE FROM note_items WHERE id = ?", payload.id);
        ctx.emitLifecycleEvent({
          kind: "entity_purged",
          workspaceId: ctx.workspaceId,
          entityType: "note",
          entityId: payload.id,
          actorAccountId: ctx.actorAccountId,
          now: ctx.now,
        });
        return { purged: true };
      },
    },
    readSnapshot: (tx, workspaceKey) => {
      const rows = tx.all(
        "SELECT id, number, title FROM note_items WHERE deleted_at IS NULL ORDER BY number ASC",
      );
      return [
        {
          collection: "notes",
          items: rows.map((row) => ({
            id: row["id"],
            number: row["number"],
            identifier: `${workspaceKey}-${String(row["number"])}`,
            title: row["title"],
          })),
        },
      ];
    },
    hooks: {
      onMemberJoined: (ctx, event) => {
        const row = ctx.store.get(
          "SELECT role FROM ws_roster WHERE account_id = ?",
          event.accountId,
        );
        hookLog.push(
          `member_joined:${event.accountId}:${event.role}:committed=${String(row?.["role"] ?? "none")}`,
        );
      },
      onMemberRemoved: (ctx, event) => {
        const row = ctx.store.get(
          "SELECT role FROM ws_roster WHERE account_id = ?",
          event.accountId,
        );
        hookLog.push(
          `member_removed:${event.accountId}:${event.previousRole}:committed=${String(row === undefined)}`,
        );
      },
      onMemberRoleChanged: (ctx, event) => {
        const row = ctx.store.get(
          "SELECT role FROM ws_roster WHERE account_id = ?",
          event.accountId,
        );
        hookLog.push(
          `member_role_changed:${event.accountId}:${event.previousRole}->${event.nextRole}:committed=${String(row?.["role"] ?? "none")}`,
        );
      },
      onEntityDeleted: (ctx, event) => {
        const row = ctx.store.get("SELECT deleted_at FROM note_items WHERE id = ?", event.entityId);
        hookLog.push(
          `entity_deleted:${event.entityType}:${event.entityId}:committed=${String(row?.["deleted_at"] !== null)}`,
        );
      },
      onEntityRestored: (ctx, event) => {
        const row = ctx.store.get("SELECT deleted_at FROM note_items WHERE id = ?", event.entityId);
        hookLog.push(
          `entity_restored:${event.entityType}:${event.entityId}:committed=${String(row?.["deleted_at"] === null)}`,
        );
      },
      onEntityPurged: (ctx, event) => {
        const row = ctx.store.get("SELECT id FROM note_items WHERE id = ?", event.entityId);
        hookLog.push(
          `entity_purged:${event.entityType}:${event.entityId}:committed=${String(row === undefined)}`,
        );
      },
      onWorkspaceDeleted: (ctx, event) => {
        const row = ctx.store.get("SELECT value FROM ws_meta WHERE key = 'deleted_at'");
        hookLog.push(
          `workspace_deleted:${String(event.deletedAt)}:committed=${String(row?.["value"] ?? "none")}`,
        );
      },
      onWorkspaceRestored: (ctx) => {
        const row = ctx.store.get("SELECT value FROM ws_meta WHERE key = 'deleted_at'");
        hookLog.push(`workspace_restored:committed=${String(row === undefined)}`);
      },
      onWorkspacePurged: (ctx) => {
        const rooms = ctx.rooms.list();
        hookLog.push(`workspace_purged:rooms=${String(rooms.length)}`);
      },
    },
  };
}

describe("WorkspaceStoreKernel", () => {
  it("runs migrations on first access and fails closed without partial schema when a migration fails", async () => {
    const store = openNodeSqliteStore(":memory:");
    try {
      const brokenModule: WorkspaceContentModule = {
        name: "broken",
        migrations: {
          namespace: "broken",
          prefix: "brk_",
          migrations: [
            {
              version: 1,
              name: "partial_then_fail",
              sql: `
                CREATE TABLE brk_partial (id TEXT PRIMARY KEY);
                CREATE TABLE invalid_syntax_here (;;;
              `,
            },
          ],
        },
      };

      const kernel = new WorkspaceStoreKernel({ store, modules: [brokenModule] });

      await expect(
        kernel.applyRosterSnapshot({
          workspaceId: "ws-1",
          workspaceKey: "PAY",
          rosterVersion: 1,
          deletedAt: null,
          members: [{ accountId: "acc-1", role: "owner" }],
        }),
      ).rejects.toMatchObject({ code: "STORE_UNAVAILABLE" });

      // Subsequent requests stay rejected rather than writing into a half-migrated database.
      await expect(
        kernel.executeMutation({
          accountId: "acc-1",
          mutationId: "m-1",
          type: "notes.create",
          payload: { id: "n-1", title: "Should fail" },
        }),
      ).rejects.toMatchObject({ code: "STORE_UNAVAILABLE" });

      // The failed migration rolled back atomically so `brk_partial` does not exist.
      const objects = listSchemaObjects(store).map((obj) => obj.name);
      expect(objects).not.toContain("brk_partial");
    } finally {
      store.close();
    }
  });

  it("allocates monotonic never-reused numbers, enforces mutationId idempotency, and enforces membership/roles", async () => {
    const store = openNodeSqliteStore(":memory:");
    try {
      const hookLog: string[] = [];
      const broadcasted: number[] = [];
      const kernel = new WorkspaceStoreKernel({
        store,
        modules: [createTestNotesModule(hookLog)],
        onBroadcastChanges: (changes) => {
          for (const change of changes) broadcasted.push(change.seq);
        },
      });

      await kernel.applyRosterSnapshot(
        {
          workspaceId: "ws-1",
          workspaceKey: "PAY",
          rosterVersion: 1,
          deletedAt: null,
          members: [
            { accountId: "owner-1", role: "owner" },
            { accountId: "guest-1", role: "guest" },
          ],
        },
        { init: true },
      );

      // Non-member receives NOT_FOUND.
      await expect(
        kernel.executeMutation({
          accountId: "outsider",
          mutationId: "m-outsider",
          type: "notes.create",
          payload: { id: "n-x", title: "Nope" },
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });

      // Guest cannot mutate, but can pull.
      await expect(
        kernel.executeMutation({
          accountId: "guest-1",
          mutationId: "m-guest",
          type: "notes.create",
          payload: { id: "n-g", title: "Nope" },
        }),
      ).rejects.toMatchObject({ code: "GUEST_READ_ONLY" });

      // Owner creates first note and repeats the exact same mutationId -> idempotent replay.
      const first = await kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "m-1",
        type: "notes.create",
        payload: { id: "n-1", title: "First" },
      });
      expect(first.deduplicated).toBe(false);
      expect(first.seq).toBe(1);
      expect(first.result).toEqual({
        note: { id: "n-1", number: 1, identifier: "PAY-1", title: "First" },
      });

      const replay = await kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "m-1",
        type: "notes.create",
        payload: { id: "n-1", title: "First" },
      });
      expect(replay.deduplicated).toBe(true);
      expect(replay.seq).toBe(1);
      expect(replay.result).toEqual(first.result);
      expect(broadcasted).toEqual([1]);

      // Delete note 1, then create note 2 -> number is 2 (never reuses 1).
      await kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "m-del",
        type: "notes.delete",
        payload: { id: "n-1" },
      });
      const second = await kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "m-2",
        type: "notes.create",
        payload: { id: "n-2", title: "Second" },
      });
      expect(second.result).toEqual({
        note: { id: "n-2", number: 2, identifier: "PAY-2", title: "Second" },
      });

      const guestPull = await kernel.pull({ accountId: "guest-1", sinceSeq: 0 });
      expect(guestPull).toEqual({
        mode: "snapshot",
        seq: 3,
        workspaceKey: "PAY",
        role: "guest",
        collections: [
          {
            collection: "notes",
            items: [{ id: "n-2", number: 2, identifier: "PAY-2", title: "Second" }],
          },
        ],
      });
    } finally {
      store.close();
    }
  });

  it("invokes all 9 lifecycle hooks strictly post-commit and never on rolled-back transactions", async () => {
    const store = openNodeSqliteStore(":memory:");
    try {
      const hookLog: string[] = [];
      const closedMembers: string[] = [];
      let closedAllCount = 0;
      let purgedStorage = false;
      let scheduledAlarm: number | null = null;
      let currentTime = 1_700_000_000_000;

      const kernel = new WorkspaceStoreKernel({
        store,
        modules: [createTestNotesModule(hookLog)],
        now: () => currentTime,
        alarmScheduler: {
          setAlarm: async (atMs) => {
            scheduledAlarm = atMs;
          },
          deleteAlarm: async () => {
            scheduledAlarm = null;
          },
          getAlarm: async () => scheduledAlarm,
        },
        onCloseMemberSockets: (accountId) => {
          closedMembers.push(accountId);
        },
        onCloseAllSockets: () => {
          closedAllCount += 1;
        },
        onPurgeStorage: async () => {
          purgedStorage = true;
        },
      });

      // Init with owner.
      await kernel.applyRosterSnapshot(
        {
          workspaceId: "ws-1",
          workspaceKey: "PAY",
          rosterVersion: 1,
          deletedAt: null,
          members: [{ accountId: "owner-1", role: "owner" }],
        },
        { init: true },
      );

      // 1. Member joined.
      await kernel.applyRosterSnapshot({
        workspaceId: "ws-1",
        workspaceKey: "PAY",
        rosterVersion: 2,
        deletedAt: null,
        members: [
          { accountId: "owner-1", role: "owner" },
          { accountId: "member-1", role: "member" },
        ],
      });
      expect(hookLog).toContain("member_joined:member-1:member:committed=member");

      // 2. Member role changed.
      await kernel.applyRosterSnapshot({
        workspaceId: "ws-1",
        workspaceKey: "PAY",
        rosterVersion: 3,
        deletedAt: null,
        members: [
          { accountId: "owner-1", role: "owner" },
          { accountId: "member-1", role: "guest" },
        ],
      });
      expect(hookLog).toContain("member_role_changed:member-1:member->guest:committed=guest");

      // 3. Member removed.
      await kernel.applyRosterSnapshot({
        workspaceId: "ws-1",
        workspaceKey: "PAY",
        rosterVersion: 4,
        deletedAt: null,
        members: [{ accountId: "owner-1", role: "owner" }],
      });
      expect(hookLog).toContain("member_removed:member-1:guest:committed=true");
      expect(closedMembers).toEqual(["member-1"]);

      // Create note and test rolled-back delete does NOT invoke onEntityDeleted.
      await kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "m-create",
        type: "notes.create",
        payload: { id: "n-1", title: "Rollback test" },
      });
      await expect(
        kernel.executeMutation({
          accountId: "owner-1",
          mutationId: "m-del-fail",
          type: "notes.delete",
          payload: { id: "n-1", failAfterEmit: true },
        }),
      ).rejects.toMatchObject({ code: "CONFLICT" });
      expect(hookLog.some((entry) => entry.startsWith("entity_deleted:"))).toBe(false);

      // 4. Entity deleted (committed).
      await kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "m-del-ok",
        type: "notes.delete",
        payload: { id: "n-1" },
      });
      expect(hookLog).toContain("entity_deleted:note:n-1:committed=true");

      // 5. Entity restored.
      await kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "m-restore",
        type: "notes.restore",
        payload: { id: "n-1" },
      });
      expect(hookLog).toContain("entity_restored:note:n-1:committed=true");

      // 6. Entity purged.
      await kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "m-purge",
        type: "notes.purge",
        payload: { id: "n-1" },
      });
      expect(hookLog).toContain("entity_purged:note:n-1:committed=true");

      // Register a room so onWorkspacePurged can observe it before deleteAll.
      kernel.registerRoom({
        roomId: "ws-1/task-description:n-1",
        entityType: "task",
        entityId: "n-1",
      });

      // 7. Workspace deleted (closes sockets and schedules +7d alarm).
      const deletedAt = currentTime;
      await kernel.applyRosterSnapshot({
        workspaceId: "ws-1",
        workspaceKey: "PAY",
        rosterVersion: 5,
        deletedAt,
        members: [{ accountId: "owner-1", role: "owner" }],
      });
      expect(hookLog).toContain(
        `workspace_deleted:${String(deletedAt)}:committed=${String(deletedAt)}`,
      );
      expect(closedAllCount).toBe(1);
      expect(scheduledAlarm).toBe(deletedAt + WORKSPACE_RESTORE_WINDOW_MS);

      // Mutations while deleted are rejected with NOT_FOUND.
      await expect(
        kernel.executeMutation({
          accountId: "owner-1",
          mutationId: "m-while-deleted",
          type: "notes.create",
          payload: { id: "n-2", title: "Blocked" },
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });

      // 8. Workspace restored (cancels workspace purge alarm while retention cleanup remains scheduled).
      await kernel.applyRosterSnapshot({
        workspaceId: "ws-1",
        workspaceKey: "PAY",
        rosterVersion: 6,
        deletedAt: null,
        members: [{ accountId: "owner-1", role: "owner" }],
      });
      expect(hookLog).toContain("workspace_restored:committed=true");
      expect(
        store.get("SELECT owner FROM ws_alarms WHERE owner = 'kernel:workspace_purge'"),
      ).toBeUndefined();
      expect(scheduledAlarm).toBe(deletedAt + WORKSPACE_MUTATION_RETENTION_MS);

      // 9. Workspace deleted again and alarm expires -> onWorkspacePurged + onPurgeStorage.
      const deletedAt2 = currentTime + 1_000;
      await kernel.applyRosterSnapshot({
        workspaceId: "ws-1",
        workspaceKey: "PAY",
        rosterVersion: 7,
        deletedAt: deletedAt2,
        members: [{ accountId: "owner-1", role: "owner" }],
      });
      currentTime = deletedAt2 + WORKSPACE_RESTORE_WINDOW_MS;
      await kernel.onAlarm();
      expect(hookLog).toContain("workspace_purged:rooms=1");
      expect(purgedStorage).toBe(true);
    } finally {
      store.close();
    }
  });

  it("cleans up expired mutation idempotency records (7d) and change log rows (30d) via periodic alarms and falls back to open-before-closed snapshots", async () => {
    const store = openNodeSqliteStore(":memory:");
    try {
      let currentTime = 1_700_000_000_000;
      let scheduledAlarm: number | null = null;

      const phasedModule: WorkspaceContentModule = {
        name: "phased",
        migrations: {
          namespace: "phased",
          prefix: "ph_",
          migrations: [
            {
              version: 1,
              name: "create_ph_items",
              sql: `
                CREATE TABLE ph_items (
                  id TEXT PRIMARY KEY,
                  number INTEGER NOT NULL UNIQUE,
                  title TEXT NOT NULL,
                  closed INTEGER NOT NULL DEFAULT 0
                );
              `,
            },
          ],
        },
        mutations: {
          "phased.create": (ctx, rawPayload) => {
            const payload = z
              .object({ id: z.string(), title: z.string(), closed: z.boolean().default(false) })
              .parse(rawPayload);
            const number = ctx.nextCounter("ph_number");
            ctx.tx.run(
              "INSERT INTO ph_items (id, number, title, closed) VALUES (?, ?, ?, ?)",
              payload.id,
              number,
              payload.title,
              payload.closed ? 1 : 0,
            );
            const item = {
              id: payload.id,
              number,
              title: payload.title,
              closed: payload.closed,
            };
            ctx.emitChange({
              collection: "phased",
              op: "upsert",
              entityId: item.id,
              payload: item,
            });
            return { item };
          },
        },
        // Intentionally return closed before open to verify the kernel & router sort open strictly first.
        readSnapshot: (tx) => {
          const rows = tx.all("SELECT id, number, title, closed FROM ph_items ORDER BY number ASC");
          const closedItems = rows
            .filter((row) => row["closed"] === 1)
            .map((row) => ({
              id: row["id"],
              number: row["number"],
              title: row["title"],
              closed: true,
            }));
          const openItems = rows
            .filter((row) => row["closed"] === 0)
            .map((row) => ({
              id: row["id"],
              number: row["number"],
              title: row["title"],
              closed: false,
            }));
          return [
            { collection: "phased", phase: "closed", items: closedItems },
            { collection: "phased", phase: "open", items: openItems },
          ];
        },
      };

      const kernel = new WorkspaceStoreKernel({
        store,
        modules: [phasedModule],
        now: () => currentTime,
        alarmScheduler: {
          setAlarm: async (atMs) => {
            scheduledAlarm = atMs;
          },
          deleteAlarm: async () => {
            scheduledAlarm = null;
          },
          getAlarm: async () => scheduledAlarm,
        },
      });

      await kernel.applyRosterSnapshot(
        {
          workspaceId: "ws-ret",
          workspaceKey: "RET",
          rosterVersion: 1,
          deletedAt: null,
          members: [{ accountId: "owner-1", role: "owner" }],
        },
        { init: true },
      );

      // No mutations yet -> no retention alarm scheduled.
      expect(scheduledAlarm).toBeNull();

      // Create closed item #1 and open item #2 at t0.
      const t0 = currentTime;
      const first = await kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "mut-closed-1",
        type: "phased.create",
        payload: { id: "c-1", title: "Closed 1", closed: true },
      });
      // Deduplicated replay also returns the original emitted changes so retries can confirm locally.
      const replay = await kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "mut-closed-1",
        type: "phased.create",
        payload: { id: "c-1", title: "Closed 1", closed: true },
      });
      expect(replay.deduplicated).toBe(true);
      expect(replay.changes).toEqual(first.changes);

      await kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "mut-open-1",
        type: "phased.create",
        payload: { id: "o-1", title: "Open 1", closed: false },
      });
      await kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "mut-open-2",
        type: "phased.create",
        payload: { id: "o-2", title: "Open 2", closed: false },
      });

      // Retention alarm is scheduled for the 7-day mutation expiry first.
      expect(scheduledAlarm).toBe(t0 + WORKSPACE_MUTATION_RETENTION_MS);

      // Advance to +7d and fire alarm: mutation idempotency records are pruned, change log stays retained,
      // and next alarm is rescheduled for +30d change log expiry.
      currentTime = t0 + WORKSPACE_MUTATION_RETENTION_MS;
      await kernel.onAlarm();
      expect(store.all("SELECT mutation_id FROM ws_mutations")).toEqual([]);
      expect(store.all("SELECT seq FROM ws_changes")).toHaveLength(3);
      expect(scheduledAlarm).toBe(t0 + WORKSPACE_CHANGE_LOG_RETENTION_MS);

      // Still within 30d window -> client at seq 1 gets delta (seqs 2 & 3).
      const deltaPull = await kernel.pull({ accountId: "owner-1", sinceSeq: 1 });
      expect(deltaPull).toMatchObject({
        mode: "delta",
        changes: [expect.objectContaining({ seq: 2 }), expect.objectContaining({ seq: 3 })],
      });

      // Advance past 30d window: even BEFORE alarm fires, pull() falls back to full snapshot.
      currentTime = t0 + WORKSPACE_CHANGE_LOG_RETENTION_MS + 1;
      const preAlarmSnapshot = await kernel.pull({ accountId: "owner-1", sinceSeq: 1 });
      expect(preAlarmSnapshot.mode).toBe("snapshot");

      // Fire alarm at >30d: expired change log rows are deleted and alarm is cleared (idle store).
      await kernel.onAlarm();
      expect(store.all("SELECT seq FROM ws_changes")).toEqual([]);
      expect(scheduledAlarm).toBeNull();

      // Pull with stale cursor seq=1 now returns snapshot with open items strictly before closed items.
      const snapshotPull = await kernel.pull({ accountId: "owner-1", sinceSeq: 1 });
      expect(snapshotPull.mode).toBe("snapshot");
      const events = buildInitialSyncEvents(snapshotPull, 1);
      const chunks = events.filter((ev) => ev.type === "snapshot_chunk");
      expect(
        chunks.map((c) => ({ phase: c.phase, ids: c.items.map((i) => (i as { id: string }).id) })),
      ).toEqual([
        { phase: "open", ids: ["o-1"] },
        { phase: "open", ids: ["o-2"] },
        { phase: "closed", ids: ["c-1"] },
      ]);
    } finally {
      store.close();
    }
  });

  it("delegates entity body state reads and markdown snapshot broadcasts through optional bodyAdapters", async () => {
    const store = openNodeSqliteStore(":memory:");
    const broadcasts: Array<{ collection: string; entityId: string; payload: unknown }> = [];
    try {
      const moduleWithBodies: WorkspaceContentModule = {
        name: "docs",
        migrations: {
          namespace: "docs",
          prefix: "doc_",
          migrations: [
            {
              version: 1,
              name: "create_docs",
              sql: "CREATE TABLE doc_items (id TEXT PRIMARY KEY, body TEXT NOT NULL, seed TEXT, deleted_at INTEGER);",
            },
          ],
        },
        mutations: {
          "docs.create": (ctx, raw) => {
            const payload = z
              .object({ id: z.string(), seed: z.string().nullable().optional() })
              .parse(raw);
            ctx.tx.run(
              "INSERT INTO doc_items (id, body, seed, deleted_at) VALUES (?, ?, ?, NULL)",
              payload.id,
              payload.seed ?? "",
              payload.seed ?? null,
            );
            return { id: payload.id };
          },
        },
        bodyAdapters: [
          {
            entityType: "doc",
            getBodyState(tx, entityId) {
              const row = tx.get("SELECT seed, deleted_at FROM doc_items WHERE id = ?", entityId);
              if (!row) return { exists: false, deleted: false, seedMarkdown: null };
              return {
                exists: true,
                deleted: row["deleted_at"] !== null,
                seedMarkdown: typeof row["seed"] === "string" ? row["seed"] : null,
              };
            },
            applyBodyMarkdownSnapshot(ctx, input) {
              ctx.tx.run(
                "UPDATE doc_items SET body = ? WHERE id = ?",
                input.markdown,
                input.entityId,
              );
              ctx.emitChange({
                collection: "docs",
                op: "upsert",
                entityId: input.entityId,
                payload: { id: input.entityId, body: input.markdown },
              });
            },
          },
        ],
      };

      const kernel = new WorkspaceStoreKernel({
        store,
        modules: [moduleWithBodies],
        onBroadcastChanges: (changes) => {
          for (const change of changes) {
            broadcasts.push({
              collection: change.collection,
              entityId: change.entityId,
              payload: change.payload,
            });
          }
        },
      });

      await kernel.applyRosterSnapshot(
        {
          workspaceId: "ws-body",
          workspaceKey: "BDY",
          rosterVersion: 1,
          deletedAt: null,
          members: [{ accountId: "owner-1", role: "owner" }],
        },
        { init: true },
      );

      expect(kernel.getEntityBodyState("doc", "missing", "description")).toEqual({
        exists: false,
        deleted: false,
        seedMarkdown: null,
      });

      await kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "m-doc-1",
        type: "docs.create",
        payload: { id: "d-1", seed: "# Seeded" },
      });

      expect(kernel.getEntityBodyState("doc", "d-1", "description")).toEqual({
        exists: true,
        deleted: false,
        seedMarkdown: "# Seeded",
      });

      const applied = await kernel.applyEntityBodySnapshot({
        entityType: "doc",
        entityId: "d-1",
        bodyKind: "description",
        markdown: "# Updated snapshot",
      });
      expect(applied).toBe(true);
      expect(broadcasts).toEqual([
        {
          collection: "docs",
          entityId: "d-1",
          payload: { id: "d-1", body: "# Updated snapshot" },
        },
      ]);
    } finally {
      store.close();
    }
  });

  it("tracks open vs closed rooms in ws_rooms so openOnly queries skip idle rooms while full lists include all rooms", () => {
    const store = openNodeSqliteStore(":memory:");
    try {
      const kernel = new WorkspaceStoreKernel({ store });
      kernel.registerRoom({
        roomId: "task-description:t-open",
        entityType: "task",
        entityId: "t-open",
      });
      kernel.registerRoom({
        roomId: "task-description:t-closed",
        entityType: "task",
        entityId: "t-closed",
      });

      // Rooms start closed until marked open.
      expect(kernel.listRooms({ openOnly: true })).toEqual([]);
      expect(kernel.listRooms().map((r) => ({ id: r.roomId, open: r.isOpen }))).toEqual([
        { id: "task-description:t-open", open: false },
        { id: "task-description:t-closed", open: false },
      ]);

      kernel.setRoomOpen("task-description:t-open", true);
      expect(kernel.listRooms({ openOnly: true }).map((r) => r.roomId)).toEqual([
        "task-description:t-open",
      ]);
      expect(
        kernel.listRooms({ entityType: "task", entityId: "t-closed", openOnly: true }),
      ).toEqual([]);
      expect(kernel.listRooms({ entityType: "task", entityId: "t-closed" })).toHaveLength(1);

      kernel.setRoomOpen("task-description:t-open", false);
      expect(kernel.listRooms({ openOnly: true })).toEqual([]);
      expect(kernel.listRooms()).toHaveLength(2);
    } finally {
      store.close();
    }
  });
});

it("retries post-commit entity purge hooks after a failed cleanup and a kernel restart", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    let now = 1000;
    let alarmTime: number | null = null;
    let cleanupAvailable = false;
    const cleaned: string[] = [];
    const modules: WorkspaceContentModule[] = [
      {
        name: "content",
        mutations: {
          "content.purge": (ctx) => {
            ctx.emitLifecycleEvent({
              kind: "entity_purged",
              workspaceId: ctx.workspaceId,
              entityType: "example",
              entityId: "part:with:separators",
              actorAccountId: null,
              now: ctx.now,
            });
            return { purged: true };
          },
        },
        hooks: {
          onEntityPurged: (_ctx, event) => {
            if (!cleanupAvailable) throw new Error("Room temporarily unavailable");
            cleaned.push(event.entityId);
          },
        },
      },
    ];
    const createKernel = () =>
      new WorkspaceStoreKernel({
        store,
        modules,
        now: () => now,
        alarmScheduler: {
          setAlarm: async (time) => {
            alarmTime = time;
          },
          deleteAlarm: async () => {
            alarmTime = null;
          },
          getAlarm: async () => alarmTime,
        },
      });
    const kernel = createKernel();
    await kernel.applyRosterSnapshot({
      workspaceId: "ws-purge",
      workspaceKey: "PUR",
      rosterVersion: 1,
      deletedAt: null,
      members: [{ accountId: "owner", role: "owner", name: "Ada" }],
    });
    await expect(
      kernel.executeMutation({
        accountId: "owner",
        mutationId: "purge",
        type: "content.purge",
        payload: {},
      }),
    ).resolves.toMatchObject({ result: { purged: true } });
    expect(cleaned).toEqual([]);
    if (alarmTime === null) throw new Error("Expected a scheduled purge retry.");
    expect(alarmTime).toBeGreaterThan(now);

    cleanupAvailable = true;
    now = alarmTime;
    const restarted = createKernel();
    await restarted.onAlarm();
    expect(cleaned).toEqual(["part:with:separators"]);
    await restarted.onAlarm();
    expect(cleaned).toEqual(["part:with:separators"]);
  } finally {
    store.close();
  }
});
