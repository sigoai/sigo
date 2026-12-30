import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it } from "vitest";

import {
  LIST_TASK_EVENTS_QUERY,
  SEARCH_TASK_LABELS_QUERY,
  resolveTaskLabels,
  taskLabelRowSchema,
  taskRowSchema,
} from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";

const WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

async function fixture() {
  let now = 1_800_000_000_000;
  const broadcasts: unknown[] = [];
  const store = openNodeSqliteStore(":memory:");
  const kernel = new WorkspaceStoreKernel({
    verifyOutgoing: true,
    store,
    modules: [createTasksWorkspaceModule()],
    now: () => now,
    onBroadcastChanges: (changes) => {
      broadcasts.push(...changes);
    },
  });
  await kernel.applyRosterSnapshot({
    workspaceId: "payments",
    workspaceKey: "PAY",
    deletedAt: null,
    rosterVersion: 1,
    members: [
      { accountId: "owner", name: "Mei", role: "owner" },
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
    alarm: () => kernel.onAlarm(),
    advance: (ms: number) => {
      now += ms;
    },
    broadcasts,
    events,
    searchLabels: (query: string) =>
      kernel.query({ accountId: "member", type: SEARCH_TASK_LABELS_QUERY, payload: query }),
    snapshot,
    tasks,
    effective,
  };
}

it("archives, deletes, and restores a label without rewriting Tasks or Activity", async () => {
  const f = await fixture();
  try {
    await f.createLabel("triage", "Triage");
    await f.createTask("issue", ["triage"]);
    const tasks = await f.tasks();
    const events = await f.events("issue");

    const archived = await f.mutate("taskLabels.archive", { id: "triage" });
    expect(archived.changes).toMatchObject([
      {
        collection: "task_labels",
        entityId: "triage",
        payload: { archivedAt: expect.any(Number) },
      },
    ]);
    const deleted = await f.mutate("taskLabels.delete", { id: "triage" });
    expect(deleted.changes).toMatchObject([
      { collection: "task_labels", entityId: "triage", payload: { deletedAt: expect.any(Number) } },
    ]);
    expect(deleted.result).toMatchObject({ taskCount: 1 });
    expect(await f.effective()).toEqual({ issue: [] });

    const restored = await f.mutate("taskLabels.undoLifecycle", {
      id: "triage",
      operationId: deleted.mutationId,
    });
    expect(restored.changes).toMatchObject([
      { collection: "task_labels", payload: { archivedAt: expect.any(Number), deletedAt: null } },
    ]);
    expect(await f.effective()).toEqual({ issue: ["triage"] });
    expect(await f.tasks()).toEqual(tasks);
    expect(await f.events("issue")).toEqual(events);
  } finally {
    f.store.close();
  }
});

it("purges the complete merge chain after 30 days even when the alarm is late", async () => {
  const f = await fixture();
  try {
    await f.createLabel("a", "Old triage");
    await f.createLabel("b", "Triage queue");
    await f.createLabel("c", "Triage");
    await f.createTask("issue", ["a", "c"]);
    await f.merge("a", "b");
    await f.merge("b", "c");
    const before = (await f.tasks())[0];
    const events = await f.events("issue");
    const deleted = await f.mutate("taskLabels.delete", { id: "c" });
    expect(deleted.result).toMatchObject({ taskCount: 1 });
    f.advance(WINDOW_MS - 1);
    await f.alarm();
    expect((await f.tasks())[0]?.labelIds).toEqual(["a", "c"]);
    f.advance(1);
    await expect(f.mutate("taskLabels.restore", { id: "c" })).rejects.toThrow(
      "The 30-day restore period has expired.",
    );
    f.advance(5_000);
    f.broadcasts.length = 0;
    await f.alarm();
    expect(f.broadcasts).toEqual(
      expect.arrayContaining(
        ["a", "b", "c"].map((entityId) =>
          expect.objectContaining({ collection: "task_labels", op: "delete", entityId }),
        ),
      ),
    );
    expect(f.broadcasts).toHaveLength(3);
    expect((await f.tasks())[0]).toEqual({ ...before, labelIds: [] });
    expect(await f.events("issue")).toEqual(events);
    expect(await f.effective()).toEqual({ issue: [] });
    expect(resolveTaskLabels(["a", "b", "c"], new Map())).toEqual([]);
    await expect(f.mutate("tasks.update", { id: "issue", addLabelIds: ["a"] })).rejects.toThrow(
      "This label is no longer available.",
    );
  } finally {
    f.store.close();
  }
});

it("acknowledges a skipped deleted alias without discarding valid edits", async () => {
  const f = await fixture();
  try {
    await f.createLabel("old", "Triage queue");
    await f.createLabel("triage", "Triage");
    await f.createLabel("checkout", "Checkout");
    await f.merge("old", "triage");
    await f.createTask("issue", []);
    await f.mutate("taskLabels.delete", { id: "triage" }, "owner");

    const result = await f.mutate("tasks.update", {
      id: "issue",
      title: "Saved offline title",
      addLabelIds: ["old", "checkout"],
    });
    const warning = {
      taskId: "issue",
      taskIdentifier: "PAY-1",
      labelId: "triage",
      labelName: "Triage",
      deletedByAccountId: "owner",
      deletedByName: "Mei",
    };
    expect(result.result).toMatchObject({
      task: { title: "Saved offline title", labelIds: ["checkout"] },
      skippedLabels: [warning],
    });

    const skippedOnly = await f.mutate("tasks.update", { id: "issue", addLabelIds: ["triage"] });
    expect(skippedOnly.changes).toEqual([]);
    expect(skippedOnly.result).toMatchObject({ skippedLabels: [warning] });

    const batch = await f.mutate("tasks.updateMany", {
      ids: ["issue"],
      patch: { priority: "high", addLabelIds: ["triage"] },
    });
    expect(batch.result).toMatchObject({
      tasks: [{ priority: "high", labelIds: ["checkout"] }],
      skippedLabels: [warning],
    });
    const created = await f.createTask("new", ["old", "checkout"]);
    expect(created.result).toMatchObject({
      task: { labelIds: ["checkout"] },
      skippedLabels: [{ ...warning, taskId: "new", taskIdentifier: "PAY-2" }],
    });
  } finally {
    f.store.close();
  }
});

it("guards Undo by actor and name, then restores a deleted label under a different name", async () => {
  const f = await fixture();
  try {
    await f.createLabel("triage", "Triage");
    await f.createTask("issue", ["triage"]);
    const deleted = await f.mutate("taskLabels.delete", { id: "triage" });
    const undo = () =>
      f.mutate("taskLabels.undoLifecycle", { id: "triage", operationId: deleted.mutationId });
    await expect(
      f.mutate(
        "taskLabels.undoLifecycle",
        { id: "triage", operationId: deleted.mutationId },
        "owner",
      ),
    ).rejects.toThrow("The label has changed.");
    await f.createLabel("new-triage", "Triage");
    await expect(undo()).rejects.toThrow("Another label is named Triage now. Nothing was changed.");
    await expect(f.mutate("taskLabels.restore", { id: "triage" })).rejects.toMatchObject({
      data: { nameConflict: true },
    });
    expect(await f.effective()).toEqual({ issue: [] });
    await f.mutate("taskLabels.restore", { id: "triage", name: "Old triage" });
    await expect(undo()).rejects.toThrow("The label has changed.");
    expect(await f.effective()).toEqual({ issue: ["triage"] });
  } finally {
    f.store.close();
  }
});

it("restores archived labels atomically when attaching them to an existing or new Task", async () => {
  const f = await fixture();
  try {
    await f.createLabel("triage", "Triage");
    await f.createLabel("refunds", "Refunds");
    await f.createTask("issue", []);
    await f.mutate("taskLabels.archive", { id: "triage" });
    await f.mutate("taskLabels.archive", { id: "refunds" });
    await expect(
      f.mutate("taskLabels.restore", { id: "triage", taskId: "missing" }),
    ).rejects.toThrow("Task not found.");
    const unchanged = (await f.snapshot()).collections?.find(
      ({ collection }) => collection === "task_labels",
    )?.items;
    expect(unchanged).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "triage", archivedAt: expect.any(Number) }),
      ]),
    );
    const attached = await f.mutate("taskLabels.restore", { id: "triage", taskId: "issue" });
    expect(attached.changes).toMatchObject([
      { collection: "task_labels", entityId: "triage" },
      { collection: "tasks", entityId: "issue", payload: { labelIds: ["triage"] } },
    ]);

    const created = await f.mutate("tasks.create", {
      id: "new",
      title: "New Task",
      labelIds: ["refunds"],
      restoreLabelIds: ["refunds"],
    });
    expect(created.changes).toMatchObject([
      { collection: "task_labels", entityId: "refunds", payload: { archivedAt: null } },
      { collection: "tasks", entityId: "new", payload: { labelIds: ["refunds"] } },
      { collection: "comment_followers", entityId: "task:new:member" },
    ]);
  } finally {
    f.store.close();
  }
});

