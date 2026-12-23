import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it } from "vitest";

import {
  CREATE_TASK_MUTATION,
  MOVE_TASK_STATUS_ROLE_MUTATION,
  TASK_STATUSES_COLLECTION,
  UNDO_TASK_STATUS_ROLE_MOVE_MUTATION,
  createTaskResultSchema,
  findTaskStatusByRole,
  isCanonicalTaskStatus,
  taskStatusRoleChangeResultSchema,
  taskStatusRowSchema,
  undoTaskStatusResultSchema,
  type TaskStatusRow,
} from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";

async function fixture() {
  const store = openNodeSqliteStore(":memory:");
  const kernel = new WorkspaceStoreKernel({
    verifyOutgoing: true,
    store,
    modules: [createTasksWorkspaceModule()],
    now: () => 1_800_000_000_000,
  });
  await kernel.applyRosterSnapshot({
    workspaceId: "payments",
    workspaceKey: "PAY",
    deletedAt: null,
    rosterVersion: 1,
    members: [
      { accountId: "owner", name: "Mei", role: "owner" },
      { accountId: "member", name: "Leen", role: "member" },
      { accountId: "guest", name: "Guest", role: "guest" },
    ],
  });
  const mutate = (
    type: string,
    payload: unknown,
    accountId = "member",
    mutationId: string = crypto.randomUUID(),
  ) => kernel.executeMutation({ type, payload, accountId, mutationId });
  const statuses = async (): Promise<TaskStatusRow[]> => {
    const snapshot = await kernel.pull({ accountId: "member", sinceSeq: 0 });
    if (snapshot.mode !== "snapshot") throw new Error("Expected snapshot");
    const items = snapshot.collections.find(
      ({ collection }) => collection === TASK_STATUSES_COLLECTION,
    )?.items;
    return taskStatusRowSchema.array().parse(items ?? []);
  };
  const live = async () => (await statuses()).filter(isCanonicalTaskStatus);
  const create = (id: string, name: string, category: TaskStatusRow["category"], extra = {}) =>
    mutate("taskStatuses.create", { id, name, category, ...extra });
  const rolesByStatus = (rows: readonly TaskStatusRow[]) =>
    Object.fromEntries(rows.map((status) => [status.id, status.roles]));
  return { store, kernel, mutate, statuses, live, create, rolesByStatus };
}

