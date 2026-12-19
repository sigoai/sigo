import {
  listAppliedMigrations,
  listSchemaObjects,
  openNodeSqliteStore,
  runNamespaceMigrations,
} from "@sigo/sqlite-store";
import { WorkspaceStoreKernel, type WorkspaceContentModule } from "@sigo/workspaces/server";
import { describe, expect, it } from "vitest";

import {
  CREATE_TASK_MUTATION,
  DEFAULT_TASK_STATUSES,
  DELETE_TASK_MUTATION,
  GET_DELETED_TASK_INFO_QUERY,
  LIST_TASK_EVENTS_QUERY,
  MARKED_ACCEPTED_WITHOUT_REVIEW_NOTE,
  RESOLVE_TASK_BY_NUMBER_QUERY,
  RESTORE_TASK_MUTATION,
  TASKS_COLLECTION,
  TASK_RESTORE_WINDOW_MS,
  TASK_STATUSES_COLLECTION,
  UPDATE_TASK_MUTATION,
  createTaskResultSchema,
  deletedTaskConflictDataSchema,
  formatTaskIdentifier,
  getDeletedTaskInfoResultSchema,
  listTaskEventsResultSchema,
  resolveTaskByNumberResultSchema,
  restoreTaskResultSchema,
  taskStatusRowSchema,
  updateTaskResultSchema,
} from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";
import { TASKS_DO_MIGRATIONS } from "./server/migrations.ts";

function createHarness(options?: { readonly startTime?: number }) {
  const store = openNodeSqliteStore(":memory:");
  let now = options?.startTime ?? 1_700_000_000_000;
  let scheduledAlarm: number | null = null;
  const lifecycleEvents: string[] = [];
  const broadcasts: Array<{
    readonly collection: string;
    readonly op: string;
    readonly entityId: string;
  }> = [];

  const observer: WorkspaceContentModule = {
    name: "observer",
    hooks: {
      onEntityDeleted: (_ctx, event) => {
        lifecycleEvents.push(
          `deleted:${event.entityType}:${event.entityId}:${event.actorAccountId ?? "sys"}`,
        );
      },
      onEntityRestored: (_ctx, event) => {
        lifecycleEvents.push(
          `restored:${event.entityType}:${event.entityId}:${event.actorAccountId ?? "sys"}`,
        );
      },
      onEntityPurged: (_ctx, event) => {
        lifecycleEvents.push(`purged:${event.entityType}:${event.entityId}`);
      },
    },
  };

  const kernel = new WorkspaceStoreKernel({
    store,
    modules: [createTasksWorkspaceModule(), observer],
    now: () => now,
    alarmScheduler: {
      setAlarm: async (atMs) => {
        scheduledAlarm = atMs;
      },
      deleteAlarm: async () => {
        scheduledAlarm = null;
      },
      getAlarm: async () => scheduledAlarm,
    },
    onBroadcastChanges: (changes) => {
      for (const change of changes) {
        broadcasts.push({
          collection: change.collection,
          op: change.op,
          entityId: change.entityId,
        });
      }
    },
  });

  return {
    store,
    kernel,
    lifecycleEvents,
    broadcasts,
    getNow: () => now,
    setNow: (next: number) => {
      now = next;
    },
    advanceMs: (delta: number) => {
      now += delta;
    },
    getScheduledAlarm: () => scheduledAlarm,
  };
}

