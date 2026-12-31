import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { createProjectsWorkspaceModule, WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it } from "vitest";

import {
  CREATE_TASK_MUTATION,
  DEFAULT_TASK_STATUSES,
  MAX_CREATE_TASK_BATCH_SIZE,
  TASKS_COLLECTION,
  UPDATE_TASK_MUTATION,
  createTaskResultSchema,
  indexLiveTaskChildren,
  selectTaskDisposition,
  selectVisibleSubTasks,
  taskRowSchema,
  type CreateTaskInput,
} from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";

async function startTaskStore() {
  const store = openNodeSqliteStore(":memory:");
  const accountId = "owner";
  const kernel = new WorkspaceStoreKernel({
    verifyOutgoing: true,
    store,
    modules: [createProjectsWorkspaceModule(), createTasksWorkspaceModule()],
  });
  try {
    await kernel.applyRosterSnapshot({
      workspaceId: "workspace",
      workspaceKey: "PAY",
      deletedAt: null,
      rosterVersion: 1,
      members: [
        { accountId, name: "Mei", role: "owner" },
        { accountId: "other-member", name: "Leen", role: "member" },
      ],
    });
  } catch (error) {
    store.close();
    throw error;
  }
  const mutate = (
    type: string,
    payload: unknown,
    mutationId: string = crypto.randomUUID(),
    actor = accountId,
  ) => kernel.executeMutation({ accountId: actor, mutationId, type, payload });
  async function create(id: string, input: Partial<CreateTaskInput> = {}) {
    const ack = await mutate(CREATE_TASK_MUTATION, { id, title: id, ...input });
    return createTaskResultSchema.parse(ack.result).task;
  }
  async function tasks() {
    const snapshot = await kernel.pull({ accountId, sinceSeq: 0 });
    const items = snapshot.collections?.find(
      ({ collection }) => collection === TASKS_COLLECTION,
    )?.items;
    return taskRowSchema.array().parse(items);
  }
  return { store, mutate, create, tasks, close: () => store.close() };
}

it("updates up to 500 Tasks atomically with a uniform patch", async () => {
  const fixture = await startTaskStore();
  try {
    const task = await fixture.create("parent");
    const child = await fixture.create("child", { parentTaskId: task.id });
    const patch = { priority: "high", statusId: "status_in_progress" };
    const update = (ids: string[]) => fixture.mutate("tasks.updateMany", { ids, patch });
    await expect(update([task.id, "missing"])).rejects.toThrow("Task not found");
    await expect(update(Array.from({ length: 501 }, (_, index) => String(index)))).rejects.toThrow(
      "500 Tasks",
    );
    expect(await fixture.tasks()).toMatchObject([
      { id: task.id, priority: "none", statusId: "status_planned" },
      { id: child.id, priority: "none", statusId: "status_planned" },
    ]);
    await update([task.id, child.id]);
    expect(await fixture.tasks()).toMatchObject([patch, patch]);
  } finally {
    fixture.close();
  }
});

