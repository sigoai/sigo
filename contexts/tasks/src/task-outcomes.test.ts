import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { createProjectsWorkspaceModule, WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it, onTestFinished } from "vitest";

import { createTasksWorkspaceModule } from "./server.ts";

async function workspace() {
  const store = openNodeSqliteStore(":memory:");
  onTestFinished(() => store.close());
  const kernel = new WorkspaceStoreKernel({
    store,
    verifyOutgoing: true,
    modules: [createTasksWorkspaceModule(), createProjectsWorkspaceModule()],
  });
  await kernel.applyRosterSnapshot({
    workspaceId: "ws-1",
    workspaceKey: "PAY",
    rosterVersion: 1,
    deletedAt: null,
    members: [
      { accountId: "ada", role: "owner", name: "Ada" },
      { accountId: "bea", role: "member", name: "Bea" },
    ],
  });
  const mutate = (type: string, payload: unknown) =>
    kernel.executeMutation({ accountId: "ada", mutationId: crypto.randomUUID(), type, payload });
  const projectId = crypto.randomUUID();
  const other = crypto.randomUUID();
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  await mutate("projects.create", { id: projectId, name: "Payments" });
  await mutate("projects.create", { id: other, name: "Shipping" });
  await mutate("projects.addOutcome", { projectId, id: first, sentence: "Receipts arrive" });
  await mutate("projects.addOutcome", { projectId, id: second, sentence: "Refunds work" });
  return { mutate, kernel, projectId, other, first, second };
}

it("moves a Task between outcomes and clears it without changing the Assignee or status", async () => {
  const { mutate, projectId, first, second } = await workspace();
  const fields = {
    id: "root",
    projectId,
    statusId: "status_in_review",
    assignee: { kind: "member", accountId: "bea" },
  };
  const created = await mutate("tasks.create", { ...fields, title: "Check", outcomeId: first });
  expect(created.result).toMatchObject({ task: { ...fields, outcomeId: first } });
  for (const outcomeId of [second, null]) {
    const updated = await mutate("tasks.update", { id: "root", outcomeId });
    expect(updated.result).toMatchObject({ task: { ...fields, outcomeId } });
  }
});

it("rejects foreign outcomes and clears the old outcome when moving Project", async () => {
  const { mutate, projectId, other, first } = await workspace();
  await expect(
    mutate("tasks.create", { id: "wrong", title: "Wrong", projectId: other, outcomeId: first }),
  ).rejects.toThrow("active outcome");
  await mutate("tasks.create", { id: "root", title: "Check", projectId, outcomeId: first });
  await expect(
    mutate("tasks.update", { id: "root", projectId: other, outcomeId: first }),
  ).rejects.toThrow("active outcome");
  const moved = await mutate("tasks.update", { id: "root", projectId: other });
  expect(moved.result).toMatchObject({ task: { projectId: other, outcomeId: null } });
  await expect(mutate("tasks.update", { id: "root", outcomeId: first })).rejects.toThrow(
    "active outcome",
  );
});

it("projects the root outcome through the tree and rejects direct Sub-task assignments", async () => {
  const { mutate, kernel, projectId, first, second } = await workspace();
  await mutate("tasks.create", { id: "root", title: "Check", projectId, outcomeId: first });
  const child = await mutate("tasks.create", { id: "child", title: "One", parentTaskId: "root" });
  expect(child.result).toMatchObject({ task: { projectId, outcomeId: first } });
  await mutate("tasks.create", { id: "grandchild", title: "Two", parentTaskId: "child" });
  await expect(mutate("tasks.update", { id: "child", outcomeId: null })).rejects.toThrow(
    "parent's outcome",
  );
  await expect(
    mutate("tasks.create", {
      id: "wrong",
      title: "Wrong",
      parentTaskId: "child",
      outcomeId: first,
    }),
  ).rejects.toThrow("parent's outcome");
  const moved = await mutate("tasks.update", { id: "root", outcomeId: second });
  const delta = await kernel.pull({ accountId: "bea", sinceSeq: child.seq });
  expect(delta).toMatchObject({
    mode: "delta",
    changes: expect.arrayContaining(
      ["root", "child", "grandchild"].map((id) =>
        expect.objectContaining({
          seq: expect.any(Number),
          payload: expect.objectContaining({ id, projectId, outcomeId: second }),
        }),
      ),
    ),
  });
  expect(moved.result).toMatchObject({ task: { outcomeId: second } });
  const snapshot = await kernel.pull({ accountId: "bea", sinceSeq: 0 });
  expect(snapshot).toMatchObject({
    mode: "snapshot",
    collections: expect.arrayContaining([
      {
        collection: "tasks",
        items: ["root", "child", "grandchild"].map((id) =>
          expect.objectContaining({ id, projectId, outcomeId: second }),
        ),
      },
    ]),
  });
  expect(
    await kernel.query({
      accountId: "bea",
      type: "tasks.getContext",
      payload: { taskId: "grandchild" },
    }),
  ).toMatchObject({ task: { projectId, outcomeId: second } });
});