describe("Task SQLite v3 upgrade", () => {
  it.each(["published owner events", "preview comments"] as const)(
    "reconciles %s without losing existing data",
    (layout) => {
      const store = openNodeSqliteStore(":memory:");
      try {
        const preview = layout === "preview comments";
        const historical = preview
          ? [
              ...TASKS_DO_MIGRATIONS.migrations.slice(0, 2),
              {
                version: 3,
                name: "create_task_comments",
                sql: `
                  CREATE TABLE task_comments (
                    id TEXT PRIMARY KEY,
                    task_id TEXT NOT NULL REFERENCES task_items(id) ON DELETE CASCADE,
                    body TEXT NOT NULL,
                    author_id TEXT NOT NULL,
                    created_at INTEGER NOT NULL
                  );
                  CREATE INDEX task_comments_task_created_idx
                    ON task_comments (task_id, created_at, id);
                `,
              },
            ]
          : TASKS_DO_MIGRATIONS.migrations.slice(0, 3);
        runNamespaceMigrations(store, [{ ...TASKS_DO_MIGRATIONS, migrations: historical }]);
        store.run(`
          INSERT INTO task_items (id, number, title, created_by, created_at, updated_at)
          VALUES ('task-1', 1, 'Original Task', 'account-1', 1, 1)
        `);
        store.run(`
          INSERT INTO task_events (id, task_id, kind, note, created_at)
          VALUES ('event-1', 'task-1', 'updated', 'Original event', 1)
        `);
        if (preview) {
          store.run(`
            INSERT INTO task_comments (id, task_id, body, author_id, created_at)
            VALUES ('comment-1', 'task-1', 'Original comment', 'account-1', 1)
          `);
        } else {
          store.run(`
            UPDATE task_events SET previous_owner_name = 'Ada', next_owner_name = 'Mina'
            WHERE id = 'event-1'
          `);
        }

        const originalTasks = store.all("SELECT * FROM task_items");
        const kernel = new WorkspaceStoreKernel({ store, modules: [createTasksWorkspaceModule()] });
        kernel.ensureMigrated();

        expect(listAppliedMigrations(store, "tasks").map(({ version }) => version)).toEqual(
          TASKS_DO_MIGRATIONS.migrations.map(({ version }) => version),
        );
        const migrated = store.all("SELECT * FROM tasks");
        expect(migrated).toEqual(originalTasks.map((task) => expect.objectContaining(task)));
        expect(migrated).toMatchObject([
          { sub_task_order_key: null, delete_root_id: null, position_operation_id: null },
        ]);
        const objects = listSchemaObjects(store).map(({ name }) => name);
        expect(objects).toEqual(
          expect.arrayContaining([
            "task_deleted_number_idx",
            "task_owner_idx",
            "task_deleted_at_idx",
            "task_labels_live_name_idx",
            "task_label_assignments_by_label_idx",
            "task_label_assignment_writes",
            "task_label_undo_operations",
            "task_label_undo_targets",
          ]),
        );
        expect(store.all("SELECT * FROM task_label_assignments")).toEqual([]);
        expect(objects.filter((name) => name.startsWith("task_items"))).toEqual([]);
        expect(
          store.get(`
            SELECT note, previous_owner_name, next_owner_name, via, reason
            FROM task_events WHERE id = 'event-1'
          `),
        ).toEqual({
          note: "Original event",
          previous_owner_name: preview ? null : "Ada",
          next_owner_name: preview ? null : "Mina",
          via: null,
          reason: null,
        });
        expect(store.all("SELECT body FROM task_comments")).toEqual(
          preview ? [{ body: "Original comment" }] : [],
        );
        expect(
          runNamespaceMigrations(store, [TASKS_DO_MIGRATIONS], {
            allowUnregisteredObjects: true,
          }).applied,
        ).toEqual([]);
        store.run("DELETE FROM tasks WHERE id = 'task-1'");
        expect(store.all("SELECT body FROM task_comments")).toEqual([]);
      } finally {
        store.close();
      }
    },
  );
});

