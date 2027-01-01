import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it, onTestFinished } from "vitest";

import {
  changeTaskRelationsResultSchema,
  formatTaskEventSummary,
  listTaskEventsResultSchema,
  taskRelationRowSchema,
  taskRowSchema,
  type TaskRelationKind,
} from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";

const DAY_MS = 86_400_000;

async function fixture(titles: readonly (string | { id: string; parentTaskId: string })[]) {
  const store = openNodeSqliteStore(":memory:");
  onTestFinished(() => store.close());
  let now = 1000;
  let mutation = 0;
  const kernel = new WorkspaceStoreKernel({
    store,
    verifyOutgoing: true,
    now: () => now,
    modules: [
      createTasksWorkspaceModule({
        resolveEnvironment: async () => ({ accountId: "ada", name: "Ada's MacBook" }),
      }),
    ],
  });
  await kernel.applyRosterSnapshot(
    {
      workspaceId: "ws",
      workspaceKey: "PAY",
      rosterVersion: 1,
      deletedAt: null,
      members: [
        { accountId: "ada", role: "owner", name: "Ada" },
        { accountId: "mei", role: "member", name: "Mei" },
        { accountId: "guest", role: "guest", name: "Guest" },
      ],
    },
    { init: true },
  );
  const mutate = (type: string, payload: object, accountId = "ada", mutationId?: string) => {
    mutation += 1;
    now += 1;
    return kernel.executeMutation({
      type,
      payload,
      mutationId: mutationId ?? `m${String(mutation)}`,
      accountId,
    });
  };
  for (const task of titles) {
    const input = typeof task === "string" ? { id: task } : task;
    await mutate("tasks.create", { ...input, title: input.id });
  }
  const change = async (payload: object, accountId?: string) =>
    changeTaskRelationsResultSchema.parse(
      (await mutate("tasks.changeRelations", payload, accountId)).result,
    );
  const collection = async (name: string) => {
    const pull = await kernel.pull({ accountId: "ada", sinceSeq: 0 });
    if (pull.mode !== "snapshot") throw new Error("Expected a snapshot");
    return pull.collections.find((entry) => entry.collection === name)?.items;
  };
  return {
    kernel,
    mutate,
    change,
    advance: (ms: number) => {
      now += ms;
    },
    relations: async () =>
      taskRelationRowSchema
        .array()
        .parse(await collection("task_relations"))
        .map(({ id }) => id),
    task: async (id: string) =>
      taskRowSchema
        .array()
        .parse(await collection("tasks"))
        .find((task) => task.id === id),
    lines: async (taskId: string) =>
      listTaskEventsResultSchema
        .parse(
          await kernel.query({ accountId: "ada", type: "tasks.listEvents", payload: { taskId } }),
        )
        .events.map((event) => formatTaskEventSummary(event)),
    start: (taskId: string) =>
      mutate("tasks.startWork", {
        taskId,
        environmentId: "mac",
        agentName: "Claude Code",
        startedAt: 1,
      }),
  };
}

const relate = (kind: TaskRelationKind, taskId: string, relatedTaskId: string) => ({
  kind,
  taskId,
  relatedTaskId,
});
const blocks = (taskId: string, relatedTaskId: string) =>
  relate("blocked_by", taskId, relatedTaskId);

it("sets relations once, tells both Tasks, and undoes them", async () => {
  const f = await fixture(["a", "b", "c"]);
  const add = [blocks("a", "b"), blocks("a", "c"), relate("related_to", "c", "b")];
  const first = await f.change({ add });
  expect(first.added.map(({ id }) => id)).toEqual([
    "blocked_by:a:b",
    "blocked_by:a:c",
    "related_to:b:c",
  ]);
  expect(first.added[0]).toMatchObject({ createdBy: "ada" });
  expect(await f.lines("a")).toEqual([
    "Ada created this Task",
    "Ada marked it as blocked by PAY-2 and PAY-3",
  ]);
  expect((await f.lines("c")).at(-1)).toBe("Ada marked it as blocking PAY-1 and related to PAY-2");

  expect(await f.change({ add: [relate("related_to", "b", "c")] })).toMatchObject({ added: [] });
  await expect(f.change({ undoOperationId: first.operationId }, "mei")).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  await f.change({ undoOperationId: first.operationId });
  expect(await f.relations()).toEqual([]);
  expect((await f.lines("a")).at(-1)).toBe("Ada marked it as no longer blocked by PAY-2 and PAY-3");
  await expect(f.change({ undoOperationId: first.operationId })).rejects.toMatchObject({
    code: "CONFLICT",
  });
});