it("counts archived labels against the Workspace restore limit", async () => {
  const f = await fixture();
  try {
    await f.createLabel("triage", "Triage");
    await f.mutate("taskLabels.delete", { id: "triage" });
    // Set up the limit directly. Creating one label at a time scans every existing label.
    f.store
      .run(`WITH RECURSIVE labels(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM labels WHERE n < 499)
      INSERT INTO task_labels (id, name, name_key, color, created_by, updated_by, created_at, updated_at)
      SELECT 'label-' || n, 'Label ' || n, 'label ' || n, color, created_by, updated_by, created_at, updated_at
      FROM labels CROSS JOIN task_labels WHERE id = 'triage'`);
    await f.mutate("taskLabels.archive", { id: "label-0" });
    await expect(f.mutate("taskLabels.restore", { id: "triage" })).rejects.toThrow(
      "This Workspace has 500 labels, the most it can have.",
    );
  } finally {
    f.store.close();
  }
});

it("undoes the original archive date and all picker assignments together", async () => {
  const f = await fixture();
  try {
    await f.createLabel("triage", "Triage");
    await f.createLabel("refunds", "Refunds");
    await f.createTask("issue", ["triage"]);
    const archive = await f.mutate("taskLabels.archive", { id: "triage" });
    const original = taskLabelRowSchema.parse(archive.changes[0]?.payload);
    const events = await f.events("issue");
    f.advance(1000);

    const restore = { id: "triage", taskId: "issue", labelOperationId: "picker" };
    await f.mutate("taskLabels.restore", restore, "member", "restore-triage");
    await f.mutate("taskLabels.restore", restore, "member", "restore-triage");
    expect(await f.events("issue")).toEqual(events);
    await f.mutate("tasks.update", {
      id: "issue",
      addLabelIds: ["refunds"],
      labelOperationId: "picker",
    });
    f.advance(1000);

    const undo = await f.mutate(
      "tasks.undoLabels",
      { operationId: "picker" },
      "member",
      "undo-picker",
    );
    expect(
      undo.changes.find(({ collection }) => collection === "task_labels")?.payload,
    ).toMatchObject({
      id: "triage",
      archivedAt: original.archivedAt,
    });
    expect((await f.tasks())[0]?.labelIds).toEqual(["triage"]);
    await expect(
      f.mutate("tasks.undoLabels", { operationId: "picker" }, "member", "undo-picker"),
    ).resolves.toMatchObject({ result: undo.result });
  } finally {
    f.store.close();
  }
});

