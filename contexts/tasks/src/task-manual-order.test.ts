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
  DELETE_TASK_MUTATION,
  RESTORE_TASK_MUTATION,
} from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";
import { TASKS_DO_MIGRATIONS } from "./server/migrations.ts";

it("places every new Task before the Workspace's existing Tasks", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    const kernel = new WorkspaceStoreKernel({
      verifyOutgoing: true,
      store,
      modules: [createTasksWorkspaceModule()],
    });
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

it("rejects stale Board Undo after ABA edits and Task restoration", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    const kernel = new WorkspaceStoreKernel({
      verifyOutgoing: true,
      store,
      modules: [createTasksWorkspaceModule()],
    });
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
    const mutate = (type: string, mutationId: string, payload: unknown, accountId = "ada") =>
      kernel.executeMutation({ accountId, mutationId, type, payload });
    await mutate(CREATE_TASK_MUTATION, "create", { id: "task", title: "Task" });
    await mutate(MOVE_TASK_BOARD_MUTATION, "assigned", {
      positions: [{ id: "task", assignee: { kind: "member", accountId: "bea" } }],
    });
    await mutate(
      UPDATE_TASK_MUTATION,
      "reassign",
      { id: "task", assignee: { kind: "member", accountId: "ada" } },
      "bea",
    );
    await mutate(
      UPDATE_TASK_MUTATION,
      "return",
      { id: "task", assignee: { kind: "member", accountId: "bea" } },
      "bea",
    );
    await expect(
      mutate(MOVE_TASK_BOARD_MUTATION, "undo-assigned", { undoOperationId: "assigned" }),
    ).rejects.toThrow("since this operation");
    await mutate(MANUAL_ORDER_TASKS_MUTATION, "manual", {
      positions: [{ id: "task", manualOrderKey: "zV" }],
    });
    await mutate(DELETE_TASK_MUTATION, "delete", { id: "task", subtree: true });
    await mutate(RESTORE_TASK_MUTATION, "restore", { id: "task" });
    await expect(
      mutate(MANUAL_ORDER_TASKS_MUTATION, "undo-manual", { undoOperationId: "manual" }),
    ).rejects.toThrow("since this operation");
  } finally {
    store.close();
  }
});

it("rejects creation Undo after a pure Manual move, and rejects property edits on the Manual command", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    const kernel = new WorkspaceStoreKernel({
      verifyOutgoing: true,
      store,
      modules: [createTasksWorkspaceModule()],
    });
    await kernel.applyRosterSnapshot({
      workspaceId: "workspace",
      workspaceKey: "PAY",
      rosterVersion: 1,
      deletedAt: null,
      members: [{ accountId: "ada", role: "owner", name: "Ada" }],
    });
    const mutate = (type: string, mutationId: string, payload: unknown) =>
      kernel.executeMutation({ accountId: "ada", mutationId, type, payload });
    await mutate(CREATE_MANY_TASKS_MUTATION, "create-batch", {
      tasks: [{ id: "task", title: "Task" }],
    });
    await expect(
      mutate(MANUAL_ORDER_TASKS_MUTATION, "invalid", {
        positions: [{ id: "task", manualOrderKey: "zV", priority: "urgent" }],
      }),
    ).rejects.toThrow("Invalid Task move");
    await expect(
      mutate(MANUAL_ORDER_TASKS_MUTATION, "invalid-key", {
        positions: [{ id: "task", manualOrderKey: "a0" }],
      }),
    ).rejects.toThrow("Invalid Task move");
    await mutate(MANUAL_ORDER_TASKS_MUTATION, "manual", {
      positions: [{ id: "task", manualOrderKey: "zV" }],
    });
    await expect(
      mutate(CREATE_MANY_TASKS_MUTATION, "undo-create", { undoOperationId: "create-batch" }),
    ).rejects.toThrow(/moved/i);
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
    const kernel = new WorkspaceStoreKernel({
      verifyOutgoing: true,
      store,
      modules: [createTasksWorkspaceModule()],
    });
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
    const kernel = new WorkspaceStoreKernel({
      verifyOutgoing: true,
      store,
      modules: [createTasksWorkspaceModule()],
    });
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
      positions: [
        { id: "task", priority: "urgent", assignee: { kind: "member", accountId: "bea" } },
      ],
    });
    expect(dimensions.result).toMatchObject({
      tasks: [{ id: "task", priority: "urgent", assignee: { kind: "member", accountId: "bea" } }],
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
    const kernel = new WorkspaceStoreKernel({
      verifyOutgoing: true,
      store,
      modules: [createTasksWorkspaceModule()],
    });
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

it("replays a queued Manual move between its original neighbours after rebalance and undoes it", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    const kernel = new WorkspaceStoreKernel({
      verifyOutgoing: true,
      store,
      modules: [createTasksWorkspaceModule()],
    });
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
    const mutate = (accountId: string, mutationId: string, type: string, payload: unknown) =>
      kernel.executeMutation({ accountId, mutationId, type, payload });
    await mutate("ada", "create", CREATE_MANY_TASKS_MUTATION, {
      tasks: ["first", "last", "moving", "trigger"].map((id) => ({ id, title: id })),
    });
    await mutate("ada", "set-order", MANUAL_ORDER_TASKS_MUTATION, {
      positions: [
        { id: "first", manualOrderKey: "xV" },
        { id: "last", manualOrderKey: "yV" },
        { id: "moving", manualOrderKey: "aV" },
        { id: "trigger", manualOrderKey: "bV" },
      ],
    });
    const pending = {
      positions: [
        {
          id: "moving",
          manualOrderKey: "xkV",
          anchors: {
            before: { id: "first", manualOrderKey: "xV" },
            after: { id: "last", manualOrderKey: "yV" },
          },
        },
      ],
    };
    await mutate("bea", "rebalance", MANUAL_ORDER_TASKS_MUTATION, {
      positions: [{ id: "trigger", manualOrderKey: "z".repeat(65) }],
    });
    const order = async (accountId: string) => {
      const snapshot = await kernel.pull({ accountId, sinceSeq: 0 });
      if (snapshot.mode !== "snapshot") throw new Error("Expected snapshot");
      return taskRowSchema
        .array()
        .parse(snapshot.collections.find(({ collection }) => collection === "tasks")?.items)
        .sort(compareManualTaskOrder)
        .map(({ id }) => id);
    };
    expect(await order("bea")).toEqual(["moving", "first", "last", "trigger"]);
    await mutate("ada", "replay", MOVE_TASK_BOARD_MUTATION, pending);
    expect(await order("ada")).toEqual(["first", "moving", "last", "trigger"]);
    expect(await order("bea")).toEqual(await order("ada"));
    await mutate("ada", "undo-replay", MOVE_TASK_BOARD_MUTATION, { undoOperationId: "replay" });
    expect(await order("bea")).toEqual(["moving", "first", "last", "trigger"]);
  } finally {
    store.close();
  }
});