it("undoes nothing once someone changed the relation again", async () => {
  const f = await fixture(["a", "b"]);
  const { operationId } = await f.change({ add: [blocks("a", "b")] });
  await f.change({ remove: [blocks("a", "b")] }, "mei");
  await f.change({ add: [blocks("a", "b")] }, "mei");
  await expect(f.change({ undoOperationId: operationId })).rejects.toMatchObject({
    code: "CONFLICT",
    message: expect.stringContaining("Nothing was changed"),
  });
  expect(await f.relations()).toEqual(["blocked_by:a:b"]);
});

it("refuses Guests, unknown, deleted and same Tasks, and an empty change", async () => {
  const f = await fixture(["a", "b"]);
  await expect(f.change({ add: [blocks("a", "b")] }, "guest")).rejects.toMatchObject({
    code: "GUEST_READ_ONLY",
  });
  for (const kind of ["blocked_by", "related_to", "duplicate_of"] as const)
    await expect(f.change({ add: [relate(kind, "a", "a")] })).rejects.toMatchObject({
      code: "INVALID_MUTATION",
    });
  await expect(f.change({ add: [blocks("a", "x")] })).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(f.change({})).rejects.toMatchObject({ code: "INVALID_MUTATION" });
  await f.mutate("tasks.delete", { id: "b" });
  await expect(f.change({ add: [blocks("a", "b")] })).rejects.toMatchObject({
    data: { reason: "task_deleted" },
  });
});

it("refuses a circle, also one that runs through a deleted Task, and changes nothing", async () => {
  const f = await fixture(["a", "b", "c"]);
  await f.change({ add: [blocks("a", "b"), blocks("b", "c")] });
  await expect(f.change({ add: [blocks("c", "a")] })).rejects.toMatchObject({
    code: "CONFLICT",
    message: "PAY-1 already waits for PAY-3, so PAY-3 cannot wait for it.",
    data: { reason: "task_relation_cycle" },
  });
  await f.mutate("tasks.delete", { id: "b" });
  await expect(f.change({ add: [blocks("c", "a")] })).rejects.toMatchObject({
    data: { reason: "task_relation_cycle" },
  });
  await f.mutate("tasks.restore", { id: "b" });
  // A change that turns the order around is one write.
  await f.change({ remove: [blocks("a", "b")], add: [blocks("b", "a")] });
  expect((await f.relations()).toSorted()).toEqual(["blocked_by:b:a", "blocked_by:b:c"]);
});

it("keeps relations out of one line of the tree, when set and when a Task moves", async () => {
  const f = await fixture([
    "root",
    { id: "child", parentTaskId: "root" },
    { id: "grandchild", parentTaskId: "child" },
    { id: "sibling", parentTaskId: "root" },
    "other",
  ]);
  for (const relation of [
    blocks("grandchild", "root"),
    blocks("root", "grandchild"),
    relate("related_to", "child", "grandchild"),
    relate("duplicate_of", "child", "root"),
  ])
    await expect(f.change({ add: [relation] })).rejects.toMatchObject({
      code: "CONFLICT",
      data: { reason: "task_relation_in_tree" },
    });
  await f.change({ add: [blocks("grandchild", "sibling"), blocks("other", "grandchild")] });

  await expect(
    f.mutate("tasks.move", { ids: ["child"], parentTaskId: "other" }),
  ).rejects.toMatchObject({
    message:
      "PAY-5 is blocked by PAY-3, so one cannot be part of the other. Remove that relation first.",
  });
  await expect(
    f.mutate("tasks.update", { id: "sibling", parentTaskId: "grandchild" }),
  ).rejects.toMatchObject({ data: { reason: "task_relation_in_tree" } });
  expect(await f.task("child")).toMatchObject({ parentTaskId: "root" });
  await f.mutate("tasks.move", { ids: ["sibling"], parentTaskId: "child" });
});

