import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it } from "vitest";

import { LIST_TASK_EVENTS_QUERY, listTaskEventsResultSchema, taskRowSchema } from "./contract.ts";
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
      { accountId: "guest", name: "Guest", role: "guest" },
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
    labelIds: ["bug"],
  });
  // Releases before canonicalized writes could retain both original raw references.
  store.run(
    "INSERT INTO task_label_assignments (task_id, label_id) VALUES (?, ?)",
    "task",
    "alias",
  );
  const events = () =>
    kernel.query({ accountId: "leen", type: LIST_TASK_EVENTS_QUERY, payload: { taskId: "task" } });
  return { mutate, undo, update, snapshot, task, events, close: () => store.close() };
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

it("edits vocabulary without touching Tasks and rejects a rename to an existing name", async () => {
  const f = await fixture();
  try {
    await f.update({ removeLabelIds: ["bug"] });
    const beforeEvents = await f.events();
    expect(listTaskEventsResultSchema.parse(beforeEvents).events).toContainEqual(
      expect.objectContaining({
        kind: "labels_changed",
        payload: expect.objectContaining({ removedLabels: [{ id: "bug", name: "Bug" }] }),
      }),
    );
    const before = await f.task();
    await expect(
      f.mutate("taskLabels.update", { id: "refund", name: "  BUG " }, "mei"),
    ).rejects.toMatchObject({ code: "CONFLICT", message: "Bug already exists." });
    await expect(
      f.mutate("taskLabels.update", { id: "bug", name: "Defect" }, "guest"),
    ).rejects.toMatchObject({ code: "GUEST_READ_ONLY" });
    const ack = await f.mutate(
      "taskLabels.update",
      {
        id: "bug",
        name: "Defect",
        description: "A regression.",
        color: "label-red",
      },
      "mei",
    );
    expect(ack.changes).toHaveLength(1);
    expect(ack.changes[0]).toMatchObject({
      collection: "task_labels",
      payload: {
        name: "Defect",
        description: "A regression.",
        color: "label-red",
        updatedBy: "mei",
      },
    });
    expect(await f.task()).toEqual(before);
    expect(await f.events()).toEqual(beforeEvents);
    const color = await f.mutate("taskLabels.update", { id: "bug", color: "label-blue" });
    expect(color.changes[0]).toMatchObject({
      payload: { description: "A regression.", color: "label-blue" },
    });
    const created = await f.mutate("taskLabels.create", {
      id: "new",
      name: "New",
      color: "label-green",
    });
    expect(created.result).toMatchObject({ label: { id: "new", color: "label-green" } });
    const duplicate = await f.mutate(
      "taskLabels.create",
      { id: "racing", name: "NEW", color: "label-red" },
      "mei",
    );
    expect(duplicate.result).toMatchObject({ label: { id: "new", color: "label-green" } });
    await expect(f.mutate("taskLabels.update", { id: "bug", color: "#f00" })).rejects.toMatchObject(
      { code: "INVALID_MUTATION" },
    );
  } finally {
    f.close();
  }
});
