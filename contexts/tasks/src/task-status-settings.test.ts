import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it } from "vitest";

import {
  CREATE_TASK_MUTATION,
  TASK_STATUSES_COLLECTION,
  WORKSPACE_TASK_STATUS_LIMIT_MESSAGE,
  createTaskStatusResultSchema,
  isCanonicalTaskStatus,
  leastUsedTaskStatusColor,
  moveTaskStatusResultSchema,
  resolveTaskStatus,
  taskStatusRowSchema,
  undoTaskStatusResultSchema,
  updateTaskStatusResultSchema,
  type TaskStatusRow,
} from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";

async function fixture() {
  const store = openNodeSqliteStore(":memory:");
  const kernel = new WorkspaceStoreKernel({
    verifyOutgoing: true,
    store,
    modules: [createTasksWorkspaceModule()],
    now: () => 1_800_000_000_000,
  });
  await kernel.applyRosterSnapshot({
    workspaceId: "payments",
    workspaceKey: "PAY",
    deletedAt: null,
    rosterVersion: 1,
    members: [
      { accountId: "owner", name: "Mei", role: "owner" },
      { accountId: "member", name: "Leen", role: "member" },
      { accountId: "guest", name: "Guest", role: "guest" },
    ],
  });
  const mutate = (
    type: string,
    payload: unknown,
    accountId = "member",
    mutationId: string = crypto.randomUUID(),
  ) => kernel.executeMutation({ type, payload, accountId, mutationId });
  const statuses = async (): Promise<TaskStatusRow[]> => {
    const snapshot = await kernel.pull({ accountId: "member", sinceSeq: 0 });
    if (snapshot.mode !== "snapshot") throw new Error("Expected snapshot");
    const items = snapshot.collections.find(
      ({ collection }) => collection === TASK_STATUSES_COLLECTION,
    )?.items;
    return taskStatusRowSchema.array().parse(items ?? []);
  };
  const live = async () => (await statuses()).filter(isCanonicalTaskStatus);
  const categoryOrder = async (category: TaskStatusRow["category"]) =>
    (await live())
      .filter((status) => status.category === category)
      .sort((a, b) => a.position - b.position)
      .map(({ name }) => name);
  const create = (id: string, name: string, category: TaskStatusRow["category"], extra = {}) =>
    mutate("taskStatuses.create", { id, name, category, ...extra });
  return { store, kernel, mutate, statuses, live, categoryOrder, create };
}

it("creates statuses with the least-used color and arbitrary names, and rejects bad colors", async () => {
  const f = await fixture();
  try {
    const created = createTaskStatusResultSchema.parse(
      (await f.create("staging", "Staging", "started")).result,
    );
    expect(created.status).toMatchObject({
      id: "staging",
      name: "Staging",
      nameKey: "staging",
      description: "",
      color: "label-orange",
      category: "started",
      position: 3,
      roles: [],
      mergedIntoId: null,
      deletedAt: null,
      createdBy: "member",
      updatedBy: "member",
    });
    const afterOne = await f.live();
    expect(leastUsedTaskStatusColor(afterOne)).toBe("label-teal");
    const unicode = createTaskStatusResultSchema.parse(
      (await f.create("review-cn", "  待  审核  ", "started", { color: "label-teal" })).result,
    );
    expect(unicode.status).toMatchObject({
      name: "待  审核",
      color: "label-teal",
      position: 4,
    });
    expect((await f.categoryOrder("started")).at(-1)).toBe("待  审核");
    await expect(
      f.create("bad-color", "Bad color", "started", { color: "#ff0000" }),
    ).rejects.toMatchObject({ code: "INVALID_MUTATION" });
    await expect(f.create("bad-category", "Bad category", "blocked")).rejects.toMatchObject({
      code: "INVALID_MUTATION",
    });
    await expect(f.create("long-name", "x".repeat(51), "started")).rejects.toMatchObject({
      code: "INVALID_MUTATION",
    });
    await expect(
      f.create("long-desc", "Long description", "started", { description: "x".repeat(256) }),
    ).rejects.toMatchObject({
      code: "INVALID_MUTATION",
      message: "A status description can have up to 255 characters.",
    });
  } finally {
    f.store.close();
  }
});