it("moves a duplicate to the status with that role, and back to where it was", async () => {
  const f = await fixture(["a", "b", "c"]);
  await f.mutate("tasks.update", { id: "a", statusId: "status_in_progress" });
  const status = async () => (await f.task("a"))?.statusId;
  const first = await f.change({ add: [relate("duplicate_of", "a", "b")] });
  expect(first.tasks).toMatchObject([{ id: "a", statusId: "status_duplicate" }]);
  expect((await f.lines("a")).slice(-2)).toEqual([
    "Ada marked it as a duplicate of PAY-2",
    "Ada moved from status_in_progress to status_duplicate",
  ]);
  expect((await f.lines("b")).at(-1)).toBe("Ada marked it as the original of PAY-1");

  // Another original replaces the first, and the way back stays.
  const second = await f.change({ add: [relate("duplicate_of", "a", "c")] }, "mei");
  expect(second).toMatchObject({
    added: [{ relatedTaskId: "c" }],
    removed: [{ relatedTaskId: "b" }],
  });
  await f.change({ undoOperationId: second.operationId }, "mei");
  expect(await f.relations()).toEqual(["duplicate_of:a:b"]);
  await f.change({ remove: [relate("duplicate_of", "a", "b")] });
  expect(await status()).toBe("status_in_progress");
});

it("follows the duplicate role, and leaves a status that someone chose since", async () => {
  const f = await fixture(["a", "b"]);
  await f.mutate("taskStatuses.moveRole", { role: "duplicate", statusId: "status_canceled" });
  const { operationId } = await f.change({ add: [relate("duplicate_of", "a", "b")] });
  expect(await f.task("a")).toMatchObject({ statusId: "status_canceled" });
  await f.mutate("tasks.update", { id: "a", statusId: "status_backlog" }, "mei");
  await f.change({ undoOperationId: operationId });
  expect(await f.task("a")).toMatchObject({ statusId: "status_backlog" });
  await expect(
    f.change({ add: [relate("duplicate_of", "a", "b"), relate("duplicate_of", "b", "a")] }),
  ).rejects.toMatchObject({ message: "PAY-1 is already a duplicate of PAY-2." });
});

it("starts work only when every blocker let go, and names the ones that hold", async () => {
  const f = await fixture([
    "root",
    { id: "a", parentTaskId: "root" },
    { id: "b", parentTaskId: "root" },
    "outside",
  ]);
  await f.change({ add: [blocks("a", "b"), blocks("a", "outside")] });
  await expect(f.start("a")).rejects.toMatchObject({
    code: "CONFLICT",
    message: "This Task is waiting on PAY-3 and PAY-4.",
    data: {
      reason: "task_blocked",
      blockers: [
        { taskId: "b", identifier: "PAY-3", title: "b" },
        { taskId: "outside", identifier: "PAY-4", title: "outside" },
      ],
    },
  });
  expect(await f.task("a")).toMatchObject({ statusId: "status_planned", assignee: null });
  await f.mutate("tasks.update", { id: "b", statusId: "status_in_review" });
  await f.mutate("tasks.update", { id: "outside", statusId: "status_in_review" });
  await expect(f.start("a")).rejects.toMatchObject({
    message: "This Task is waiting on PAY-4.",
  });
  await f.mutate("tasks.update", { id: "outside", statusId: "status_accepted" });
  await f.start("a");
  expect(await f.task("a")).toMatchObject({ work: { agentName: "Claude Code" } });
});