it("unsorts the whole tree atomically when an outcome is deleted", async () => {
  const { mutate, projectId, first, second } = await workspace();
  await mutate("tasks.create", { id: "root", title: "Check", projectId, outcomeId: first });
  await mutate("tasks.create", { id: "child", title: "One", parentTaskId: "root" });
  await mutate("tasks.create", { id: "other", title: "Other", projectId, outcomeId: second });
  const removed = await mutate("projects.deleteOutcome", { projectId, id: first });
  expect(removed.changes.filter(({ collection }) => collection === "tasks")).toMatchObject(
    ["root", "child"].map((id) => ({ payload: { id, projectId, outcomeId: null } })),
  );
  await expect(mutate("tasks.update", { id: "root", outcomeId: first })).rejects.toThrow(
    "active outcome",
  );
});

it("protects another member's outcome edit from batch creation Undo", async () => {
  const { mutate, kernel, projectId, first } = await workspace();
  const created = await mutate("tasks.createMany", {
    tasks: [{ id: "root", title: "Check", projectId }],
  });
  await kernel.executeMutation({
    accountId: "bea",
    mutationId: crypto.randomUUID(),
    type: "tasks.update",
    payload: { id: "root", outcomeId: first },
  });
  await expect(mutate("tasks.createMany", { undoOperationId: created.mutationId })).rejects.toThrow(
    "Could not undo.",
  );
  expect(
    await kernel.query({ accountId: "bea", type: "tasks.getContext", payload: { taskId: "root" } }),
  ).toMatchObject({ task: { projectId, outcomeId: first } });
});

it("restores the original placement on Board move Undo", async () => {
  const { mutate, projectId, other, first } = await workspace();
  await mutate("tasks.create", { id: "root", title: "Check", projectId, outcomeId: first });
  await mutate("tasks.create", { id: "child", title: "Child", parentTaskId: "root" });
  const moved = await mutate("tasks.boardMove", { positions: [{ id: "root", projectId: other }] });
  expect(moved.result).toMatchObject({ tasks: [{ projectId: other, outcomeId: null }] });
  const result = await mutate("tasks.boardMove", { undoOperationId: moved.mutationId });
  expect(result.result).toMatchObject({ tasks: [{ projectId, outcomeId: first }] });
  expect(result.changes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        entityId: "child",
        payload: expect.objectContaining({ projectId, outcomeId: first }),
      }),
    ]),
  );
});

it("rejects Board Undo after another member assigns an outcome in the new Project", async () => {
  const { mutate, kernel, projectId, other, first } = await workspace();
  const assigned = crypto.randomUUID();
  await mutate("projects.addOutcome", { projectId: other, id: assigned, sentence: "Labels print" });
  await mutate("tasks.create", { id: "root", title: "Check", projectId, outcomeId: first });
  const moved = await mutate("tasks.boardMove", { positions: [{ id: "root", projectId: other }] });
  await kernel.executeMutation({
    accountId: "bea",
    mutationId: crypto.randomUUID(),
    type: "tasks.update",
    payload: { id: "root", outcomeId: assigned },
  });
  await expect(mutate("tasks.boardMove", { undoOperationId: moved.mutationId })).rejects.toThrow(
    "moved",
  );
  expect(
    await kernel.query({ accountId: "bea", type: "tasks.getContext", payload: { taskId: "root" } }),
  ).toMatchObject({ task: { projectId: other, outcomeId: assigned } });
});