it("merges a same-name create into the live status without a duplicate", async () => {
  const f = await fixture();
  try {
    const first = createTaskStatusResultSchema.parse(
      (await f.create("qa", "QA", "started", { color: "label-green" })).result,
    );
    const merged = createTaskStatusResultSchema.parse(
      (
        await f.mutate(
          "taskStatuses.create",
          { id: "qa-alias", name: "  ｑａ ", category: "completed", color: "label-red" },
          "owner",
        )
      ).result,
    );
    expect(merged.status.id).toBe(first.status.id);
    expect(merged.status.color).toBe("label-green");
    const all = await f.statuses();
    expect(all.filter((status) => status.nameKey === "qa")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "qa", mergedIntoId: null }),
        expect.objectContaining({ id: "qa-alias", mergedIntoId: "qa" }),
      ]),
    );
    expect((await f.live()).filter((status) => status.nameKey === "qa")).toHaveLength(1);
    const byId = new Map(all.map((status) => [status.id, status]));
    expect(resolveTaskStatus("qa-alias", byId)?.id).toBe("qa");
  } finally {
    f.store.close();
  }
});

it("renames, describes, and recolors statuses while rejecting conflicts and category changes", async () => {
  const f = await fixture();
  try {
    await expect(
      f.mutate("taskStatuses.update", { id: "status_planned", name: "  BACKLOG  " }),
    ).rejects.toMatchObject({ code: "CONFLICT", message: "Backlog already exists." });
    await expect(
      f.mutate("taskStatuses.update", { id: "status_planned", color: "#00ff00" }),
    ).rejects.toMatchObject({ code: "INVALID_MUTATION" });
    await expect(
      f.mutate("taskStatuses.update", { id: "status_planned", description: "x".repeat(256) }),
    ).rejects.toMatchObject({
      code: "INVALID_MUTATION",
      message: "A status description can have up to 255 characters.",
    });
    await expect(
      f.mutate("taskStatuses.update", {
        id: "status_planned",
        name: "Planned",
        category: "started",
      }),
    ).rejects.toMatchObject({ code: "INVALID_MUTATION", message: "A status keeps its category." });

    const updated = updateTaskStatusResultSchema.parse(
      (
        await f.mutate("taskStatuses.update", {
          id: "status_planned",
          name: "  Ｎｅｘｔ  up  ",
          description: "Picked for this week.",
          color: "label-teal",
        })
      ).result,
    );
    expect(updated.status).toMatchObject({
      id: "status_planned",
      name: "Ｎｅｘｔ  up",
      nameKey: "next up",
      description: "Picked for this week.",
      color: "label-teal",
      category: "unstarted",
      updatedBy: "member",
    });
    await expect(
      f.mutate("taskStatuses.update", { id: "status_planned", color: "label-violet" }, "guest"),
    ).rejects.toMatchObject({ code: "GUEST_READ_ONLY" });
    await expect(f.mutate("taskStatuses.create", {}, "guest")).rejects.toMatchObject({
      code: "GUEST_READ_ONLY",
    });

    await f.mutate(CREATE_TASK_MUTATION, { id: "task-1", title: "Verify payments" });
    const before = (await f.statuses()).find((status) => status.id === "status_planned");
    expect(before?.roles).toEqual(["new_task"]);
  } finally {
    f.store.close();
  }
});

