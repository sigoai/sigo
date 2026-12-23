import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { CREATE_PROJECT_MUTATION } from "@sigo/workspaces/contract";
import { createProjectsWorkspaceModule, WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it } from "vitest";

import {
  CREATE_TASK_MUTATION,
  TASK_COMPLETIONS_COLLECTION,
  UPDATE_TASK_MUTATION,
} from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";

it("lists completion history for the Project's current Tasks, including inherited membership", async () => {
  const store = openNodeSqliteStore(":memory:");
  let now = 100;
  const kernel = new WorkspaceStoreKernel({
    verifyOutgoing: true,
    store,
    now: () => now++,
    modules: [createProjectsWorkspaceModule(), createTasksWorkspaceModule()],
  });
  try {
    const accountId = "owner";
    await kernel.applyRosterSnapshot({
      workspaceId: "workspace",
      workspaceKey: "PAY",
      deletedAt: null,
      rosterVersion: 1,
      members: [{ accountId, name: "Mei", role: "owner" }],
    });
    const mutate = (type: string, payload: unknown) =>
      kernel.executeMutation({ accountId, mutationId: crypto.randomUUID(), type, payload });
    const projectId = "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9";
    const otherProjectId = "96d60b80-8982-4f6f-b867-16784ce7aa30";
    await mutate(CREATE_PROJECT_MUTATION, { id: projectId, name: "Payments" });
    await mutate(CREATE_PROJECT_MUTATION, { id: otherProjectId, name: "Other" });
    await mutate(CREATE_TASK_MUTATION, {
      id: "task-1",
      title: "Initially complete",
      projectId,
      statusId: "status_accepted",
    });
    await mutate(CREATE_TASK_MUTATION, {
      id: "task-2",
      title: "Child",
      parentTaskId: "task-1",
    });
    await mutate(CREATE_TASK_MUTATION, {
      id: "task-3",
      title: "Unrelated",
      projectId: otherProjectId,
      statusId: "status_accepted",
    });
    const completed = await mutate(UPDATE_TASK_MUTATION, {
      id: "task-2",
      statusId: "status_accepted",
    });
    expect(completed.changes).toContainEqual(
      expect.objectContaining({
        collection: TASK_COMPLETIONS_COLLECTION,
        op: "upsert",
        payload: expect.objectContaining({ taskId: "task-2", actorName: "Mei" }),
      }),
    );
    await mutate(UPDATE_TASK_MUTATION, { id: "task-2", statusId: "status_planned" });
    const events = () =>
      kernel.query({ accountId, type: "tasks.listProjectCompletions", payload: { projectId } });
    expect(await events()).toMatchObject({
      events: [
        { taskIdentifier: "PAY-2", actorName: "Mei", actorAccountId: accountId },
        { taskIdentifier: "PAY-1", actorName: "Mei", actorAccountId: accountId },
      ],
    });

    const snapshot = await kernel.pull({ accountId, sinceSeq: 0 });
    expect(snapshot).toMatchObject({
      collections: expect.arrayContaining([
        expect.objectContaining({
          collection: TASK_COMPLETIONS_COLLECTION,
          items: expect.arrayContaining([
            expect.objectContaining({ taskId: "task-1", actorName: "Mei" }),
            expect.objectContaining({ taskId: "task-2", actorName: "Mei" }),
            expect.objectContaining({ taskId: "task-3", actorName: "Mei" }),
          ]),
        }),
      ]),
    });

    await mutate(UPDATE_TASK_MUTATION, { id: "task-1", projectId: otherProjectId });
    expect(await events()).toEqual({ events: [] });
  } finally {
    store.close();
  }
});
