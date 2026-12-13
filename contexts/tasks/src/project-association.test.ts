import { openNodeSqliteStore } from "@sigo/sqlite-store";
import {
  CREATE_DOCUMENT_MUTATION,
  CREATE_PROJECT_MUTATION,
  DELETE_PROJECT_MUTATION,
  DOCUMENTS_COLLECTION,
  RESTORE_PROJECT_MUTATION,
  PROJECTS_COLLECTION,
  PROJECT_EVENTS_COLLECTION,
  UPDATE_PROJECT_MUTATION,
} from "@sigo/workspaces/contract";
import {
  WorkspaceStoreKernel,
  createProjectsWorkspaceModule,
  createWorkspaceDocumentsModule,
} from "@sigo/workspaces/server";
import { expect, it } from "vitest";

import {
  CREATE_TASK_MUTATION,
  DELETE_TASK_MUTATION,
  TASKS_COLLECTION,
  TASK_COMPLETIONS_COLLECTION,
  TASK_RESTORE_WINDOW_MS,
  UPDATE_TASK_MUTATION,
} from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";

const projectId = "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9";
const accountId = "owner";

async function createHarness() {
  const store = openNodeSqliteStore(":memory:");
  let now = 100;
  const kernel = new WorkspaceStoreKernel({
    store,
    now: () => now,
    modules: [
      createTasksWorkspaceModule(),
      createProjectsWorkspaceModule(),
      createWorkspaceDocumentsModule(),
    ],
  });
  await kernel.applyRosterSnapshot({
    workspaceId: "workspace",
    workspaceKey: "PAY",
    rosterVersion: 1,
    deletedAt: null,
    members: [{ accountId, role: "owner", name: "Ada" }],
  });

  let sequence = 0;
  return {
    store,
    kernel,
    advance: (ms = 100) => (now += ms),
    mutate: (type: string, payload: Record<string, unknown>) =>
      kernel.executeMutation({ accountId, mutationId: String(++sequence), type, payload }),
  };
}

it.each(["backlog", "planned", "paused"] as const)(
  "handles the first started Task in a %s Project in the Task transaction",
  async (status) => {
    const h = await createHarness();
    try {
      await h.mutate(CREATE_PROJECT_MUTATION, { id: projectId, name: "Payments", status });
      await h.mutate(CREATE_TASK_MUTATION, { id: "root", title: "Settle cards", projectId });
      const now = h.advance();
      const started = await h.mutate(UPDATE_TASK_MUTATION, {
        id: "root",
        statusId: "status_in_progress",
      });
      expect(started.changes).toContainEqual(
        expect.objectContaining({
          collection: TASKS_COLLECTION,
          payload: expect.objectContaining({ id: "root", statusId: "status_in_progress" }),
        }),
      );
      const projectChanges = started.changes.filter(
        ({ collection }) => collection !== TASKS_COLLECTION,
      );
      const expected =
        status === "paused"
          ? []
          : [
              {
                collection: PROJECTS_COLLECTION,
                payload: { id: projectId, status: "in_progress", startedAt: now, closedAt: null },
              },
              {
                collection: PROJECT_EVENTS_COLLECTION,
                payload: {
                  projectId,
                  kind: "status",
                  actorAccountId: null,
                  actorName: null,
                  fromValue: status,
                  toValue: "in_progress",
                },
              },
            ];
      expect(projectChanges).toMatchObject(expected);

      const completed = await h.mutate(UPDATE_TASK_MUTATION, {
        id: "root",
        statusId: "status_accepted",
      });
      expect(completed.changes.map(({ collection }) => collection)).toEqual([
        TASK_COMPLETIONS_COLLECTION,
        TASKS_COLLECTION,
      ]);

      const closedAt = h.advance();
      const canceled = await h.mutate(UPDATE_PROJECT_MUTATION, {
        id: projectId,
        status: "canceled",
      });
      expect(canceled.result).toMatchObject({ project: { status: "canceled", closedAt } });
      h.advance();
      const reopened = await h.mutate(UPDATE_PROJECT_MUTATION, {
        id: projectId,
        status: "planned",
      });
      expect(reopened.result).toMatchObject({
        project: { closedAt: null, startedAt: status === "paused" ? null : now },
      });
    } finally {
      h.store.close();
    }
  },
);

it("projects root membership through nested Tasks in mutation and snapshot results", async () => {
  const h = await createHarness();
  try {
    await h.mutate(CREATE_PROJECT_MUTATION, { id: projectId, name: "Payments" });
    await h.mutate(CREATE_TASK_MUTATION, { id: "root", title: "Settle cards" });
    await h.mutate(CREATE_TASK_MUTATION, {
      id: "child",
      title: "Check fees",
      parentTaskId: "root",
    });
    await h.mutate(CREATE_TASK_MUTATION, {
      id: "grandchild",
      title: "Check exchange rate",
      parentTaskId: "child",
    });

    await expect(h.mutate(UPDATE_TASK_MUTATION, { id: "child", projectId })).rejects.toThrow(
      "A sub-task follows its parent's Project.",
    );
    await expect(
      h.mutate(UPDATE_TASK_MUTATION, { id: "root", parentTaskId: "grandchild" }),
    ).rejects.toThrow("Task parent would create a cycle.");
    await expect(
      h.mutate(UPDATE_TASK_MUTATION, { id: "root", projectId: "missing" }),
    ).rejects.toThrow("Choose an active Project in this Workspace.");

    const assigned = await h.mutate(UPDATE_TASK_MUTATION, { id: "root", projectId });
    expect(assigned.changes).toHaveLength(3);
    for (const id of ["root", "child", "grandchild"]) {
      expect(assigned.changes).toContainEqual(
        expect.objectContaining({
          collection: TASKS_COLLECTION,
          payload: expect.objectContaining({ id, projectId }),
        }),
      );
    }
    expect(await h.kernel.pull({ accountId, sinceSeq: 0 })).toMatchObject({
      mode: "snapshot",
      collections: expect.arrayContaining([
        {
          collection: TASKS_COLLECTION,
          items: expect.arrayContaining([
            expect.objectContaining({ id: "child", projectId }),
            expect.objectContaining({ id: "grandchild", projectId }),
          ]),
        },
      ]),
    });
    const started = await h.mutate(UPDATE_TASK_MUTATION, {
      id: "grandchild",
      statusId: "status_in_progress",
    });
    expect(started.changes).toContainEqual(
      expect.objectContaining({
        collection: PROJECTS_COLLECTION,
        payload: expect.objectContaining({ id: projectId, status: "in_progress" }),
      }),
    );
  } finally {
    h.store.close();
  }
});