it("preserves predecessor ownership across consecutive Board Undos", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    const kernel = new WorkspaceStoreKernel({
      verifyOutgoing: true,
      store,
      modules: [createTasksWorkspaceModule()],
    });
    await kernel.applyRosterSnapshot({
      workspaceId: "workspace",
      workspaceKey: "PAY",
      rosterVersion: 1,
      deletedAt: null,
      members: [{ accountId: "ada", role: "owner", name: "Ada" }],
    });
    const mutate = (mutationId: string, type: string, payload: unknown) =>
      kernel.executeMutation({ accountId: "ada", mutationId, type, payload });
    await mutate("create", CREATE_TASK_MUTATION, { id: "task", title: "Task", priority: "low" });
    await mutate("one", MOVE_TASK_BOARD_MUTATION, {
      positions: [{ id: "task", priority: "medium", manualOrderKey: "xV" }],
    });
    await mutate("two", MOVE_TASK_BOARD_MUTATION, {
      positions: [{ id: "task", priority: "urgent", manualOrderKey: "zV" }],
    });
    expect(
      (await mutate("undo-two", MOVE_TASK_BOARD_MUTATION, { undoOperationId: "two" })).result,
    ).toMatchObject({ tasks: [{ priority: "medium", manualOrderKey: "xV" }] });
    expect(
      (await mutate("undo-one", MOVE_TASK_BOARD_MUTATION, { undoOperationId: "one" })).result,
    ).toMatchObject({ tasks: [{ priority: "low" }] });
  } finally {
    store.close();
  }
});

it("normalizes legacy trailing-zero keys without changing Task order", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    runNamespaceMigrations(store, [
      {
        ...TASKS_DO_MIGRATIONS,
        migrations: TASKS_DO_MIGRATIONS.migrations.filter(({ version }) => version <= 27),
      },
    ]);
    store.run(
      "INSERT INTO tasks (id, number, title, created_by, created_at, updated_at, manual_order_key) VALUES ('one', 1, 'One', 'ada', 1, 1, 'a'), ('two', 2, 'Two', 'ada', 1, 1, 'a0'), ('three', 3, 'Three', 'ada', 1, 1, 'a01')",
    );
    const kernel = new WorkspaceStoreKernel({
      verifyOutgoing: true,
      store,
      modules: [createTasksWorkspaceModule()],
    });
    await kernel.applyRosterSnapshot({
      workspaceId: "workspace",
      workspaceKey: "PAY",
      rosterVersion: 1,
      deletedAt: null,
      members: [{ accountId: "ada", role: "owner", name: "Ada" }],
    });
    const snapshot = await kernel.pull({ accountId: "ada", sinceSeq: 0 });
    if (snapshot.mode !== "snapshot") throw new Error("Expected snapshot");
    const tasks = taskRowSchema
      .array()
      .parse(snapshot.collections.find(({ collection }) => collection === "tasks")?.items)
      .sort(compareManualTaskOrder);
    expect(tasks.map(({ id }) => id)).toEqual(["one", "two", "three"]);
    expect(tasks.every(({ manualOrderKey }) => !manualOrderKey.endsWith("0"))).toBe(true);
  } finally {
    store.close();
  }
});
