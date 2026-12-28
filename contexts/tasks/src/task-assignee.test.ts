import {
  listAppliedMigrations,
  listSchemaObjects,
  openNodeSqliteStore,
  runNamespaceMigrations,
} from "@sigo/sqlite-store";
import { WORKSPACE_STORE_KERNEL_MIGRATIONS, WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { describe, expect, it } from "vitest";

import {
  CREATE_TASK_MUTATION,
  LIST_TASK_EVENTS_QUERY,
  TASKS_COLLECTION,
  UPDATE_TASK_MUTATION,
  listTaskEventsResultSchema,
} from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";
import { TASKS_DO_MIGRATIONS } from "./server/migrations.ts";

it("upgrades a v2 Workspace snapshot, assignment history, saved Views and mutation receipts once", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    runNamespaceMigrations(store, [
      {
        ...WORKSPACE_STORE_KERNEL_MIGRATIONS,
        migrations: WORKSPACE_STORE_KERNEL_MIGRATIONS.migrations.slice(0, 7),
      },
      { ...TASKS_DO_MIGRATIONS, migrations: TASKS_DO_MIGRATIONS.migrations.slice(0, 30) },
    ]);
    store.run(`INSERT INTO ws_meta (key, value) VALUES
      ('workspace_id', 'ws-1'), ('workspace_key', 'PAY'), ('roster_version', '1'), ('seq', '2')`);
    store.run(`INSERT INTO ws_roster (account_id, role, display_name, updated_at)
      VALUES ('ada', 'owner', 'Ada', 1)`);
    store.run(`INSERT INTO tasks (id, number, title, owner_id, created_by, created_at, updated_at)
      VALUES ('task', 1, 'ownerId', 'ada', 'ada', 1, 2)`);
    store.run(`INSERT INTO task_events (id, task_id, kind, from_value, to_value, previous_owner_name, next_owner_name, created_at, note)
      VALUES ('1', 'task', 'owner_changed', NULL, 'ada', NULL, 'Ada', 1, NULL),
             ('2', 'task', 'owner_changed', 'ada', NULL, 'Ada', NULL, 2, NULL),
             ('3', 'task', 'owner_cleared', 'lee', NULL, 'Lee', NULL, 3, 'Owner cleared: Lee left the Workspace')`);
    const definition = {
      filters: { ownerIds: ["me", "ada", null] },
      grouping: "owner",
      swimlanes: "owner",
      layout: "kanban",
      ordering: "manual",
      subTasks: "flat",
      showCompleted: false,
      showEmptyColumns: true,
    };
    store.run(
      `INSERT INTO task_views VALUES ('view', 'owner', 'workspace', ?, 'aV', 'ada', 'ada', 1, 1, NULL)`,
      JSON.stringify(definition),
    );
    store.run(
      `INSERT INTO ws_mutations (mutation_id, mutation_type, actor_account_id, seq, result_json, created_at)
      VALUES ('old', 'tasks.update', 'ada', 2, ?, 1)`,
      JSON.stringify({ task: { title: "ownerId", ownerId: "ada" } }),
    );
    store.run(`INSERT INTO ws_changes (seq, collection, op, entity_id, created_at)
      VALUES (2, 'tasks', 'upsert', 'task', 1)`);
    const assignee = { kind: "member", accountId: "ada" };
    const kernel = new WorkspaceStoreKernel({
      store,
      modules: [createTasksWorkspaceModule()],
      verifyOutgoing: true,
      now: () => 2,
    });
    const snapshot = await kernel.pull({ accountId: "ada", sinceSeq: 1 });
    if (snapshot.mode !== "snapshot") throw new Error("Expected snapshot");
    expect(
      snapshot.collections.find((c) => c.collection === TASKS_COLLECTION)?.items,
    ).toMatchObject([{ title: "ownerId", assignee }]);
    expect(snapshot.collections.find((c) => c.collection === "task_views")?.items).toMatchObject([
      {
        name: "owner",
        definition: {
          filters: { assignees: ["me", assignee, null] },
          grouping: "assignee",
          swimlanes: "assignee",
        },
      },
    ]);
    const events = listTaskEventsResultSchema.parse(
      await kernel.query({
        accountId: "ada",
        type: LIST_TASK_EVENTS_QUERY,
        payload: { taskId: "task" },
      }),
    );
    expect(events.events).toMatchObject([
      { kind: "assigned", nextAssigneeName: "Ada" },
      { kind: "unassigned", previousAssigneeName: "Ada" },
      {
        kind: "unassigned",
        previousAssigneeName: "Lee",
        note: "Lee left the Workspace, so the Task is unassigned",
      },
    ]);
    const next = new WorkspaceStoreKernel({ store, modules: [createTasksWorkspaceModule()] });
    expect(await next.pull({ accountId: "ada", sinceSeq: 1 })).toEqual(snapshot);
    const replay = await next.executeMutation({
      accountId: "ada",
      mutationId: "old",
      type: UPDATE_TASK_MUTATION,
      payload: { id: "task", assignee },
    });
    expect(replay).toMatchObject({
      deduplicated: true,
      result: { task: { title: "ownerId", assignee } },
    });
  } finally {
    store.close();
  }
});

