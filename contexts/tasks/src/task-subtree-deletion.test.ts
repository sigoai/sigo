import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { afterEach, describe, expect, it } from "vitest";

import {
  CREATE_TASK_MUTATION,
  DELETE_TASK_MUTATION,
  GET_DELETED_TASK_INFO_QUERY,
  RESTORE_TASK_MUTATION,
  TASK_RESTORE_WINDOW_MS,
} from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";

const stores: ReturnType<typeof openNodeSqliteStore>[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

async function taskWorkspace() {
  const store = openNodeSqliteStore(":memory:");
  stores.push(store);
  let now = 1_700_000_000_000;
  let sequence = 0;
  const purged: string[] = [];
  const kernel = new WorkspaceStoreKernel({
    store,
    modules: [
      createTasksWorkspaceModule(),
      {
        name: "purge-observer",
        hooks: { onEntityPurged: (_ctx, event) => void purged.push(event.entityId) },
      },
    ],
    now: () => now,
    alarmScheduler: {
      setAlarm: async () => {},
      deleteAlarm: async () => {},
      getAlarm: async () => null,
    },
  });
  await kernel.applyRosterSnapshot(
    {
      workspaceId: "ws",
      workspaceKey: "PAY",
      rosterVersion: 1,
      deletedAt: null,
      members: [
        { accountId: "owner", name: "Ada", role: "owner" },
        { accountId: "member", name: "Mei", role: "member" },
        { accountId: "guest", name: "Bob", role: "guest" },
      ],
    },
    { init: true },
  );
  function mutate(type: string, payload: unknown, accountId = "owner") {
    return kernel.executeMutation({
      type,
      payload,
      accountId,
      mutationId: String(++sequence),
    });
  }
  return {
    mutate,
    create: (id: string, parentTaskId?: string) =>
      mutate(CREATE_TASK_MUTATION, { id, title: id, parentTaskId }),
    info: (taskId: string, accountId = "owner") =>
      kernel.query({ accountId, type: GET_DELETED_TASK_INFO_QUERY, payload: { taskId } }),
    purge: async () => {
      now += TASK_RESTORE_WINDOW_MS;
      await kernel.onAlarm();
    },
    purged,
  };
}

describe("subtree deletion", () => {
  it("requires explicit subtree support and restores exactly the Tasks deleted together", async () => {
    const h = await taskWorkspace();
    await h.create("root");
    const child = await h.create("child", "root");
    await h.create("nested", "child");
    await h.create("separate", "root");
    await h.mutate(DELETE_TASK_MUTATION, { id: "separate" }, "member");

    await expect(h.mutate(DELETE_TASK_MUTATION, { id: "root" })).rejects.toMatchObject({
      data: { reason: "task_subtree_delete_required" },
    });
    await expect(h.info("child")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      h.mutate(DELETE_TASK_MUTATION, { id: "root", subtree: true }, "guest"),
    ).rejects.toMatchObject({ code: "GUEST_READ_ONLY" });
    await expect(
      h.mutate(DELETE_TASK_MUTATION, { id: "root", subtree: true }),
    ).resolves.toMatchObject({ result: { deletedTaskIds: ["root", "child", "nested"] } });

    await expect(h.info("nested")).resolves.toMatchObject({
      deletedInfo: {
        canRestore: true,
        deletionRoot: { taskId: "root", identifier: "PAY-1", subTaskCount: 2 },
      },
    });
    await expect(h.info("nested", "member")).resolves.toMatchObject({
      deletedInfo: { canRestore: false },
    });
    await expect(h.mutate(RESTORE_TASK_MUTATION, { id: "nested" })).rejects.toMatchObject({
      data: { reason: "restore_deletion_root" },
    });
    await expect(h.mutate(RESTORE_TASK_MUTATION, { id: "root" })).resolves.toMatchObject({
      changes: expect.arrayContaining(
        child.changes.map((change) =>
          expect.objectContaining({
            entityId: change.entityId,
            payload: expect.objectContaining({ parentTaskId: "root" }),
          }),
        ),
      ),
    });
    await expect(h.info("separate")).resolves.toMatchObject({
      deletedInfo: { taskId: "separate", deletedBy: "member" },
    });
  });

  it("purges every Task and description in a batch and keeps the unrelated live Tasks", async () => {
    const h = await taskWorkspace();
    await h.create("root");
    await h.create("child", "root");
    await h.create("nested", "child");
    await h.create("live");
    await h.mutate(DELETE_TASK_MUTATION, { id: "root", subtree: true });

    await h.purge();
    expect(h.purged.toSorted()).toEqual(["child", "nested", "root"]);
    await expect(h.info("nested")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(h.create("new-child", "live")).resolves.toMatchObject({
      result: { task: { parentTaskId: "live" } },
    });
  });

  it("rejects an Undo when the root was since restored and deleted again", async () => {
    const h = await taskWorkspace();
    await h.create("root");
    const first = await h.mutate(DELETE_TASK_MUTATION, { id: "root", subtree: true });
    await h.mutate(RESTORE_TASK_MUTATION, { id: "root" });
    await h.mutate(DELETE_TASK_MUTATION, { id: "root", subtree: true });

    await expect(
      h.mutate(RESTORE_TASK_MUTATION, {
        id: "root",
        expectedDeleteMutationId: first.mutationId,
      }),
    ).rejects.toMatchObject({ data: { reason: "task_delete_undo_conflict" } });
    await expect(h.info("root")).resolves.toMatchObject({
      deletedInfo: { taskId: "root" },
    });
  });
});
