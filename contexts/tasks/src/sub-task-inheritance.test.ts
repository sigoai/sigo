import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it } from "vitest";

import { CREATE_TASK_MUTATION, createTaskResultSchema } from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";

it("inherits the parent assignee and priority and preserves explicit values", async () => {
  const store = openNodeSqliteStore(":memory:");
  const kernel = new WorkspaceStoreKernel({
    verifyOutgoing: true,
    store,
    modules: [createTasksWorkspaceModule()],
  });
  try {
    await kernel.applyRosterSnapshot(
      {
        workspaceId: "ws-1",
        workspaceKey: "PAY",
        rosterVersion: 1,
        deletedAt: null,
        members: [
          { accountId: "owner-1", role: "owner", name: "Mei" },
          { accountId: "member-1", role: "member", name: "Leen" },
        ],
      },
      { init: true },
    );
    async function create(id: string, fields: Record<string, unknown>, accountId = "owner-1") {
      const ack = await kernel.executeMutation({
        accountId,
        mutationId: `create-${id}`,
        type: CREATE_TASK_MUTATION,
        payload: { id, title: id, ...fields },
      });
      return createTaskResultSchema.parse(ack.result).task;
    }

    await create("mine", {
      assignee: { kind: "member", accountId: "owner-1" },
      priority: "high",
      statusId: "status_in_review",
      dueDate: "2026-12-20",
    });
    expect(await create("my-child", { parentTaskId: "mine" })).toMatchObject({
      assignee: { kind: "member", accountId: "owner-1" },
      priority: "high",
      statusId: "status_planned",
      dueDate: null,
    });
    await create("theirs", {
      assignee: { kind: "member", accountId: "member-1" },
      priority: "medium",
    });
    expect(await create("first-other", { parentTaskId: "theirs" })).toMatchObject({
      assignee: { kind: "member", accountId: "member-1" },
      priority: "medium",
    });
    await create("second-other", { parentTaskId: "theirs" }, "member-1");
    expect(await create("mixed-siblings", { parentTaskId: "theirs" })).toMatchObject({
      assignee: { kind: "member", accountId: "member-1" },
    });
    await create("unanimous", {
      assignee: { kind: "member", accountId: "member-1" },
      priority: "low",
    });
    await create("unanimous-first", { parentTaskId: "unanimous" }, "member-1");
    expect(await create("unanimous-second", { parentTaskId: "unanimous" })).toMatchObject({
      assignee: { kind: "member", accountId: "member-1" },
      priority: "low",
    });
    expect(
      await create("explicit", { parentTaskId: "unanimous", assignee: null, priority: "none" }),
    ).toMatchObject({ assignee: null, priority: "none" });
  } finally {
    store.close();
  }
});
