import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it } from "vitest";

import { LIST_TASK_EVENTS_QUERY, listTaskEventsResultSchema, taskRowSchema } from "./contract.ts";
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

it("applies one selection label change and rejects an inverse if its last Task changed", async () => {
  const f = await fixture();
  try {
    await f.mutate("tasks.create", { id: "second", title: "Check checkout" });
    const operationId = crypto.randomUUID();
    const ack = await f.mutate(
      "tasks.updateMany",
      { ids: ["task", "second"], patch: { addLabelIds: ["refund"] }, undoable: true },
      "leen",
      operationId,
    );
    expect(ack.result).toMatchObject({
      labelChanges: [
        { id: "task", added: ["refund"], removed: [] },
        { id: "second", added: ["refund"], removed: [] },
      ],
    });
    await f.mutate("tasks.update", { id: "second", removeLabelIds: ["refund"] }, "mei");
    const before = await f.snapshot();
    await expect(f.undo(operationId)).rejects.toMatchObject({
      code: "CONFLICT",
      message: "Mei changed labels on PAY-2 after you did. Nothing was changed.",
    });
    expect(await f.snapshot()).toEqual(before);
  } finally {
    f.close();
  }
});

it("applies ordered selection edits and inline vocabulary in one write with exact Undo", async () => {
  const f = await fixture();
  try {
    await f.mutate("taskLabelGroups.edit", {
      kind: "create",
      id: "type",
      name: "Type",
      selection: "one",
    });
    for (const labelId of ["bug", "refund"]) {
      await f.mutate("taskLabelGroups.edit", { kind: "move", labelId, groupId: "type" });
    }
    await f.mutate("tasks.create", { id: "second", title: "Check checkout", labelIds: ["refund"] });
    const operationId = crypto.randomUUID();
    const ack = await f.mutate(
      "tasks.updateMany",
      {
        ids: ["task", "second"],
        patch: {},
        undoable: true,
        createLabels: [{ id: "checkout", name: "Checkout" }],
        labelEdits: [
          { addLabelIds: ["bug"] },
          { removeLabelIds: ["bug"] },
          { addLabelIds: ["checkout"] },
        ],
      },
      "leen",
      operationId,
    );
    expect(ack.result).toMatchObject({
      tasks: [
        { id: "task", labelIds: ["checkout"] },
        { id: "second", labelIds: ["checkout"] },
      ],
    });
    const undone = await f.undo(operationId);
    expect(undone.result).toMatchObject({
      tasks: expect.arrayContaining([
        expect.objectContaining({ id: "task", labelIds: ["alias", "bug"] }),
        expect.objectContaining({ id: "second", labelIds: ["refund"] }),
      ]),
    });
    expect(
      (await f.snapshot()).collections?.find(({ collection }) => collection === "task_labels")
        ?.items,
    ).toContainEqual(expect.objectContaining({ id: "checkout" }));
  } finally {
    f.close();
  }
});

it("rolls back every Task and inline label when a later Task would exceed 20 labels", async () => {
  const f = await fixture();
  try {
    const labels = Array.from({ length: 20 }, (_, index) => "label-" + String(index));
    for (const id of labels) await f.mutate("taskLabels.create", { id, name: id });
    await f.mutate("tasks.create", { id: "full", title: "Full", labelIds: labels });
    const before = await f.snapshot();
    await expect(
      f.mutate("tasks.updateMany", {
        ids: ["task", "full"],
        patch: { addLabelIds: ["new"] },
        createLabels: [{ id: "new", name: "New" }],
        undoable: true,
      }),
    ).rejects.toMatchObject({
      code: "INVALID_MUTATION",
      message: "PAY-2 would exceed 20 labels. Nothing was changed.",
    });
    expect(await f.snapshot()).toEqual(before);
    await expect(
      f.mutate("tasks.updateMany", {
        ids: Array.from({ length: 501 }, (_, index) => "task-" + String(index)),
        patch: { addLabelIds: ["bug"] },
        undoable: true,
      }),
    ).rejects.toMatchObject({
      code: "INVALID_MUTATION",
      message: "You can update up to 500 Tasks at once.",
    });
    expect(await f.snapshot()).toEqual(before);
  } finally {
    f.close();
  }
});

it("accepts all 500 selected Tasks in one label batch", async () => {
  const f = await fixture();
  try {
    const ids = Array.from({ length: 500 }, (_, index) => "selected-" + String(index));
    for (let offset = 0; offset < ids.length; offset += 50) {
      await f.mutate("tasks.createMany", {
        tasks: ids.slice(offset, offset + 50).map((id) => ({ id, title: id })),
      });
    }
    const operationId = crypto.randomUUID();
    const ack = await f.mutate(
      "tasks.updateMany",
      {
        ids,
        patch: { addLabelIds: ["bug"] },
        undoable: true,
      },
      "leen",
      operationId,
    );
    expect(ack.changes.filter(({ collection }) => collection === "tasks")).toHaveLength(500);
    const inverse = await f.undo(operationId);
    expect(inverse.changes.filter(({ collection }) => collection === "tasks")).toHaveLength(500);
  } finally {
    f.close();
  }
});

it("reports stale deleted labels from ordered selection edits and undoes only assignments that were saved", async () => {
  const f = await fixture();
  try {
    await f.mutate("tasks.create", { id: "second", title: "Check checkout" });
    await f.mutate("taskLabels.delete", { id: "safari" }, "mei");
    const operationId = crypto.randomUUID();
    const ack = await f.mutate(
      "tasks.updateMany",
      {
        ids: ["task", "second"],
        patch: {},
        undoable: true,
        labelEdits: [
          { addLabelIds: ["safari", "refund"] },
          { removeLabelIds: ["bug"] },
          { addLabelIds: ["safari"] },
        ],
      },
      "leen",
      operationId,
    );
    expect(ack.result).toMatchObject({
      tasks: [{ labelIds: ["refund"] }, { labelIds: ["refund"] }],
      skippedLabels: [
        { taskId: "task", taskIdentifier: "PAY-1", labelName: "Safari", deletedByName: "Mei" },
        { taskId: "second", taskIdentifier: "PAY-2", labelName: "Safari", deletedByName: "Mei" },
      ],
      labelChanges: [
        { id: "task", added: ["refund"], removed: ["alias", "bug"] },
        { id: "second", added: ["refund"], removed: [] },
      ],
    });
    const undo = await f.undo(operationId);
    expect(undo.result).toMatchObject({
      tasks: expect.arrayContaining([
        expect.objectContaining({ id: "task", labelIds: ["alias", "bug"] }),
        expect.objectContaining({ id: "second", labelIds: [] }),
      ]),
    });
  } finally {
    f.close();
  }
});