it("moves statuses within their category and keeps positions contiguous", async () => {
  const f = await fixture();
  try {
    await f.create("staging", "Staging", "started");
    expect(await f.categoryOrder("started")).toEqual([
      "In progress",
      "In review",
      "Changes requested",
      "Staging",
    ]);
    const moved = moveTaskStatusResultSchema.parse(
      (await f.mutate("taskStatuses.move", { id: "staging", position: 0 })).result,
    );
    expect(moved.status).toMatchObject({ id: "staging", position: 0 });
    expect(await f.categoryOrder("started")).toEqual([
      "Staging",
      "In progress",
      "In review",
      "Changes requested",
    ]);
    const positions = (await f.live())
      .filter((status) => status.category === "started")
      .map((status) => status.position)
      .sort((a, b) => a - b);
    expect(positions).toEqual([0, 1, 2, 3]);
    await expect(
      f.mutate("taskStatuses.move", { id: "staging", position: 9 }, "guest"),
    ).rejects.toMatchObject({ code: "GUEST_READ_ONLY" });
    await f.mutate("taskStatuses.update", { id: "status_changes_requested", position: 0 });
    expect(await f.categoryOrder("started")).toEqual([
      "Changes requested",
      "Staging",
      "In progress",
      "In review",
    ]);
    await expect(
      f.mutate("taskStatuses.update", { id: "staging", position: 1, category: "completed" }),
    ).rejects.toMatchObject({ code: "INVALID_MUTATION" });
  } finally {
    f.store.close();
  }
});

it("enforces the 50-status Workspace limit while allowing same-name merges", async () => {
  const f = await fixture();
  try {
    const initial = await f.live();
    for (let index = initial.length; index < 50; index += 1) {
      await f.create(`status-${String(index)}`, `Status ${String(index)}`, "backlog");
    }
    expect(await f.live()).toHaveLength(50);
    await expect(f.create("over-limit", "One too many", "backlog")).rejects.toMatchObject({
      code: "INVALID_MUTATION",
      message: WORKSPACE_TASK_STATUS_LIMIT_MESSAGE,
    });
    const merge = createTaskStatusResultSchema.parse(
      (await f.create("status-50-alias", "Status 49", "backlog")).result,
    );
    expect(merge.status.id).toBe("status-49");
    expect(await f.live()).toHaveLength(50);
    const updated = updateTaskStatusResultSchema.parse(
      (await f.mutate("taskStatuses.update", { id: "status-49", description: "Still editable" }))
        .result,
    );
    expect(updated.status.description).toBe("Still editable");
  } finally {
    f.store.close();
  }
});

