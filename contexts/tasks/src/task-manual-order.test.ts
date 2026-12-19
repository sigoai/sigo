import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it } from "vitest";

import {
  CREATE_TASK_MUTATION,
  createTaskResultSchema,
  compareManualTaskOrder,
  queryTasks,
  taskRowSchema,
  MOVE_TASK_MUTATION,
  MANUAL_ORDER_TASKS_MUTATION,
  MOVE_TASK_BOARD_MUTATION,
  UPDATE_TASK_MUTATION,
  CREATE_MANY_TASKS_MUTATION,
} from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";
import { TASKS_DO_MIGRATIONS } from "./server/migrations.ts";

it("places every new Task before the Workspace's existing Tasks", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    const kernel = new WorkspaceStoreKernel({ store, modules: [createTasksWorkspaceModule()] });
    await kernel.applyRosterSnapshot({
      workspaceId: "workspace",
      workspaceKey: "PAY",
      rosterVersion: 1,
      deletedAt: null,
      members: [{ accountId: "ada", role: "owner", name: "Ada" }],
    });
    const create = async (id: string, parentTaskId?: string) =>
      createTaskResultSchema.parse(
        (
          await kernel.executeMutation({
            accountId: "ada",
            mutationId: id,
            type: CREATE_TASK_MUTATION,
            payload: { id, title: id, ...(parentTaskId && { parentTaskId }) },
          })
        ).result,
      ).task;
    const root = await create("root");
    const first = await create("first", root.id);
    const second = await create("second", root.id);
    expect(root.manualOrderKey).toBeTruthy();
    expect(first.manualOrderKey < root.manualOrderKey).toBe(true);
    expect(second.manualOrderKey < first.manualOrderKey).toBe(true);
    expect(first.subTaskOrderKey! < second.subTaskOrderKey!).toBe(true);
    const move = await kernel.executeMutation({
      accountId: "ada",
      mutationId: "manual",
      type: MANUAL_ORDER_TASKS_MUTATION,
      payload: { positions: [{ id: first.id, manualOrderKey: "zzV" }] },
    });
    expect(move.result).toMatchObject({
      operationId: "manual",
      tasks: [{ id: first.id, manualOrderKey: "zzV", subTaskOrderKey: first.subTaskOrderKey }],
    });
    const undo = await kernel.executeMutation({
      accountId: "ada",
      mutationId: "undo-manual",
      type: MANUAL_ORDER_TASKS_MUTATION,
      payload: { undoOperationId: "manual" },
    });
    expect(undo.result).toMatchObject({
      tasks: [{ id: first.id, manualOrderKey: first.manualOrderKey }],
    });
    const siblingMove = await kernel.executeMutation({
      accountId: "ada",
      mutationId: "sibling",
      type: MOVE_TASK_MUTATION,
      payload: { ids: [second.id], parentTaskId: root.id, beforeTaskId: first.id },
    });
    expect(siblingMove.result).toMatchObject({
      tasks: [{ id: second.id, manualOrderKey: second.manualOrderKey }],
    });
  } finally {
    store.close();
  }
});

it("migrates Manual order to the previous Priority ordering", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    runNamespaceMigrations(store, [
      {
        ...TASKS_DO_MIGRATIONS,
        migrations: TASKS_DO_MIGRATIONS.migrations.filter(({ version }) => version < 27),
      },
    ]);
    store.run(`INSERT INTO tasks (id, number, title, created_by, created_at, updated_at, priority) VALUES
      ('one', 1, 'One', 'ada', 1, 30, 'low'), ('two', 2, 'Two', 'ada', 1, 10, 'high'),
      ('three', 3, 'Three', 'ada', 1, 20, 'high'), ('four', 4, 'Four', 'ada', 1, 20, 'high')`);
    const kernel = new WorkspaceStoreKernel({ store, modules: [createTasksWorkspaceModule()] });
    await kernel.applyRosterSnapshot({
      workspaceId: "workspace",
      workspaceKey: "PAY",
      rosterVersion: 1,
      deletedAt: null,
      members: [{ accountId: "ada", role: "owner", name: "Ada" }],
    });
    const snapshot = await kernel.pull({ accountId: "ada", sinceSeq: 0 });
    if (snapshot.mode !== "snapshot") throw new Error("Expected snapshot");
    const rows = taskRowSchema
      .array()
      .parse(snapshot.collections.find(({ collection }) => collection === "tasks")?.items);
    const priority = queryTasks({ tasks: rows }).groups.flatMap(({ tasks }) =>
      tasks.map(({ id }) => id),
    );
    const manual = queryTasks({ tasks: rows, ordering: "manual" }).groups.flatMap(({ tasks }) =>
      tasks.map(({ id }) => id),
    );
    expect(priority).toEqual(["four", "three", "two", "one"]);
    expect(manual).toEqual(priority);
  } finally {
    store.close();
  }
});