it("restores each status separately and refuses stale grouped Undo after a concurrent round trip", async () => {
  const fixture = await startTaskStore();
  try {
    const parent = await fixture.create("parent");
    const child = await fixture.create("complete", {
      parentTaskId: parent.id,
      statusId: "status_accepted",
    });
    const canceled = await fixture.create("canceled", {
      parentTaskId: parent.id,
      statusId: "status_duplicate",
    });
    const grandchild = await fixture.create("grandchild", {
      parentTaskId: child.id,
      statusId: "status_in_progress",
    });
    const sibling = await fixture.create("sibling", {
      parentTaskId: parent.id,
      statusId: "status_backlog",
    });
    const byId = async (id: string) => (await fixture.tasks()).find((task) => task.id === id);

    async function closeWithFollowUp() {
      const close = await fixture.mutate(UPDATE_TASK_MUTATION, {
        id: parent.id,
        statusId: "status_canceled",
      });
      expect((await byId(grandchild.id))?.statusId).toBe("status_in_progress");
      const followUp = await fixture.mutate("tasks.updateMany", {
        ids: [grandchild.id, sibling.id],
        patch: { statusId: "status_canceled" },
        closeDescendantsOf: { id: parent.id, operationId: close.mutationId },
      });
      expect((await byId(child.id))?.statusId).toBe("status_accepted");
      expect((await byId(canceled.id))?.statusId).toBe("status_duplicate");
      expect((await byId(grandchild.id))?.statusId).toBe("status_canceled");
      return {
        parent: { id: parent.id, operationId: close.mutationId },
        descendants: { ids: [grandchild.id, sibling.id], operationId: followUp.mutationId },
      };
    }

    const firstClose = await closeWithFollowUp();
    await fixture.mutate(UPDATE_TASK_MUTATION, { id: grandchild.id, title: "Edited title" });
    const undo = await fixture.mutate("tasks.undoDisposition", firstClose);
    expect(undo.changes).toHaveLength(3);
    expect((await byId(parent.id))?.statusId).toBe("status_planned");
    expect(await byId(grandchild.id)).toMatchObject({
      title: "Edited title",
      statusId: "status_in_progress",
    });
    expect((await byId(sibling.id))?.statusId).toBe("status_backlog");
    expect(
      (await fixture.mutate("tasks.undoDisposition", firstClose, undo.mutationId)).deduplicated,
    ).toBe(true);

    const secondClose = await closeWithFollowUp();
    await fixture.mutate(
      UPDATE_TASK_MUTATION,
      { id: grandchild.id, statusId: "status_planned" },
      crypto.randomUUID(),
      "other-member",
    );
    await fixture.mutate(
      UPDATE_TASK_MUTATION,
      { id: grandchild.id, statusId: "status_canceled" },
      crypto.randomUUID(),
      "other-member",
    );
    await expect(fixture.mutate("tasks.undoDisposition", secondClose)).rejects.toThrow(
      "A Task's status has changed",
    );
    expect((await byId(parent.id))?.statusId).toBe("status_canceled");
    expect((await byId(grandchild.id))?.statusId).toBe("status_canceled");
    expect((await byId(sibling.id))?.statusId).toBe("status_canceled");
  } finally {
    fixture.close();
  }
});

it("allows a 500-descendant follow-up and parent Undo, and refuses the follow-up at 501", async () => {
  const fixture = await startTaskStore();
  try {
    const parent = await fixture.create("parent");
    const ids = Array.from({ length: 500 }, (_, index) => `child-${String(index)}`);
    // Exercise the full follow-up and Undo paths without running ten unrelated create batches.
    const seedChildren = (first: number, last: number) => {
      fixture.store.run(
        `WITH RECURSIVE children(n) AS (SELECT CAST(? AS INTEGER) UNION ALL SELECT n + 1 FROM children WHERE n < ?)
         INSERT INTO tasks (id, number, title, parent_task_id, sub_task_order_key, manual_order_key, created_by, created_at, updated_at)
         SELECT 'child-' || n, n + 2, 'child-' || n, id, printf('%04d', n), printf('z%04d', n), created_by, created_at, updated_at
         FROM children CROSS JOIN tasks WHERE id = ?`,
        first,
        last,
        parent.id,
      );
    };
    seedChildren(0, ids.length - 1);
    async function closeParent() {
      const close = await fixture.mutate(UPDATE_TASK_MUTATION, {
        id: parent.id,
        statusId: "status_accepted",
      });
      return { id: parent.id, operationId: close.mutationId };
    }
    const finish = (closeDescendantsOf: Awaited<ReturnType<typeof closeParent>>) =>
      fixture.mutate("tasks.updateMany", {
        ids,
        patch: { statusId: "status_accepted" },
        closeDescendantsOf,
      });
    const firstClose = await closeParent();
    const followUp = await finish(firstClose);
    expect(
      (await fixture.tasks()).filter(({ statusId }) => statusId === "status_accepted"),
    ).toHaveLength(501);
    await fixture.mutate("tasks.undoDisposition", {
      parent: firstClose,
      descendants: { ids, operationId: followUp.mutationId },
    });
    expect(
      (await fixture.tasks()).filter(({ statusId }) => statusId === "status_planned"),
    ).toHaveLength(501);

    seedChildren(ids.length, ids.length);
    const secondClose = await closeParent();
    await expect(finish(secondClose)).rejects.toThrow("500 Tasks");
    expect(
      (await fixture.tasks())
        .filter(({ statusId }) => statusId === "status_accepted")
        .map(({ id }) => id),
    ).toEqual([parent.id]);
    await fixture.mutate("tasks.undoDisposition", { parent: secondClose });
    expect(
      (await fixture.tasks()).filter(({ statusId }) => statusId === "status_planned"),
    ).toHaveLength(502);
  } finally {
    fixture.close();
  }
});