it("undoes create, field edits, and reorder with guarded, idempotent operation IDs", async () => {
  const f = await fixture();
  try {
    const createdAck = await f.create("staging", "Staging", "started", {
      description: "Ready to ship.",
      color: "label-violet",
    });
    const createdOperation = createdAck.mutationId;
    const undoCreate = undoTaskStatusResultSchema.parse(
      (await f.mutate("taskStatuses.undo", { operationId: createdOperation })).result,
    );
    expect(undoCreate.deletedIds).toEqual(["staging"]);
    expect((await f.live()).some((status) => status.id === "staging")).toBe(false);
    await expect(
      f.mutate("taskStatuses.undo", { operationId: createdOperation }),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    await f.create("staging", "Staging", "started", {
      description: "Ready to ship.",
      color: "label-violet",
    });
    const beforeUpdate = (await f.live()).find((status) => status.id === "staging");
    const updateAck = await f.mutate("taskStatuses.update", {
      id: "staging",
      name: "Merged on staging",
      description: "Checked there before release.",
      color: "label-orange",
    });
    const updated = updateTaskStatusResultSchema.parse(updateAck.result).status;
    expect(updated.name).toBe("Merged on staging");
    await expect(
      f.mutate("taskStatuses.undo", { operationId: updateAck.mutationId }, "owner"),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const undoUpdateId = crypto.randomUUID();
    const undoUpdateAck = await f.mutate(
      "taskStatuses.undo",
      { operationId: updateAck.mutationId },
      "member",
      undoUpdateId,
    );
    const restored = undoTaskStatusResultSchema.parse(undoUpdateAck.result).statuses[0];
    expect(restored).toMatchObject({
      id: "staging",
      name: "Staging",
      description: "Ready to ship.",
      color: "label-violet",
    });
    expect(restored?.updatedAt).toBeGreaterThan(0);
    const repeated = await f.mutate(
      "taskStatuses.undo",
      { operationId: updateAck.mutationId },
      "member",
      undoUpdateId,
    );
    expect(repeated.deduplicated).toBe(true);
    await expect(
      f.mutate("taskStatuses.undo", { operationId: updateAck.mutationId }),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    const moveAck = await f.mutate("taskStatuses.move", { id: "staging", position: 0 });
    expect(await f.categoryOrder("started")).toEqual([
      "Staging",
      "In progress",
      "In review",
      "Changes requested",
    ]);
    const undoMove = undoTaskStatusResultSchema.parse(
      (await f.mutate("taskStatuses.undo", { operationId: moveAck.mutationId })).result,
    );
    expect(undoMove.statuses.map(({ position }) => position).sort((a, b) => a - b)).toEqual([
      0, 1, 2, 3,
    ]);
    expect(await f.categoryOrder("started")).toEqual([
      "In progress",
      "In review",
      "Changes requested",
      "Staging",
    ]);
    expect(beforeUpdate).toBeTruthy();

    const firstRename = await f.mutate("taskStatuses.update", {
      id: "staging",
      name: "QA",
    });
    await f.mutate("taskStatuses.update", { id: "status_in_review", name: "Staging" });
    await expect(
      f.mutate("taskStatuses.undo", { operationId: firstRename.mutationId }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "Another status is named Staging now. Nothing was changed.",
    });

    const moveToEdit = await f.mutate("taskStatuses.move", { id: "staging", position: 0 });
    await f.mutate("taskStatuses.update", { id: "staging", color: "label-green" });
    await expect(
      f.mutate("taskStatuses.undo", { operationId: moveToEdit.mutationId }),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    const moveThenAdd = await f.mutate("taskStatuses.move", { id: "staging", position: 0 });
    await f.create("another", "Another", "started");
    await expect(
      f.mutate("taskStatuses.undo", { operationId: moveThenAdd.mutationId }),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    const createForTask = await f.create("used", "Used by a Task", "started");
    await f.mutate(CREATE_TASK_MUTATION, {
      id: "task-using",
      title: "Uses new status",
      statusId: "used",
    });
    await expect(
      f.mutate("taskStatuses.undo", { operationId: createForTask.mutationId }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "A Task uses this status. Nothing was changed.",
    });
  } finally {
    f.store.close();
  }
});

it("refuses undo of status create when a deleted status or alias merges into it", async () => {
  const f = await fixture();
  try {
    const stagingCreated = await f.create("staging", "Staging", "started");
    await f.create("qa", "QA", "started");
    await f.mutate(CREATE_TASK_MUTATION, {
      id: "task-in-qa",
      title: "Stored in deleted QA",
      statusId: "qa",
    });
    const deleteAck = await f.mutate("taskStatuses.delete", {
      id: "qa",
      targetId: "staging",
    });
    const aliasAck = await f.mutate("taskStatuses.create", {
      id: "staging-again",
      name: "Staging",
      category: "started",
    });
    expect(aliasAck.result).toMatchObject({ status: { id: "staging" } });

    const before = await f.statuses();
    const beforeTasks = await f.kernel.pull({ accountId: "member", sinceSeq: 0 });
    await expect(
      f.mutate("taskStatuses.undo", { operationId: stagingCreated.mutationId }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "A status merges into this status. Nothing was changed.",
    });
    expect(await f.statuses()).toEqual(before);
    expect(await f.kernel.pull({ accountId: "member", sinceSeq: 0 })).toEqual(beforeTasks);
    expect(before.some((status) => status.id === "staging")).toBe(true);
    expect(before.some((status) => status.id === "qa" && status.deletedAt !== null)).toBe(true);
    expect(before.some((status) => status.id === "staging-again")).toBe(true);
    expect(deleteAck.result).toMatchObject({ status: { id: "qa", mergedIntoId: "staging" } });
  } finally {
    f.store.close();
  }
});

it("refuses undo of status create when another status was merged into it without a Task", async () => {
  const f = await fixture();
  try {
    const created = await f.create("qa-live", "QA", "started");
    await f.create("qa-alias", "  ｑａ ", "started");
    const before = await f.statuses();
    await expect(
      f.mutate("taskStatuses.undo", { operationId: created.mutationId }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await f.statuses()).toEqual(before);
    expect(before.some((status) => status.id === "qa-live")).toBe(true);
    expect(
      before.some((status) => status.id === "qa-alias" && status.mergedIntoId === "qa-live"),
    ).toBe(true);
  } finally {
    f.store.close();
  }
});