it("refuses the whole picker Undo following a concurrent catalog edit", async () => {
  const f = await fixture();
  try {
    await f.createLabel("triage", "Triage");
    await f.createLabel("refunds", "Refunds");
    await f.createTask("issue", []);
    await f.mutate("taskLabels.archive", { id: "triage" });
    await f.mutate("taskLabels.restore", {
      id: "triage",
      taskId: "issue",
      labelOperationId: "picker",
    });
    await f.mutate("tasks.update", {
      id: "issue",
      addLabelIds: ["refunds"],
      labelOperationId: "picker",
    });
    await f.mutate("taskLabels.update", { id: "triage", description: "Edited by Mei" }, "owner");
    const before = await f.snapshot();

    await expect(f.mutate("tasks.undoLabels", { operationId: "picker" })).rejects.toThrow(
      "Mei changed Triage after you did. Nothing was changed.",
    );
    expect(await f.snapshot()).toEqual(before);
  } finally {
    f.store.close();
  }
});

it("refuses to rearchive a label after its previously unchanged assignment was removed", async () => {
  const f = await fixture();
  try {
    await f.createLabel("triage", "Triage");
    await f.createTask("issue", ["triage"]);
    await f.mutate("taskLabels.archive", { id: "triage" });
    await f.mutate("taskLabels.restore", {
      id: "triage",
      taskId: "issue",
      labelOperationId: "picker",
    });
    await f.mutate("tasks.update", { id: "issue", removeLabelIds: ["triage"] }, "owner");
    const before = await f.snapshot();
    await expect(f.mutate("tasks.undoLabels", { operationId: "picker" })).rejects.toThrow(
      "Mei changed labels on PAY-1 after you did. Nothing was changed.",
    );
    expect(await f.snapshot()).toEqual(before);
  } finally {
    f.store.close();
  }
});

it("finds active label names and retains group metadata without matching its name", async () => {
  const f = await fixture();
  try {
    await f.mutate("taskLabelGroups.edit", {
      kind: "create",
      id: "area",
      name: "Area",
      selection: "many",
    });
    await f.mutate("taskLabels.create", { id: "checkout", name: "Checkout", groupId: "area" });
    await f.mutate("taskLabels.create", { id: "checklists", name: "Checklists", groupId: "area" });
    await f.mutate("taskLabels.archive", { id: "checklists" });
    await expect(f.searchLabels("Area")).resolves.toEqual([]);
    await expect(f.searchLabels("check")).resolves.toMatchObject([
      { labelId: "checkout", name: "Checkout", groupName: "Area" },
    ]);
  } finally {
    f.store.close();
  }
});