it("prompts only when at least one descendant is completed and none are open at any depth", async () => {
  const fixture = await startTaskStore();
  try {
    const parent = await fixture.create("parent");
    const check = async () =>
      selectTaskDisposition(
        indexLiveTaskChildren(await fixture.tasks()),
        parent,
        DEFAULT_TASK_STATUSES,
        MAX_CREATE_TASK_BATCH_SIZE,
      );
    expect((await check()).canAccept).toBe(false);
    const child = await fixture.create("child", {
      parentTaskId: parent.id,
      statusId: "status_canceled",
    });
    expect((await check()).canAccept).toBe(false);
    await fixture.mutate(UPDATE_TASK_MUTATION, { id: child.id, statusId: "status_accepted" });
    expect((await check()).canAccept).toBe(true);
    const grandchild = await fixture.create("grandchild", { parentTaskId: child.id });
    const unfinished = await check();
    expect(unfinished.canAccept).toBe(false);
    expect(unfinished.openDescendants.map(({ id }) => id)).toEqual([grandchild.id]);
  } finally {
    fixture.close();
  }
});

it("shows open descendants of hidden closed rows, in order and without cycling", async () => {
  const fixture = await startTaskStore();
  try {
    const parent = await fixture.create("parent");
    const closed = await fixture.create("closed", {
      parentTaskId: parent.id,
      statusId: "status_accepted",
    });
    const open = await fixture.create("open", { parentTaskId: closed.id });
    const canceled = await fixture.create("canceled", {
      parentTaskId: closed.id,
      statusId: "status_canceled",
    });
    const sibling = await fixture.create("sibling", { parentTaskId: parent.id });
    const children = indexLiveTaskChildren([
      sibling,
      open,
      canceled,
      closed,
      { ...parent, parentTaskId: canceled.id },
    ]);
    expect(
      selectVisibleSubTasks(parent.id, children, new Set(), DEFAULT_TASK_STATUSES, true),
    ).toEqual({
      rows: [
        { row: open, depth: 0 },
        { row: sibling, depth: 0 },
      ],
      hidden: 2,
    });
  } finally {
    fixture.close();
  }
});

it("restores each bulk field and rejects the whole Undo after an ABA edit", async () => {
  const fixture = await startTaskStore();
  try {
    const first = await fixture.create("first", {
      priority: "low",
      assignee: { kind: "member", accountId: "owner" },
    });
    const second = await fixture.create("second", { statusId: "status_backlog" });
    const patch = {
      statusId: "status_in_progress",
      priority: "high",
      assignee: { kind: "member", accountId: "other-member" },
    };
    const update = () =>
      fixture.mutate("tasks.updateMany", {
        ids: [first.id, second.id],
        patch,
        undoable: true,
        via: "Codex",
      });
    const undo = (operationId: string, actor = "owner") =>
      fixture.mutate("tasks.undoBulk", { operationId }, crypto.randomUUID(), actor);
    const bulk = await update();
    await expect(undo(bulk.mutationId, "other-member")).rejects.toMatchObject({ code: "CONFLICT" });
    await fixture.mutate(UPDATE_TASK_MUTATION, { id: first.id, title: "New title", ...patch });
    await undo(bulk.mutationId);
    expect(await fixture.tasks()).toMatchObject([
      {
        id: first.id,
        title: "New title",
        priority: "low",
        assignee: { kind: "member", accountId: "owner" },
        statusId: "status_planned",
      },
      { id: second.id, priority: "none", assignee: null, statusId: "status_backlog" },
    ]);
    await expect(undo(bulk.mutationId)).rejects.toMatchObject({ code: "CONFLICT" });

    const next = await update();
    for (const priority of ["urgent", "high"]) {
      await fixture.mutate(
        UPDATE_TASK_MUTATION,
        { id: second.id, priority },
        crypto.randomUUID(),
        "other-member",
      );
    }
    await expect(undo(next.mutationId)).rejects.toThrow("Leen changed priority on PAY-2");
    expect(await fixture.tasks()).toMatchObject([patch, patch]);
  } finally {
    fixture.close();
  }
});