it("keeps Project membership when the parent Task is purged", async () => {
  const h = await createHarness();
  try {
    await h.mutate(CREATE_PROJECT_MUTATION, { id: projectId, name: "Payments" });
    await h.mutate(CREATE_TASK_MUTATION, { id: "root", title: "Settle cards", projectId });
    const started = await h.mutate(CREATE_TASK_MUTATION, {
      id: "child",
      title: "Check fees",
      parentTaskId: "root",
      statusId: "status_in_review",
    });
    expect(started.result).toMatchObject({ task: { id: "child", projectId } });
    expect(started.changes).toContainEqual(
      expect.objectContaining({
        collection: PROJECTS_COLLECTION,
        payload: expect.objectContaining({ id: projectId, status: "in_progress" }),
      }),
    );

    const deleted = await h.mutate(DELETE_TASK_MUTATION, { id: "root" });
    h.advance(TASK_RESTORE_WINDOW_MS);
    await h.kernel.onAlarm();

    expect(await h.kernel.pull({ accountId, sinceSeq: deleted.seq })).toMatchObject({
      mode: "delta",
      changes: [
        {
          collection: TASKS_COLLECTION,
          op: "upsert",
          payload: { id: "child", parentTaskId: null, projectId },
        },
      ],
    });
  } finally {
    h.store.close();
  }
});

it("keeps Task and Document links while a Project is deleted and clears them on purge", async () => {
  const h = await createHarness();
  const documentId = "a186be71-700c-4b1b-bfc2-d6dc5e21da7d";
  try {
    await h.mutate(CREATE_PROJECT_MUTATION, { id: projectId, name: "Payments" });
    await h.mutate(CREATE_TASK_MUTATION, { id: "root", title: "Settle cards", projectId });
    await h.mutate(CREATE_TASK_MUTATION, {
      id: "child",
      title: "Check fees",
      parentTaskId: "root",
    });
    await h.mutate(CREATE_DOCUMENT_MUTATION, { id: documentId, title: "Payment notes", projectId });

    const deleted = await h.mutate(DELETE_PROJECT_MUTATION, { id: projectId });
    expect(deleted.changes.map(({ collection }) => collection)).toEqual([
      PROJECTS_COLLECTION,
      PROJECT_EVENTS_COLLECTION,
    ]);
    await expect(
      h.mutate(CREATE_TASK_MUTATION, { id: "new-task", title: "New Task", projectId }),
    ).rejects.toThrow("Choose an active Project in this Workspace.");
    await expect(
      h.mutate(UPDATE_TASK_MUTATION, { id: "root", title: "Settle all cards" }),
    ).resolves.toMatchObject({ result: { task: { projectId } } });
    await h.mutate(RESTORE_PROJECT_MUTATION, { id: projectId });
    expect(await h.kernel.pull({ accountId, sinceSeq: 0 })).toMatchObject({
      mode: "snapshot",
      collections: expect.arrayContaining([
        {
          collection: TASKS_COLLECTION,
          items: expect.arrayContaining([
            expect.objectContaining({ id: "root", projectId }),
            expect.objectContaining({ id: "child", projectId }),
          ]),
        },
        {
          collection: DOCUMENTS_COLLECTION,
          items: [expect.objectContaining({ id: documentId, projectId })],
        },
      ]),
    });

    const deletedAgain = await h.mutate(DELETE_PROJECT_MUTATION, { id: projectId });
    h.advance(TASK_RESTORE_WINDOW_MS);
    await h.kernel.onAlarm();
    expect(await h.kernel.pull({ accountId, sinceSeq: deletedAgain.seq })).toMatchObject({
      mode: "delta",
      changes: expect.arrayContaining([
        expect.objectContaining({
          collection: TASKS_COLLECTION,
          payload: expect.objectContaining({ id: "root", projectId: null }),
        }),
        expect.objectContaining({
          collection: TASKS_COLLECTION,
          payload: expect.objectContaining({ id: "child", projectId: null }),
        }),
        expect.objectContaining({
          collection: DOCUMENTS_COLLECTION,
          payload: expect.objectContaining({ id: documentId, projectId: null }),
        }),
        expect.objectContaining({
          collection: PROJECTS_COLLECTION,
          entityId: projectId,
          op: "delete",
        }),
      ]),
    });
  } finally {
    h.store.close();
  }
});