it("takes the relations of a Task away with its permanent deletion", async () => {
  const f = await fixture(["a", "b", "c"]);
  await f.change({ add: [blocks("a", "b"), blocks("b", "c"), blocks("a", "c")] });
  await f.mutate("tasks.delete", { id: "b" });
  const { seq } = await f.kernel.pull({ accountId: "ada", sinceSeq: 0 });
  f.advance(31 * DAY_MS);
  await f.kernel.onAlarm();
  const pull = await f.kernel.pull({ accountId: "ada", sinceSeq: seq });
  if (pull.mode !== "delta") throw new Error("Expected a delta");
  expect(
    pull.changes
      .filter(({ collection }) => collection === "task_relations")
      .map(({ op, entityId }) => `${op} ${entityId}`)
      .toSorted(),
  ).toEqual(["delete blocked_by:a:b", "delete blocked_by:b:c"]);
  expect(await f.relations()).toEqual(["blocked_by:a:c"]);
});

it("creates a parent, its sub-tasks, their labels and order in one write", async () => {
  const f = await fixture(["outside"]);
  await f.mutate("taskLabels.create", { id: "bug", name: "Bug" });
  const batch = {
    tasks: [
      { id: "parent", title: "Parent", labelIds: ["bug"] },
      { id: "one", title: "One", parentTaskId: "parent" },
      { id: "two", title: "Two", parentTaskId: "parent" },
      { id: "same", title: "Same", parentTaskId: "parent" },
    ],
    relations: [
      blocks("two", "one"),
      blocks("one", "outside"),
      relate("duplicate_of", "same", "outside"),
    ],
  };
  const created = await f.mutate("tasks.createMany", batch, "ada", "batch");
  expect(created.result).toMatchObject({
    tasks: [
      { task: { id: "parent", labelIds: ["bug"] } },
      { task: { id: "one" } },
      { task: { id: "two" } },
      { task: { id: "same", statusId: "status_duplicate" } },
    ],
    relations: [
      { id: "blocked_by:two:one" },
      { id: "blocked_by:one:outside" },
      { id: "duplicate_of:same:outside" },
    ],
  });
  expect((await f.mutate("tasks.createMany", batch, "ada", "batch")).deduplicated).toBe(true);

  await f.mutate("tasks.createMany", { undoOperationId: "batch" });
  expect(await f.task("one")).toBeUndefined();
});

it("refuses a batch as a whole when one relation is wrong or belongs to none of its Tasks", async () => {
  const f = await fixture(["x", "y"]);
  const tasks = [
    { id: "parent", title: "Parent" },
    { id: "one", title: "One", parentTaskId: "parent" },
  ];
  for (const relation of [
    blocks("x", "y"),
    relate("duplicate_of", "x", "one"),
    blocks("one", "parent"),
    blocks("one", "missing"),
  ])
    await expect(
      f.mutate("tasks.createMany", { tasks, relations: [relation] }),
    ).rejects.toBeInstanceOf(Error);
  expect(await f.task("parent")).toBeUndefined();
});

it("refuses a batch whose receipt would not fit in one row", async () => {
  const f = await fixture([]);
  const tasks = Array.from({ length: 4 }, (_, index) => ({
    id: `t${String(index)}`,
    title: "Long",
    descriptionSource: "markdown",
    descriptionMarkdown: "a".repeat(500_000),
  }));
  await expect(f.mutate("tasks.createMany", { tasks })).rejects.toMatchObject({
    code: "INVALID_MUTATION",
    message: expect.stringContaining("smaller parts"),
  });
  await f.mutate("tasks.createMany", { tasks: tasks.slice(0, 3) });
});

it("keeps a created batch once someone relates one of its Tasks", async () => {
  const f = await fixture(["outside"]);
  await f.mutate("tasks.createMany", { tasks: [{ id: "one", title: "One" }] }, "ada", "batch");
  await f.change({ add: [blocks("outside", "one")] }, "mei");
  await expect(f.mutate("tasks.createMany", { undoOperationId: "batch" })).rejects.toMatchObject({
    data: { reason: "task_create_batch_undo_conflict" },
  });
});