it("moves status and Manual order atomically, including undo after an unrelated edit", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    const kernel = new WorkspaceStoreKernel({ store, modules: [createTasksWorkspaceModule()] });
    await kernel.applyRosterSnapshot({
      workspaceId: "workspace",
      workspaceKey: "PAY",
      rosterVersion: 1,
      deletedAt: null,
      members: [
        { accountId: "ada", role: "owner", name: "Ada" },
        { accountId: "bea", role: "member", name: "Bea" },
      ],
    });
    const mutation = (type: string, mutationId: string, payload: unknown, accountId = "ada") =>
      kernel.executeMutation({ accountId, mutationId, type, payload });
    const original = createTaskResultSchema.parse(
      (
        await mutation(CREATE_TASK_MUTATION, "create", {
          id: "task",
          title: "First",
          statusId: "status_planned",
        })
      ).result,
    ).task;
    const move = await mutation(MOVE_TASK_BOARD_MUTATION, "board", {
      positions: [{ id: "task", statusId: "status_in_progress", manualOrderKey: "zV" }],
    });
    expect(move.result).toMatchObject({
      tasks: [{ id: "task", statusId: "status_in_progress", manualOrderKey: "zV" }],
    });
    const dimensions = await mutation(MOVE_TASK_BOARD_MUTATION, "dimensions", {
      positions: [{ id: "task", priority: "urgent", ownerId: "bea" }],
    });
    expect(dimensions.result).toMatchObject({
      tasks: [{ id: "task", priority: "urgent", ownerId: "bea" }],
    });
    await mutation(MOVE_TASK_BOARD_MUTATION, "undo-dimensions", { undoOperationId: "dimensions" });
    await mutation(UPDATE_TASK_MUTATION, "rename", { id: "task", title: "Renamed" }, "bea");
    const undo = await mutation(MOVE_TASK_BOARD_MUTATION, "undo", { undoOperationId: "board" });
    expect(undo.result).toMatchObject({
      tasks: [
        {
          id: "task",
          title: "Renamed",
          statusId: original.statusId,
          manualOrderKey: original.manualOrderKey,
        },
      ],
    });
    await expect(
      mutation(MOVE_TASK_BOARD_MUTATION, "invalid-board", {
        positions: [
          { id: "task", statusId: "status_in_progress", manualOrderKey: "zV" },
          { id: "missing", manualOrderKey: "yV" },
        ],
      }),
    ).rejects.toThrow("no longer available");
    const snapshot = await kernel.pull({ accountId: "bea", sinceSeq: 0 });
    if (snapshot.mode !== "snapshot") throw new Error("Expected snapshot");
    expect(
      snapshot.collections.find(({ collection }) => collection === "tasks")?.items,
    ).toMatchObject([
      { id: "task", statusId: original.statusId, manualOrderKey: original.manualOrderKey },
    ]);
  } finally {
    store.close();
  }
});

it("converges equal keys in Task id order and broadcasts all rebalanced keys", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    const kernel = new WorkspaceStoreKernel({ store, modules: [createTasksWorkspaceModule()] });
    await kernel.applyRosterSnapshot({
      workspaceId: "workspace",
      workspaceKey: "PAY",
      rosterVersion: 1,
      deletedAt: null,
      members: [
        { accountId: "ada", role: "owner", name: "Ada" },
        { accountId: "bea", role: "member", name: "Bea" },
      ],
    });
    await kernel.executeMutation({
      accountId: "ada",
      mutationId: "batch",
      type: CREATE_MANY_TASKS_MUTATION,
      payload: {
        tasks: [
          { id: "one", title: "One" },
          { id: "two", title: "Two" },
          { id: "three", title: "Three" },
        ],
      },
    });
    const move = (accountId: string, mutationId: string, id: string, manualOrderKey: string) =>
      kernel.executeMutation({
        accountId,
        mutationId,
        type: MANUAL_ORDER_TASKS_MUTATION,
        payload: { positions: [{ id, manualOrderKey }] },
      });
    await move("ada", "one", "one", "mV");
    const tied = await move("bea", "two", "two", "mV");
    const readRows = async (accountId: string) => {
      const snapshot = await kernel.pull({ accountId, sinceSeq: 0 });
      if (snapshot.mode !== "snapshot") throw new Error("Expected snapshot");
      return taskRowSchema
        .array()
        .parse(snapshot.collections.find(({ collection }) => collection === "tasks")?.items)
        .sort(compareManualTaskOrder);
    };
    expect((await readRows("ada")).map(({ id }) => id)).toEqual(["three", "one", "two"]);
    expect(await readRows("ada")).toEqual(await readRows("bea"));
    const rebalanced = await move("ada", "long", "three", "z".repeat(65));
    expect(
      rebalanced.changes
        .filter(({ collection }) => collection === "tasks")
        .map(({ entityId }) => entityId)
        .sort(),
    ).toEqual(["one", "three", "two"]);
    const rows = await readRows("bea");
    expect(rows.map(({ id }) => id)).toEqual(["one", "two", "three"]);
    expect(rows.every(({ manualOrderKey }) => manualOrderKey.length <= 64)).toBe(true);
    const delta = await kernel.pull({ accountId: "bea", sinceSeq: tied.seq });
    expect(delta).toMatchObject({ mode: "delta", changes: rebalanced.changes });
    await kernel.executeMutation({
      accountId: "ada",
      mutationId: "undo-long",
      type: MANUAL_ORDER_TASKS_MUTATION,
      payload: { undoOperationId: "long" },
    });
    expect((await readRows("bea")).map(({ id }) => id)).toEqual(["three", "one", "two"]);
  } finally {
    store.close();
  }
});
