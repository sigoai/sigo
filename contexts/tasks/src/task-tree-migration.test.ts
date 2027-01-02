import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it } from "vitest";

import {
  CREATE_MANY_TASKS_MUTATION,
  CREATE_TASK_MUTATION,
  MOVE_TASK_MUTATION,
  RESTORE_TASK_MUTATION,
  createTaskResultSchema,
  moveTaskResultSchema,
} from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";
import { TASKS_DO_MIGRATIONS } from "./server/migrations.ts";

it("upgrades nested Tasks with deleted ancestors, preserving Project and sibling order", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    runNamespaceMigrations(store, [
      { ...TASKS_DO_MIGRATIONS, migrations: TASKS_DO_MIGRATIONS.migrations.slice(0, 6) },
    ]);
    store.run(`
      INSERT INTO tasks (id, number, title, created_by, created_at, updated_at,
                         project_id, parent_task_id, deleted_at)
      VALUES ('root', 1, 'Root', 'ada', 1, 1, 'project', NULL, NULL),
             ('removed', 2, 'Deleted', 'ada', 1, 1, NULL, 'root', 2),
             ('promoted', 3, 'Promoted', 'ada', 1, 1, NULL, 'removed', NULL),
             ('second', 10, 'Second', 'ada', 1, 1, NULL, 'promoted', NULL),
             ('first', 9, 'First', 'ada', 1, 1, NULL, 'promoted', NULL)
    `);
    store.run(`
      INSERT INTO task_comments (id, task_id, body, author_id, created_at)
      VALUES ('comment', 'first', 'Keep this comment', 'ada', 1)
    `);

    const kernel = new WorkspaceStoreKernel({
      verifyOutgoing: true,
      store,
      now: () => 10,
      modules: [createTasksWorkspaceModule()],
    });
    await kernel.applyRosterSnapshot({
      workspaceId: "workspace",
      workspaceKey: "PAY",
      rosterVersion: 1,
      deletedAt: null,
      members: [{ accountId: "ada", role: "owner", name: "Ada" }],
    });

    expect(
      store.get(`
      SELECT parent_task_id, sub_task_order_key, project_id FROM tasks WHERE id = 'promoted'
    `),
    ).toEqual({ parent_task_id: null, sub_task_order_key: null, project_id: "project" });
    expect(store.get("SELECT delete_root_id FROM tasks WHERE id = 'removed'")).toEqual({
      delete_root_id: "removed",
    });
    expect(
      store.all(`
      SELECT id FROM tasks WHERE parent_task_id = 'promoted' ORDER BY sub_task_order_key
    `),
    ).toEqual([{ id: "first" }, { id: "second" }]);
    expect(store.get("SELECT body FROM comments WHERE id = 'comment'")).toEqual({
      body: "Keep this comment",
    });
    await expect(
      kernel.executeMutation({
        accountId: "ada",
        mutationId: "restore-legacy",
        type: RESTORE_TASK_MUTATION,
        payload: { id: "removed" },
      }),
    ).resolves.toMatchObject({
      result: {
        task: { id: "removed", parentTaskId: "root", projectId: "project", deletedAt: null },
      },
    });
    expect(store.get("SELECT delete_root_id FROM tasks WHERE id = 'removed'")).toEqual({
      delete_root_id: null,
    });
  } finally {
    store.close();
  }
});