describe("createTasksWorkspaceModule", () => {
  it("seeds all 8 default statuses on Workspace init, defaults new Tasks to Planned, and enforces descriptionSource rules", async () => {
    const h = createHarness();
    try {
      await h.kernel.applyRosterSnapshot(
        {
          workspaceId: "ws-1",
          workspaceKey: "PAY",
          rosterVersion: 1,
          deletedAt: null,
          members: [{ accountId: "owner-1", role: "owner", name: "Ada" }],
        },
        { init: true },
      );

      const initialPull = await h.kernel.pull({ accountId: "owner-1", sinceSeq: 0 });
      expect(initialPull.mode).toBe("snapshot");
      if (initialPull.mode !== "snapshot") throw new Error("Expected snapshot");
      const statusCol = initialPull.collections.find(
        (c) => c.collection === TASK_STATUSES_COLLECTION,
      );
      expect(statusCol).toBeDefined();
      const statuses = (statusCol?.items ?? []).map((raw) => taskStatusRowSchema.parse(raw));
      expect(statuses).toEqual(DEFAULT_TASK_STATUSES);

      // Client create defaults to Planned, priority none, nullable projectId/parentTaskId.
      const created1 = await h.kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "m-1",
        type: CREATE_TASK_MUTATION,
        payload: { id: "task-1", title: "Wire WorkspaceStore" },
      });
      const parsed1 = createTaskResultSchema.parse(created1.result);
      const newTaskStatusId = statuses.find((status) => status.roles.includes("new_task"))?.id;
      expect(parsed1.task.statusId).toBe(newTaskStatusId);
      expect(parsed1.task).toMatchObject({
        id: "task-1",
        number: 1,
        identifier: formatTaskIdentifier("PAY", 1),
        title: "Wire WorkspaceStore",
        priority: "none",
        ownerId: null,
        dueDate: null,
        descriptionMarkdown: "",
        descriptionSource: "client",
        projectId: null,
        parentTaskId: null,
        subTaskOrderKey: null,
        createdBy: "owner-1",
        deletedAt: null,
        deletedBy: null,
      });

      // Client create MUST NOT send descriptionMarkdown (ADR-0060).
      await expect(
        h.kernel.executeMutation({
          accountId: "owner-1",
          mutationId: "m-bad-md",
          type: CREATE_TASK_MUTATION,
          payload: {
            id: "task-bad",
            title: "Bad client markdown",
            descriptionSource: "client",
            descriptionMarkdown: "# Should be rejected",
          },
        }),
      ).rejects.toMatchObject({ code: "INVALID_MUTATION" });

      // API/Bot create (`descriptionSource: "markdown"`) may supply initial descriptionMarkdown + reserved fields.
      const link = "sigo://explainer/01941234-5678-7abc-8def-0123456789ab";
      const created2 = await h.kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "m-2",
        type: CREATE_TASK_MUTATION,
        payload: {
          id: "task-2",
          title: "Bot created task",
          priority: "high",
          ownerId: "owner-1",
          dueDate: "2026-12-20",
          descriptionSource: "markdown",
          descriptionMarkdown: `- [ ] Acceptance check [Sensitive diagram](${link})`,
          parentTaskId: "task-1",
        },
      });
      expect(createTaskResultSchema.parse(created2.result).task).toMatchObject({
        number: 2,
        identifier: "PAY-2",
        statusId: "status_planned",
        priority: "high",
        ownerId: "owner-1",
        dueDate: "2026-12-20",
        descriptionSource: "markdown",
        descriptionMarkdown: `- [ ] Acceptance check [Private Explainer](${link})`,
        projectId: null,
        parentTaskId: "task-1",
      });
    } finally {
      h.store.close();
    }
  });

  it("applies per-field LWW on concurrent updates, records detailed Activity events, and logs 'marked accepted without review'", async () => {
    const h = createHarness();
    try {
      await h.kernel.applyRosterSnapshot(
        {
          workspaceId: "ws-1",
          workspaceKey: "PAY",
          rosterVersion: 1,
          deletedAt: null,
          members: [
            { accountId: "owner-1", role: "owner", name: "Mei" },
            { accountId: "member-1", role: "member", name: "Leen" },
          ],
        },
        { init: true },
      );

      await h.kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "m-create",
        type: CREATE_TASK_MUTATION,
        payload: { id: "task-1", title: "Original title" },
      });

      // Client A sets priority, Client B sets statusId -> both survive!
      h.advanceMs(1_000);
      await h.kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "m-upd-prio",
        type: UPDATE_TASK_MUTATION,
        payload: { id: "task-1", priority: "urgent" },
      });

      h.advanceMs(1_000);
      const afterStatus = await h.kernel.executeMutation({
        accountId: "member-1",
        mutationId: "m-upd-status",
        type: UPDATE_TASK_MUTATION,
        payload: {
          id: "task-1",
          statusId: "status_in_progress",
          dueDate: "2026-12-25",
          via: "Codex",
          reason: "A WebKit test now reproduces it.",
        },
      });
      const parsedAfterStatus = updateTaskResultSchema.parse(afterStatus.result);
      expect(parsedAfterStatus.task.priority).toBe("urgent");
      expect(parsedAfterStatus.task.statusId).toBe("status_in_progress");
      expect(parsedAfterStatus.task.dueDate).toBe("2026-12-25");

      // Concurrent edits to the same field (`title`): last-applied wins.
      h.advanceMs(1_000);
      await h.kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "m-title-a",
        type: UPDATE_TASK_MUTATION,
        payload: { id: "task-1", title: "Title from Mei" },
      });
      h.advanceMs(1_000);
      const finalTitle = await h.kernel.executeMutation({
        accountId: "member-1",
        mutationId: "m-title-b",
        type: UPDATE_TASK_MUTATION,
        payload: { id: "task-1", title: "Title from Leen" },
      });
      expect(updateTaskResultSchema.parse(finalTitle.result).task.title).toBe("Title from Leen");

      // Manual move to Accepted records "marked accepted without review".
      h.advanceMs(1_000);
      await h.kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "m-accept",
        type: UPDATE_TASK_MUTATION,
        payload: { id: "task-1", statusId: "status_accepted", ownerId: "member-1" },
      });

      const eventsRaw = await h.kernel.query({
        accountId: "member-1",
        type: LIST_TASK_EVENTS_QUERY,
        payload: { taskId: "task-1" },
      });
      const { events } = listTaskEventsResultSchema.parse(eventsRaw);
      for (const event of events.slice(2, 4)) {
        expect(event).toMatchObject({
          actorAccountId: "member-1",
          via: "Codex",
          reason: "A WebKit test now reproduces it.",
        });
      }
      expect(events[0]).not.toHaveProperty("via");
      expect(
        events.map((e) => ({
          kind: e.kind,
          actor: e.actorName,
          from: e.fromValue,
          to: e.toValue,
          note: e.note,
        })),
      ).toEqual([
        { kind: "created", actor: "Mei", from: null, to: "Original title", note: null },
        { kind: "priority_changed", actor: "Mei", from: "none", to: "urgent", note: null },
        {
          kind: "status_changed",
          actor: "Leen",
          from: "status_planned",
          to: "status_in_progress",
          note: null,
        },
        { kind: "due_date_changed", actor: "Leen", from: null, to: "2026-12-25", note: null },
        {
          kind: "title_changed",
          actor: "Mei",
          from: "Original title",
          to: "Title from Mei",
          note: null,
        },
        {
          kind: "title_changed",
          actor: "Leen",
          from: "Title from Mei",
          to: "Title from Leen",
          note: null,
        },
        {
          kind: "status_changed",
          actor: "Mei",
          from: "status_in_progress",
          to: "status_accepted",
          note: MARKED_ACCEPTED_WITHOUT_REVIEW_NOTE,
        },
        { kind: "owner_changed", actor: "Mei", from: null, to: "member-1", note: null },
      ]);

      const ownerChanged = events.find((e) => e.kind === "owner_changed");
      expect(ownerChanged?.nextOwnerName).toBe("Leen");
      expect(ownerChanged?.previousOwnerName).toBeUndefined();

      // Reassigning from Leen to Mei captures both previousOwnerName and nextOwnerName.
      h.advanceMs(1_000);
      await h.kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "m-reassign",
        type: UPDATE_TASK_MUTATION,
        payload: { id: "task-1", ownerId: "owner-1" },
      });
      const updatedEvents = listTaskEventsResultSchema.parse(
        await h.kernel.query({
          accountId: "owner-1",
          type: LIST_TASK_EVENTS_QUERY,
          payload: { taskId: "task-1" },
        }),
      ).events;
      const reassignEvent = updatedEvents.at(-1);
      expect(reassignEvent).toMatchObject({
        kind: "owner_changed",
        fromValue: "member-1",
        toValue: "owner-1",
        previousOwnerName: "Leen",
        nextOwnerName: "Mei",
      });
    } finally {
      h.store.close();
    }
  });

  it("rejects Guest writes, forbids assigning Guest as Task owner, and clears owner + records event on member removal", async () => {
    const h = createHarness();
    try {
      await h.kernel.applyRosterSnapshot(
        {
          workspaceId: "ws-1",
          workspaceKey: "PAY",
          rosterVersion: 1,
          deletedAt: null,
          members: [
            { accountId: "owner-1", role: "owner", name: "Mei" },
            { accountId: "member-1", role: "member", name: "Leen" },
            { accountId: "guest-1", role: "guest", name: "Viewer" },
          ],
        },
        { init: true },
      );

      // Guest cannot write.
      await expect(
        h.kernel.executeMutation({
          accountId: "guest-1",
          mutationId: "m-guest",
          type: CREATE_TASK_MUTATION,
          payload: { id: "task-g", title: "Denied" },
        }),
      ).rejects.toMatchObject({ code: "GUEST_READ_ONLY" });

      // Task owner cannot be a Guest (on create or update).
      await expect(
        h.kernel.executeMutation({
          accountId: "owner-1",
          mutationId: "m-guest-owner",
          type: CREATE_TASK_MUTATION,
          payload: { id: "task-bad-owner", title: "Bad owner", ownerId: "guest-1" },
        }),
      ).rejects.toMatchObject({ code: "INVALID_MUTATION" });

      await h.kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "m-create",
        type: CREATE_TASK_MUTATION,
        payload: { id: "task-1", title: "Owned by Leen", ownerId: "member-1" },
      });

      await expect(
        h.kernel.executeMutation({
          accountId: "owner-1",
          mutationId: "m-update-guest-owner",
          type: UPDATE_TASK_MUTATION,
          payload: { id: "task-1", ownerId: "guest-1" },
        }),
      ).rejects.toMatchObject({ code: "INVALID_MUTATION" });

      // Remove Leen -> task-1 owner becomes null, change is broadcast, and "Owner cleared: Leen left the Workspace" event is logged.
      h.broadcasts.length = 0;
      h.advanceMs(5_000);
      await h.kernel.applyRosterSnapshot({
        workspaceId: "ws-1",
        workspaceKey: "PAY",
        rosterVersion: 2,
        deletedAt: null,
        members: [
          { accountId: "owner-1", role: "owner", name: "Mei" },
          { accountId: "guest-1", role: "guest", name: "Viewer" },
        ],
      });

      expect(h.broadcasts).toContainEqual({
        collection: TASKS_COLLECTION,
        op: "upsert",
        entityId: "task-1",
      });

      const resolvedRaw = await h.kernel.query({
        accountId: "owner-1",
        type: RESOLVE_TASK_BY_NUMBER_QUERY,
        payload: { number: 1 },
      });
      const resolved = resolveTaskByNumberResultSchema.parse(resolvedRaw);
      expect(resolved.found).toBe(true);
      if (!resolved.found) throw new Error("Expected found");
      expect(resolved.resolved.task?.ownerId).toBeNull();

      const eventsRaw = await h.kernel.query({
        accountId: "owner-1",
        type: LIST_TASK_EVENTS_QUERY,
        payload: { taskId: "task-1" },
      });
      const { events } = listTaskEventsResultSchema.parse(eventsRaw);
      const cleared = events.at(-1);
      expect(cleared).toMatchObject({
        kind: "owner_cleared",
        actorAccountId: null,
        fromValue: "member-1",
        toValue: null,
        note: "Owner cleared: Leen left the Workspace",
      });
    } finally {
      h.store.close();
    }
  });

  it("enforces delete-wins, deleter/Owner restore permissions, 30-day alarm purge, never-reused numbers, and lifecycle hooks", async () => {
    const h = createHarness();
    try {
      await h.kernel.applyRosterSnapshot(
        {
          workspaceId: "ws-1",
          workspaceKey: "PAY",
          rosterVersion: 1,
          deletedAt: null,
          members: [
            { accountId: "owner-1", role: "owner", name: "Ada" },
            { accountId: "member-1", role: "member", name: "Mei" },
            { accountId: "member-2", role: "member", name: "Bob" },
          ],
        },
        { init: true },
      );

      await h.kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "m-1",
        type: CREATE_TASK_MUTATION,
        payload: { id: "task-1", title: "First task" },
      });

      // Member-1 (Mei) deletes task-1 -> disappears from snapshot, alarm scheduled +30d, onEntityDeleted fires.
      const deletedAt = h.getNow();
      await h.kernel.executeMutation({
        accountId: "member-1",
        mutationId: "m-del-1",
        type: DELETE_TASK_MUTATION,
        payload: { id: "task-1" },
      });
      expect(h.lifecycleEvents).toEqual(["deleted:task:task-1:member-1"]);
      expect(
        h.store.get("SELECT scheduled_at FROM ws_alarms WHERE owner = ?", "tasks:purge:task-1"),
      ).toEqual({ scheduled_at: deletedAt + TASK_RESTORE_WINDOW_MS });
      expect(h.getScheduledAlarm()).not.toBeNull();

      // Snapshot excludes deleted task.
      const snapAfterDel = await h.kernel.pull({ accountId: "owner-1", sinceSeq: 0 });
      expect(snapAfterDel.mode).toBe("snapshot");
      if (snapAfterDel.mode !== "snapshot") throw new Error("Expected snapshot");
      expect(
        snapAfterDel.collections.find((c) => c.collection === TASKS_COLLECTION)?.items,
      ).toEqual([]);

      // Concurrent edit to deleted Task is rejected with deleter name and structured conflict payload.
      let editDeletedError: unknown;
      try {
        await h.kernel.executeMutation({
          accountId: "member-2",
          mutationId: "m-edit-deleted",
          type: UPDATE_TASK_MUTATION,
          payload: { id: "task-1", title: "Too late" },
        });
      } catch (error) {
        editDeletedError = error;
      }
      expect(editDeletedError).toMatchObject({
        code: "CONFLICT",
        message: "PAY-1 was deleted by Mei",
      });
      const conflictData = deletedTaskConflictDataSchema.parse(
        (editDeletedError as { data?: unknown }).data,
      );
      expect(conflictData).toEqual({
        reason: "task_deleted",
        taskId: "task-1",
        identifier: "PAY-1",
        deletedBy: "member-1",
        deletedByName: "Mei",
        deletedAt,
      });

      // Deleted info query reports deleter and per-caller `canRestore`.
      const infoForBob = getDeletedTaskInfoResultSchema.parse(
        await h.kernel.query({
          accountId: "member-2",
          type: GET_DELETED_TASK_INFO_QUERY,
          payload: { taskId: "task-1" },
        }),
      );
      expect(infoForBob.deletedInfo).toMatchObject({
        identifier: "PAY-1",
        deletedBy: "member-1",
        deletedByName: "Mei",
        canRestore: false,
      });

      const infoForMei = getDeletedTaskInfoResultSchema.parse(
        await h.kernel.query({
          accountId: "member-1",
          type: GET_DELETED_TASK_INFO_QUERY,
          payload: { taskId: "task-1" },
        }),
      );
      expect(infoForMei.deletedInfo.canRestore).toBe(true);

      // Another Member (Bob) cannot restore Mei's deleted Task.
      await expect(
        h.kernel.executeMutation({
          accountId: "member-2",
          mutationId: "m-restore-bob",
          type: RESTORE_TASK_MUTATION,
          payload: { id: "task-1" },
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });

      // Deleter (Mei) restores within 30 days -> number stays 1, alarm canceled, onEntityRestored fires.
      h.advanceMs(10_000);
      const restoredByMei = restoreTaskResultSchema.parse(
        (
          await h.kernel.executeMutation({
            accountId: "member-1",
            mutationId: "m-restore-mei",
            type: RESTORE_TASK_MUTATION,
            payload: { id: "task-1" },
          })
        ).result,
      );
      expect(restoredByMei.task.number).toBe(1);
      expect(restoredByMei.task.identifier).toBe("PAY-1");
      expect(restoredByMei.task.deletedAt).toBeNull();
      expect(
        h.store.get("SELECT scheduled_at FROM ws_alarms WHERE owner = ?", "tasks:purge:task-1"),
      ).toBeUndefined();
      expect(h.lifecycleEvents).toContain("restored:task:task-1:member-1");

      // Delete again by Mei, then Owner restores -> also allowed!
      h.advanceMs(1_000);
      await h.kernel.executeMutation({
        accountId: "member-1",
        mutationId: "m-del-2",
        type: DELETE_TASK_MUTATION,
        payload: { id: "task-1" },
      });
      h.advanceMs(1_000);
      const restoredByOwner = restoreTaskResultSchema.parse(
        (
          await h.kernel.executeMutation({
            accountId: "owner-1",
            mutationId: "m-restore-owner",
            type: RESTORE_TASK_MUTATION,
            payload: { id: "task-1" },
          })
        ).result,
      );
      expect(restoredByOwner.task.number).toBe(1);

      // Delete a third time, advance 30 days -> restore rejected, alarm permanently purges + fires onEntityPurged.
      h.advanceMs(1_000);
      await h.kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "m-del-3",
        type: DELETE_TASK_MUTATION,
        payload: { id: "task-1" },
      });
      h.advanceMs(TASK_RESTORE_WINDOW_MS);

      await expect(
        h.kernel.executeMutation({
          accountId: "owner-1",
          mutationId: "m-restore-expired",
          type: RESTORE_TASK_MUTATION,
          payload: { id: "task-1" },
        }),
      ).rejects.toMatchObject({ code: "CONFLICT" });

      await h.kernel.onAlarm();
      expect(h.lifecycleEvents).toContain("purged:task:task-1");

      // After purge, task-1 and its events are gone, and next created Task gets number 2 (never reuses 1).
      await expect(
        h.kernel.query({
          accountId: "owner-1",
          type: LIST_TASK_EVENTS_QUERY,
          payload: { taskId: "task-1" },
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });

      const nextCreated = createTaskResultSchema.parse(
        (
          await h.kernel.executeMutation({
            accountId: "owner-1",
            mutationId: "m-create-2",
            type: CREATE_TASK_MUTATION,
            payload: { id: "task-2", title: "Second task" },
          })
        ).result,
      );
      expect(nextCreated.task.number).toBe(2);
      expect(nextCreated.task.identifier).toBe("PAY-2");
    } finally {
      h.store.close();
    }
  });

  it("exposes a task description bodyAdapter for CollabRoom seeding and markdown snapshot back-writes", async () => {
    const h = createHarness();
    try {
      await h.kernel.applyRosterSnapshot(
        {
          workspaceId: "ws-1",
          workspaceKey: "PAY",
          rosterVersion: 1,
          deletedAt: null,
          members: [{ accountId: "owner-1", role: "owner", name: "Ada" }],
        },
        { init: true },
      );

      // Unknown task returns exists: false.
      expect(h.kernel.getEntityBodyState("task", "missing", "description")).toEqual({
        exists: false,
        deleted: false,
        seedMarkdown: null,
      });

      // Client-created task returns seedMarkdown: null (ADR-0060).
      await h.kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "m-client-task",
        type: CREATE_TASK_MUTATION,
        payload: { id: "task-client", title: "Client task" },
      });
      expect(h.kernel.getEntityBodyState("task", "task-client", "description")).toEqual({
        exists: true,
        deleted: false,
        seedMarkdown: null,
      });

      // Unsupported bodyKind fails closed.
      expect(h.kernel.getEntityBodyState("task", "task-client", "other")).toEqual({
        exists: false,
        deleted: false,
        seedMarkdown: null,
      });

      // Bot/API markdown-sourced task returns its seedMarkdown.
      await h.kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "m-bot-task",
        type: CREATE_TASK_MUTATION,
        payload: {
          id: "task-bot",
          title: "Bot task",
          descriptionSource: "markdown",
          descriptionMarkdown: "# Spec\n\n- [ ] Ship",
        },
      });
      expect(h.kernel.getEntityBodyState("task", "task-bot", "description")).toEqual({
        exists: true,
        deleted: false,
        seedMarkdown: "# Spec\n\n- [ ] Ship",
      });

      // Markdown snapshot back-write updates the row and emits a Workspace sync delta.
      const broadcastCountBefore = h.broadcasts.length;
      const applied = await h.kernel.applyEntityBodySnapshot({
        entityType: "task",
        entityId: "task-client",
        bodyKind: "description",
        markdown: "Updated by CollabRoom",
      });
      expect(applied).toBe(true);
      expect(h.broadcasts.length).toBeGreaterThan(broadcastCountBefore);
      const lastChange = h.broadcasts.at(-1);
      expect(lastChange).toEqual({
        collection: TASKS_COLLECTION,
        op: "upsert",
        entityId: "task-client",
      });
      const pull = await h.kernel.pull({ accountId: "owner-1", sinceSeq: 1 });
      expect(pull.mode).toBe("delta");
      const snapshotChange = pull.mode === "delta" ? pull.changes.at(-1) : undefined;
      expect(snapshotChange?.payload).toMatchObject({
        id: "task-client",
        descriptionMarkdown: "Updated by CollabRoom",
      });

      // Soft-deleted task reports deleted: true.
      await h.kernel.executeMutation({
        accountId: "owner-1",
        mutationId: "m-del-client",
        type: DELETE_TASK_MUTATION,
        payload: { id: "task-client" },
      });
      expect(h.kernel.getEntityBodyState("task", "task-client", "description")).toEqual({
        exists: true,
        deleted: true,
        seedMarkdown: null,
      });
    } finally {
      h.store.close();
    }
  });
});
