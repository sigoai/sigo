import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it } from "vitest";

import { editTaskLabelGroupsResultSchema, taskRowSchema } from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";

async function openWorkspace() {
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
      { accountId: "leen", name: "Leen", role: "owner" },
      { accountId: "mei", name: "Mei", role: "member" },
    ],
  });
  const mutate = (type: string, payload: unknown, accountId = "leen") =>
    kernel.executeMutation({ type, payload, accountId, mutationId: crypto.randomUUID() });
  const group = (payload: unknown, actor?: string) =>
    mutate("taskLabelGroups.edit", payload, actor);
  const snapshot = () => kernel.pull({ accountId: "leen", sinceSeq: 0 });
  const task = async (id: string) => {
    const { collections } = await snapshot();
    const rows = collections?.find(({ collection }) => collection === "tasks")?.items ?? [];
    return rows.map((row) => taskRowSchema.parse(row)).find((row) => row.id === id);
  };
  return { mutate, group, snapshot, task, close: () => store.close() };
}

it("keeps the last effective single-select label on create and concurrent updates", async () => {
  const f = await openWorkspace();
  try {
    await f.group({
      kind: "starter",
      groupId: "type",
      labelIds: ["bug", "feature", "improvement"],
    });
    await f.mutate("taskLabels.create", { id: "feature-alias", name: "FEATURE" });
    await f.mutate("tasks.create", {
      id: "task",
      title: "Verify payments",
      labelIds: ["bug", "feature-alias"],
    });
    expect((await f.task("task"))?.labelIds).toEqual(["feature"]);
    const [bug, improvement] = await Promise.all([
      f.mutate("tasks.update", { id: "task", addLabelIds: ["bug"] }),
      f.mutate("tasks.update", { id: "task", addLabelIds: ["improvement"] }, "mei"),
    ]);
    expect((await f.task("task"))?.labelIds).toEqual([
      bug.seq > improvement.seq ? "bug" : "improvement",
    ]);
  } finally {
    f.close();
  }
});

it("leaves old assignments intact when settings change and refuses a partial group Undo", async () => {
  const f = await openWorkspace();
  try {
    await f.group({ kind: "create", id: "type", name: "Type", selection: "many" });
    await expect(
      f.group({ kind: "create", id: "duplicate", name: "ＴＹＰＥ", selection: "one" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await f.group({ kind: "create", id: "area", name: "Area", selection: "many" });
    for (const [id, name] of [
      ["bug", "Bug"],
      ["feature", "Feature"],
    ] as const) {
      await f.mutate("taskLabels.create", { id, name });
      await f.group({ kind: "move", labelId: id, groupId: "type" });
    }
    await f.mutate("tasks.create", {
      id: "task",
      title: "Verify payments",
      labelIds: ["bug", "feature"],
    });
    const original = await f.task("task");
    const selected = await f.group({ kind: "selection", id: "type", selection: "one" });
    expect(selected.result).toEqual({
      groupName: "Type",
      affectedTasks: 1,
      operationId: expect.any(String),
    });
    expect(await f.task("task")).toEqual(original);
    const remove = await f.group({ kind: "delete", id: "type" });
    expect(remove.result).toEqual({
      groupName: "Type",
      detachedLabels: 2,
      operationId: expect.any(String),
    });
    expect(await f.task("task")).toEqual(original);
    await f.group({ kind: "move", labelId: "bug", groupId: "area" }, "mei");
    await f.group({ kind: "move", labelId: "bug", groupId: null }, "mei");
    const state = await f.snapshot();
    const undo = {
      kind: "undo",
      operationId: editTaskLabelGroupsResultSchema.parse(remove.result).operationId,
    };
    await expect(f.group(undo)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await f.snapshot()).toEqual(state);
  } finally {
    f.close();
  }
});

it("restores a deleted group and keeps unrelated vocabulary edits", async () => {
  const f = await openWorkspace();
  try {
    await f.group({
      kind: "starter",
      groupId: "type",
      labelIds: ["bug", "feature", "improvement"],
    });
    const removal = await f.group({ kind: "delete", id: "type" });
    const result = editTaskLabelGroupsResultSchema.parse(removal.result);
    await f.mutate(
      "taskLabels.update",
      { id: "bug", description: "Confirmed broken behavior." },
      "mei",
    );
    await f.group({ kind: "undo", operationId: result.operationId });
    const collections = (await f.snapshot()).collections;
    expect(
      collections?.find(({ collection }) => collection === "task_label_groups")?.items,
    ).toEqual([{ id: "type", name: "Type", nameKey: "type", selection: "one" }]);
    expect(
      collections?.find(({ collection }) => collection === "task_labels")?.items,
    ).toContainEqual(
      expect.objectContaining({
        id: "bug",
        groupId: "type",
        description: "Confirmed broken behavior.",
      }),
    );
  } finally {
    f.close();
  }
});

it("keeps group IDs out of Task assignments and caps the group vocabulary", async () => {
  const f = await openWorkspace();
  try {
    expect(
      (await f.snapshot()).collections?.find(({ collection }) => collection === "task_labels")
        ?.items,
    ).toEqual([]);
    for (let index = 0; index < 50; index++) {
      await f.group({
        kind: "create",
        id: "group-" + index,
        name: "Group " + index,
        selection: "many",
      });
    }
    await expect(
      f.group({ kind: "create", id: "overflow", name: "Overflow", selection: "one" }),
    ).rejects.toMatchObject({
      code: "INVALID_MUTATION",
      message: "This Workspace can have up to 50 label groups.",
    });
    await expect(
      f.mutate("tasks.create", { id: "task", title: "Receipt", labelIds: ["group-0"] }),
    ).rejects.toMatchObject({ code: "INVALID_MUTATION" });
    await expect(
      f.group({
        kind: "create",
        id: "children",
        name: "Children",
        selection: "many",
        groupId: "group-0",
      }),
    ).rejects.toMatchObject({ code: "INVALID_MUTATION" });
  } finally {
    f.close();
  }
});