it("assigns members, refuses Bots and strangers, and records unassignment on demotion", async () => {
  const store = openNodeSqliteStore(":memory:");
  const kernel = new WorkspaceStoreKernel({
    store,
    modules: [createTasksWorkspaceModule()],
    verifyOutgoing: true,
  });
  try {
    const roster = {
      workspaceId: "ws-1",
      workspaceKey: "PAY",
      rosterVersion: 1,
      deletedAt: null,
      members: [
        { accountId: "owner", role: "owner", name: "Ada" },
        { accountId: "member", role: "member", name: "Leen" },
      ],
    } as const;
    await kernel.applyRosterSnapshot(roster, { init: true });
    const assignee = { kind: "member", accountId: "member" };
    const create = (id: string, extra: object) =>
      kernel.executeMutation({
        accountId: "member",
        mutationId: id,
        type: CREATE_TASK_MUTATION,
        payload: { id, title: id, ...extra },
      });
    expect(await create("parent", { assignee })).toMatchObject({
      result: { task: { assignee } },
    });
    expect(await create("child", { parentTaskId: "parent" })).toMatchObject({
      result: { task: { assignee } },
    });
    expect(await create("empty", { parentTaskId: "parent", assignee: null })).toMatchObject({
      result: { task: { assignee: null } },
    });
    await expect(create("bot", { assignee: { kind: "bot", botId: "b" } })).rejects.toThrow(
      /Bot.*not supported yet/,
    );
    await expect(
      create("stranger", { assignee: { kind: "member", accountId: "stranger" } }),
    ).rejects.toMatchObject({ code: "INVALID_MUTATION" });
    await kernel.applyRosterSnapshot({
      ...roster,
      rosterVersion: 2,
      members: [roster.members[0], { ...roster.members[1], role: "guest" }],
    });
    for (const taskId of ["parent", "child"]) {
      const { events } = listTaskEventsResultSchema.parse(
        await kernel.query({
          accountId: "owner",
          type: LIST_TASK_EVENTS_QUERY,
          payload: { taskId },
        }),
      );
      expect(events.find((event) => event.kind === "assigned")).toMatchObject({
        nextAssigneeName: "Leen",
      });
      expect(events.filter((event) => event.kind === "unassigned")).toEqual([
        expect.objectContaining({
          previousAssigneeName: "Leen",
          note: expect.stringContaining("became a Guest"),
        }),
      ]);
    }
    const result = await kernel.pull({ accountId: "owner", sinceSeq: 0 });
    if (result.mode !== "snapshot") throw new Error("Expected snapshot");
    expect(result.collections.find((c) => c.collection === TASKS_COLLECTION)?.items).toMatchObject([
      { id: "parent", assignee: null },
      { id: "child", assignee: null },
      { id: "empty", assignee: null },
    ]);
  } finally {
    store.close();
  }
});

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

        const originalTasks = store
          .all("SELECT * FROM task_items")
          .map(({ owner_id, ...row }) => Object.assign(row, { assignee: owner_id }));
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
            "task_assignee_idx",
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
            SELECT note, previous_assignee_name, next_assignee_name, via, reason
            FROM task_events WHERE id = 'event-1'
          `),
        ).toEqual({
          note: "Original event",
          previous_assignee_name: preview ? null : "Ada",
          next_assignee_name: preview ? null : "Mina",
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