it("moves roles within allowed categories and rejects disallowed, deleted, merged, missing, unknown, and Guest targets", async () => {
  const f = await fixture();
  try {
    await f.create("next_up", "Next up", "unstarted", { color: "label-teal" });
    const moved = taskStatusRoleChangeResultSchema.parse(
      (
        await f.mutate(MOVE_TASK_STATUS_ROLE_MUTATION, {
          role: "new_task",
          statusId: "next_up",
        })
      ).result,
    );
    expect(moved).toMatchObject({ role: "new_task", statusId: "next_up" });
    expect(f.rolesByStatus(moved.statuses)).toEqual({
      status_planned: [],
      next_up: ["new_task"],
    });
    const pulled = await f.statuses();
    expect(f.rolesByStatus(pulled)).toMatchObject({
      status_planned: [],
      next_up: ["new_task"],
    });
    expect(pulled.find((status) => status.id === "next_up")).toMatchObject({
      updatedBy: "member",
      updatedAt: 1_800_000_000_000,
    });
    expect(pulled.find((status) => status.id === "status_planned")).toMatchObject({
      updatedBy: "member",
      updatedAt: 1_800_000_000_000,
    });

    await expect(
      f.mutate(MOVE_TASK_STATUS_ROLE_MUTATION, {
        role: "new_task",
        statusId: "status_in_progress",
      }),
    ).rejects.toMatchObject({
      code: "INVALID_MUTATION",
      message: "New Tasks can only start in a Backlog or Unstarted status.",
    });
    await expect(
      f.mutate(MOVE_TASK_STATUS_ROLE_MUTATION, { role: "boss", statusId: "next_up" }),
    ).rejects.toMatchObject({ code: "INVALID_MUTATION", message: "Unknown status role." });
    await expect(
      f.mutate(
        MOVE_TASK_STATUS_ROLE_MUTATION,
        { role: "review_requested", statusId: "status_in_progress" },
        "guest",
      ),
    ).rejects.toMatchObject({ code: "GUEST_READ_ONLY" });

    await f.create("gone", "Gone", "started");
    f.store.run("UPDATE task_statuses SET deleted_at = ? WHERE id = ?", 123, "gone");
    await expect(
      f.mutate(MOVE_TASK_STATUS_ROLE_MUTATION, {
        role: "work_started",
        statusId: "gone",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", message: "This status no longer exists." });
    f.store.run(
      "UPDATE task_statuses SET merged_into_id = ? WHERE id = ?",
      "status_in_review",
      "gone",
    );
    await expect(
      f.mutate(MOVE_TASK_STATUS_ROLE_MUTATION, {
        role: "work_started",
        statusId: "gone",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      f.mutate(MOVE_TASK_STATUS_ROLE_MUTATION, {
        role: "work_started",
        statusId: "missing",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(f.rolesByStatus(await f.live())).toMatchObject({
      next_up: ["new_task"],
      status_in_progress: ["work_started"],
    });
  } finally {
    f.store.close();
  }
});

it("assigns several roles to one status, routes new Tasks by role, and treats the same holder as a no-op", async () => {
  const f = await fixture();
  try {
    await f.create("doing", "Doing", "started", { color: "label-yellow" });
    for (const role of ["work_started", "review_requested", "changes_requested"] as const) {
      const moved = taskStatusRoleChangeResultSchema.parse(
        (await f.mutate(MOVE_TASK_STATUS_ROLE_MUTATION, { role, statusId: "doing" })).result,
      );
      expect(moved).toMatchObject({ role, statusId: "doing" });
    }
    const statuses = await f.statuses();
    expect(f.rolesByStatus(statuses)).toMatchObject({
      status_in_progress: [],
      status_in_review: [],
      status_changes_requested: [],
      doing: ["work_started", "review_requested", "changes_requested"],
    });
    for (const role of ["work_started", "review_requested", "changes_requested"] as const) {
      expect(findTaskStatusByRole(statuses, role)?.id).toBe("doing");
    }

    await f.create("next_up", "Next up", "unstarted");
    await f.mutate(MOVE_TASK_STATUS_ROLE_MUTATION, {
      role: "new_task",
      statusId: "next_up",
    });
    const created = createTaskResultSchema.parse(
      (
        await f.mutate(CREATE_TASK_MUTATION, {
          id: "task-role-default",
          title: "Follows the New Tasks role",
        })
      ).result,
    );
    expect(created.task.statusId).toBe("next_up");

    const before = await f.statuses();
    const noop = taskStatusRoleChangeResultSchema.parse(
      (
        await f.mutate(
          MOVE_TASK_STATUS_ROLE_MUTATION,
          { role: "new_task", statusId: "next_up" },
          "member",
          "noop-role-move",
        )
      ).result,
    );
    expect(noop).toMatchObject({ role: "new_task", statusId: "next_up" });
    expect(noop.statuses.map((status) => status.id)).toEqual(["next_up"]);
    expect(await f.statuses()).toEqual(before);
    await expect(
      f.mutate(UNDO_TASK_STATUS_ROLE_MOVE_MUTATION, { operationId: "noop-role-move" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  } finally {
    f.store.close();
  }
});

it("undoes a role move, restores both status rows, and keeps status field Undo independent", async () => {
  const f = await fixture();
  try {
    await f.create("next_up", "Next up", "unstarted");
    const updateAck = await f.mutate("taskStatuses.update", {
      id: "status_planned",
      name: "Planned later",
    });
    const moveAck = await f.mutate(MOVE_TASK_STATUS_ROLE_MUTATION, {
      role: "new_task",
      statusId: "next_up",
    });
    const undone = taskStatusRoleChangeResultSchema.parse(
      (
        await f.mutate(UNDO_TASK_STATUS_ROLE_MOVE_MUTATION, {
          operationId: moveAck.mutationId,
        })
      ).result,
    );
    expect(undone).toMatchObject({ role: "new_task", statusId: "status_planned" });
    expect(f.rolesByStatus(undone.statuses)).toEqual({
      status_planned: ["new_task"],
      next_up: [],
    });
    expect(f.rolesByStatus(await f.statuses())).toMatchObject({
      status_planned: ["new_task"],
      next_up: [],
    });
    await expect(
      f.mutate(UNDO_TASK_STATUS_ROLE_MOVE_MUTATION, { operationId: moveAck.mutationId }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      f.mutate(UNDO_TASK_STATUS_ROLE_MOVE_MUTATION, { operationId: moveAck.mutationId }, "owner"),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    const restoredField = undoTaskStatusResultSchema.parse(
      (
        await f.mutate("taskStatuses.undo", {
          operationId: updateAck.mutationId,
        })
      ).result,
    );
    expect(restoredField.statuses[0]).toMatchObject({
      id: "status_planned",
      name: "Planned",
      roles: ["new_task"],
    });

    await f.create("doing", "Doing", "started");
    const first = await f.mutate(MOVE_TASK_STATUS_ROLE_MUTATION, {
      role: "work_started",
      statusId: "doing",
    });
    await f.mutate(MOVE_TASK_STATUS_ROLE_MUTATION, {
      role: "review_requested",
      statusId: "doing",
    });
    await f.mutate(UNDO_TASK_STATUS_ROLE_MOVE_MUTATION, { operationId: first.mutationId });
    expect(f.rolesByStatus(await f.statuses())).toMatchObject({
      status_in_progress: ["work_started"],
      doing: ["review_requested"],
    });
  } finally {
    f.store.close();
  }
});

it("refuses role Undo after another mover with their name, and when the previous status was deleted", async () => {
  const f = await fixture();
  try {
    const memberMove = await f.mutate(MOVE_TASK_STATUS_ROLE_MUTATION, {
      role: "review_requested",
      statusId: "status_in_progress",
    });
    await f.mutate(
      MOVE_TASK_STATUS_ROLE_MUTATION,
      { role: "review_requested", statusId: "status_changes_requested" },
      "owner",
    );
    await expect(
      f.mutate(UNDO_TASK_STATUS_ROLE_MOVE_MUTATION, { operationId: memberMove.mutationId }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "Mei moved Review requests after you did. Nothing changed.",
    });
    expect(f.rolesByStatus(await f.live())).toMatchObject({
      status_in_review: [],
      status_changes_requested: ["review_requested", "changes_requested"],
    });

    await f.create("next_up", "Next up", "unstarted");
    const movedToNext = await f.mutate(MOVE_TASK_STATUS_ROLE_MUTATION, {
      role: "new_task",
      statusId: "next_up",
    });
    await expect(
      f.mutate(
        UNDO_TASK_STATUS_ROLE_MOVE_MUTATION,
        { operationId: movedToNext.mutationId },
        "owner",
      ),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "This status role change is no longer available to undo.",
    });
    f.store.run(
      "UPDATE task_statuses SET deleted_at = ?, merged_into_id = ? WHERE id = ?",
      456,
      "status_backlog",
      "status_planned",
    );
    await expect(
      f.mutate(UNDO_TASK_STATUS_ROLE_MOVE_MUTATION, { operationId: movedToNext.mutationId }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message: "The status Planned for New Tasks was deleted. Nothing changed.",
    });
    expect(f.rolesByStatus(await f.live())).toMatchObject({ next_up: ["new_task"] });
  } finally {
    f.store.close();
  }
});
