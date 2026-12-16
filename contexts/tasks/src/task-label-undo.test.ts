import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it } from "vitest";

import { taskRowSchema } from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";

async function fixture() {
  const store = openNodeSqliteStore(":memory:");
  const kernel = new WorkspaceStoreKernel({ store, modules: [createTasksWorkspaceModule()] });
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
  const mutate = (
    type: string,
    payload: unknown,
    accountId = "leen",
    mutationId = crypto.randomUUID(),
  ) => kernel.executeMutation({ type, payload, accountId, mutationId });
  const update = (patch: object, actor?: string) =>
    mutate("tasks.update", { id: "task", ...patch }, actor);
  const undo = (
    operationId: string,
    actor?: string,
    mutationId?: ReturnType<typeof crypto.randomUUID>,
  ) => mutate("tasks.undoLabels", { operationId }, actor, mutationId);
  const snapshot = () => kernel.pull({ accountId: "leen", sinceSeq: 0 });
  const task = async () => {
    const state = await snapshot();
    return taskRowSchema.parse(
      state.collections?.find(({ collection }) => collection === "tasks")?.items[0],
    );
  };
  for (const [id, name] of [
    ["bug", "Bug"],
    ["alias", "BUG"],
    ["refund", "Refund"],
    ["safari", "Safari"],
  ]) {
    await mutate("taskLabels.create", { id, name });
  }
  await mutate("tasks.create", {
    id: "task",
    title: "Verify payments",
    labelIds: ["bug", "alias"],
  });
  return { mutate, undo, update, snapshot, task, close: () => store.close() };
}

it("undoes a picker session with exact alias restoration and keeps independent edits and new vocabulary", async () => {
  const f = await fixture();
  try {
    await f.update({ removeLabelIds: ["bug"], labelOperationId: "picker" });
    await f.update({ addLabelIds: ["refund"], labelOperationId: "picker" });
    await f.mutate("taskLabels.create", {
      id: "checkout",
      name: "Checkout",
      taskId: "task",
      labelOperationId: "picker",
    });
    await f.update({ addLabelIds: ["safari"], title: "Updated payment title" }, "mei");
    await expect(f.undo("picker", "mei")).rejects.toMatchObject({ code: "CONFLICT" });
    const undoId = crypto.randomUUID();
    const ack = await f.undo("picker", "leen", undoId);
    expect(await f.task()).toMatchObject({
      labelIds: ["alias", "bug", "safari"],
      title: "Updated payment title",
    });
    expect(
      (await f.snapshot()).collections?.find(({ collection }) => collection === "task_labels")
        ?.items,
    ).toContainEqual(expect.objectContaining({ id: "checkout", name: "Checkout" }));
    expect(await f.undo("picker", "leen", undoId)).toEqual({ ...ack, deduplicated: true });
    await expect(f.undo("picker")).rejects.toMatchObject({ code: "CONFLICT" });
  } finally {
    f.close();
  }
});

it("rejects the entire inverse when a concurrent alias change comes and goes between toggles", async () => {
  const f = await fixture();
  try {
    await f.update({ removeLabelIds: ["bug"], labelOperationId: "picker" });
    await f.update({ addLabelIds: ["alias"] }, "mei");
    await f.update({ removeLabelIds: ["alias"] }, "mei");
    await f.update({ addLabelIds: ["bug", "refund"], labelOperationId: "picker" });
    const before = await f.snapshot();
    await expect(f.undo("picker")).rejects.toMatchObject({
      code: "CONFLICT",
      message: "Mei changed labels on PAY-1 after you did. Nothing was changed.",
    });
    expect(await f.snapshot()).toEqual(before);
    expect((await f.task()).labelIds).toEqual(["bug", "refund"]);
  } finally {
    f.close();
  }
});
