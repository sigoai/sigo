import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it } from "vitest";

import { taskRowSchema } from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";

async function openWorkspace() {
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