it("preserves persisted Sub-task order, deltas and undo receipts across the v25 field rename", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    const openKernel = () =>
      new WorkspaceStoreKernel({
        verifyOutgoing: true,
        store,
        now: () => 10,
        modules: [createTasksWorkspaceModule()],
      });
    let kernel = openKernel();
    await kernel.applyRosterSnapshot({
      workspaceId: "workspace",
      workspaceKey: "PAY",
      rosterVersion: 1,
      deletedAt: null,
      members: [{ accountId: "ada", role: "owner", name: "Ada" }],
    });
    const mutate = (mutationId: string, type: string, payload: unknown) =>
      kernel.executeMutation({ accountId: "ada", mutationId, type, payload });
    await mutate("root", CREATE_TASK_MUTATION, { id: "root", title: "Root" });
    const first = createTaskResultSchema.parse(
      (
        await mutate("first", CREATE_TASK_MUTATION, {
          id: "first",
          title: "First",
          parentTaskId: "root",
        })
      ).result,
    ).task;
    const second = createTaskResultSchema.parse(
      (
        await mutate("second", CREATE_TASK_MUTATION, {
          id: "second",
          title: "Second",
          parentTaskId: "root",
        })
      ).result,
    ).task;
    const moveInput = { ids: ["second"], parentTaskId: "root", beforeTaskId: "first" };
    const moved = await mutate("move", MOVE_TASK_MUTATION, moveInput);
    const batch = await mutate("batch", CREATE_MANY_TASKS_MUTATION, {
      tasks: [{ id: "batch-child", title: "Batch child", parentTaskId: "root" }],
    });
    const before = await kernel.pull({ accountId: "ada", sinceSeq: 0 });

    // Recreate the v25 storage representation of these public operations.
    store.run("ALTER TABLE tasks RENAME COLUMN sub_task_order_key TO sort_key");
    store.run("DELETE FROM schema_migrations WHERE namespace = 'tasks' AND version = 26");
    for (const [table, column] of [
      ["task_move_operations", "positions_json"],
      ["task_create_batches", "result_json"],
      ["ws_changes", "payload"],
      ["ws_mutations", "result_json"],
      ["ws_mutations", "changes_json"],
    ]) {
      store.run(
        `UPDATE ${table} SET ${column} = replace(${column}, '"subTaskOrderKey"', '"sortKey"')`,
      );
    }
    kernel = openKernel();
    expect(await kernel.pull({ accountId: "ada", sinceSeq: 0 })).toEqual(before);
    expect(await kernel.pull({ accountId: "ada", sinceSeq: moved.seq - 1 })).toMatchObject({
      mode: "delta",
      changes: expect.arrayContaining(moved.changes),
    });
    expect(await mutate("move", MOVE_TASK_MUTATION, moveInput)).toMatchObject({
      deduplicated: true,
      result: moved.result,
      changes: moved.changes,
    });
    const restored = await mutate("undo-move", MOVE_TASK_MUTATION, { undoOperationId: "move" });
    expect(moveTaskResultSchema.parse(restored.result).tasks).toMatchObject([
      { id: "second", subTaskOrderKey: second.subTaskOrderKey },
    ]);
    expect(first.subTaskOrderKey).not.toBeNull();
    expect(
      await mutate("undo-batch", CREATE_MANY_TASKS_MUTATION, {
        undoOperationId: batch.mutationId,
      }),
    ).toMatchObject({ result: { deletedTaskIds: ["batch-child"] } });
  } finally {
    store.close();
  }
});

it("replays old Task rows and deduplicates creation after the outcome upgrade", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    const openKernel = () =>
      new WorkspaceStoreKernel({
        verifyOutgoing: true,
        store,
        modules: [createTasksWorkspaceModule()],
      });
    const before = openKernel();
    await before.applyRosterSnapshot({
      workspaceId: "workspace",
      workspaceKey: "PAY",
      rosterVersion: 1,
      deletedAt: null,
      members: [{ accountId: "ada", role: "owner", name: "Ada" }],
    });
    const accountId = "ada";
    const create = {
      accountId,
      mutationId: "root",
      type: CREATE_TASK_MUTATION,
      payload: { id: "root", title: "Root" },
    };
    const batch = {
      accountId,
      mutationId: "batch",
      type: CREATE_MANY_TASKS_MUTATION,
      payload: { tasks: [{ id: "child", title: "Child", parentTaskId: "root" }] },
    };
    const root = await before.executeMutation(create);
    const child = await before.executeMutation(batch);
    // Recreate the pre-outcome Task storage and its retained receipts.
    store.exec(`
      DROP TRIGGER task_batch_item_outcome;
      DROP INDEX task_by_outcome;
      ALTER TABLE tasks DROP COLUMN outcome_id;
      DELETE FROM schema_migrations WHERE namespace = 'tasks' AND version >= 45;
      UPDATE ws_changes SET payload = json_remove(payload, '$.outcomeId') WHERE collection = 'tasks';
      UPDATE ws_mutations SET result_json = json_remove(result_json, '$.task.outcomeId', '$.tasks[0].task.outcomeId');
      UPDATE task_create_batches SET result_json = json_remove(result_json, '$.tasks[0].task.outcomeId');
    `);
    const after = openKernel();
    const delta = await after.pull({ accountId, sinceSeq: root.seq });
    expect(delta).toMatchObject({
      mode: "delta",
      changes: expect.arrayContaining([
        expect.objectContaining({
          collection: "tasks",
          payload: expect.objectContaining({ id: "child", outcomeId: null }),
        }),
      ]),
    });
    expect(await after.executeMutation(create)).toMatchObject({
      seq: root.seq,
      deduplicated: true,
      result: { task: { outcomeId: null } },
    });
    expect(await after.executeMutation(batch)).toMatchObject({
      seq: child.seq,
      deduplicated: true,
      result: { tasks: [{ task: { outcomeId: null } }] },
    });
    const undo = await after.executeMutation({
      ...batch,
      mutationId: "undo",
      payload: { undoOperationId: batch.mutationId },
    });
    expect(undo.result).toMatchObject({ deletedTaskIds: ["child"] });
  } finally {
    store.close();
  }
});
