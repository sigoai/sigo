import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it } from "vitest";

import {
  LIST_TASK_EVENTS_QUERY,
  resolveTaskLabels,
  taskLabelRowSchema,
  taskRowSchema,
} from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";

async function fixture() {
  const store = openNodeSqliteStore(":memory:");
  const kernel = new WorkspaceStoreKernel({
    verifyOutgoing: true,
    store,
    modules: [createTasksWorkspaceModule()],
  });
  await kernel.applyRosterSnapshot({
    workspaceId: "payments",
    workspaceKey: "PAY",
    deletedAt: null,
    rosterVersion: 1,
    members: [
      { accountId: "owner", name: "Owner", role: "owner" },
      { accountId: "member", name: "Member", role: "member" },
      { accountId: "guest", name: "Guest", role: "guest" },
    ],
  });
  const mutate = (
    type: string,
    payload: unknown,
    accountId = "member",
    mutationId: string = crypto.randomUUID(),
  ) => kernel.executeMutation({ type, payload, accountId, mutationId });
  const createLabel = (id: string, name: string) => mutate("taskLabels.create", { id, name });
  const createTask = (id: string, labelIds: string[]) =>
    mutate("tasks.create", { id, title: id, labelIds });
  const merge = (sourceId: string, targetId: string, actor?: string) =>
    mutate("taskLabels.merge", { sourceId, targetId }, actor);
  const undo = (sourceId: string, operationId: string, actor?: string) =>
    mutate("taskLabels.undoMerge", { sourceId, operationId }, actor);
  const snapshot = () => kernel.pull({ accountId: "member", sinceSeq: 0 });
  const events = (taskId: string) =>
    kernel.query({ accountId: "member", type: LIST_TASK_EVENTS_QUERY, payload: { taskId } });
  const tasks = async () =>
    taskRowSchema
      .array()
      .parse(
        (await snapshot()).collections?.find(({ collection }) => collection === "tasks")?.items,
      );
  const effective = async () => {
    const rows = taskLabelRowSchema
      .array()
      .parse(
        (await snapshot()).collections?.find(({ collection }) => collection === "task_labels")
          ?.items,
      );
    const labels = new Map(rows.map((label) => [label.id, label]));
    return Object.fromEntries(
      (await tasks()).map((task) => [
        task.id,
        resolveTaskLabels(task.labelIds, labels).map(({ id }) => id),
      ]),
    );
  };
  return {
    store,
    createTask,
    createLabel,
    mutate,
    merge,
    undo,
    events,
    snapshot,
    tasks,
    effective,
  };
}

it("merges and restores only vocabulary with exact prior raw assignments and a later target add", async () => {
  const f = await fixture();
  try {
    await f.createLabel("bugs", "Bugs");
    await f.createLabel("bug", "Bug");
    await f.createTask("source", ["bugs"]);
    await f.createTask("target", ["bug"]);
    await f.createTask("both", ["bugs", "bug"]);
    await f.createTask("new", []);
    const before = await f.tasks();
    const events = await f.events("source");
    const merged = await f.merge("bugs", "bug");
    expect(merged.result).toMatchObject({ taskCount: 3 });
    expect(merged.changes).toMatchObject([{ collection: "task_labels", entityId: "bugs" }]);
    expect(await f.tasks()).toEqual(before);
    expect(await f.effective()).toEqual({
      source: ["bug"],
      target: ["bug"],
      both: ["bug"],
      new: [],
    });
    await f.mutate("tasks.update", { id: "new", addLabelIds: ["bug"] });
    const beforeUndo = await f.tasks();
    const undone = await f.undo("bugs", merged.mutationId);
    expect(undone.changes).toMatchObject([{ collection: "task_labels", entityId: "bugs" }]);
    expect(await f.tasks()).toEqual(beforeUndo);
    expect(await f.events("source")).toEqual(events);
    expect(await f.effective()).toEqual({
      source: ["bugs"],
      target: ["bug"],
      both: ["bug", "bugs"],
      new: ["bug"],
    });
  } finally {
    f.store.close();
  }
});

it("keeps merge chains, checks ownership and active targets, and refuses a reused source name", async () => {
  const f = await fixture();
  try {
    await f.createLabel("a", "Bugs");
    await f.createLabel("b", "Bug");
    await f.createLabel("c", "Defect");
    await f.createTask("issue", ["a"]);
    await expect(f.merge("a", "b", "guest")).rejects.toMatchObject({ code: "GUEST_READ_ONLY" });
    await expect(f.merge("a", "a")).rejects.toMatchObject({ code: "CONFLICT" });
    const first = await f.merge("a", "b");
    await expect(f.merge("b", "a")).rejects.toMatchObject({ code: "CONFLICT" });
    const second = await f.merge("b", "c");
    expect(await f.effective()).toEqual({ issue: ["c"] });
    await expect(f.undo("b", second.mutationId, "owner")).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await f.undo("b", second.mutationId);
    expect(await f.effective()).toEqual({ issue: ["b"] });
    await expect(f.undo("b", second.mutationId)).rejects.toMatchObject({ code: "CONFLICT" });
    await f.createLabel("replacement", "BUGS");
    const before = await f.snapshot();
    await expect(f.undo("a", first.mutationId)).rejects.toMatchObject({
      code: "CONFLICT",
      message: "Another label is named Bugs now. Nothing was changed.",
    });
    expect(await f.snapshot()).toEqual(before);
  } finally {
    f.store.close();
  }
});

it("preserves multiple labels when a merge resolves into a one-per-Task group", async () => {
  const f = await fixture();
  try {
    await f.mutate("taskLabelGroups.edit", {
      kind: "starter",
      groupId: "type",
      labelIds: ["bug", "feature", "improvement"],
    });
    await f.createLabel("bugs", "Bugs");
    await f.createTask("issue", ["bugs", "feature"]);
    const before = await f.tasks();
    const merge = await f.merge("bugs", "bug");
    expect(await f.effective()).toEqual({ issue: ["bug", "feature"] });
    expect(await f.tasks()).toEqual(before);
    await f.undo("bugs", merge.mutationId);
    expect(await f.effective()).toEqual({ issue: ["bugs", "feature"] });
    expect(await f.tasks()).toEqual(before);
  } finally {
    f.store.close();
  }
});
