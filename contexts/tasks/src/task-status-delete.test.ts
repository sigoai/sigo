import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { describe, expect, it } from "vitest";

import {
  CREATE_TASK_MUTATION,
  CREATE_TASK_STATUS_MUTATION,
  DELETE_TASK_STATUS_MUTATION,
  LIST_TASK_EVENTS_QUERY,
  MOVE_TASK_STATUS_ROLE_MUTATION,
  TASK_STATUSES_COLLECTION,
  TASKS_COLLECTION,
  UNDO_TASK_STATUS_DELETE_MUTATION,
  UPDATE_MANY_TASKS_MUTATION,
  UPDATE_TASK_MUTATION,
  createTaskResultSchema,
  deleteTaskStatusResultSchema,
  formatTaskEventSummary,
  listTaskEventsResultSchema,
  resolveTaskStatus,
  taskBatchUpdateResultSchema,
  taskRowSchema,
  taskStatusNameKey,
  taskStatusRowSchema,
  undoTaskStatusDeleteResultSchema,
  updateTaskResultSchema,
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
  const snapshot = () => kernel.pull({ accountId: "member", sinceSeq: 0 });
  const statuses = async (): Promise<TaskStatusRow[]> => {
    const pull = await snapshot();
    if (pull.mode !== "snapshot") throw new Error("Expected snapshot");
    return taskStatusRowSchema
      .array()
      .parse(
        pull.collections.find(({ collection }) => collection === TASK_STATUSES_COLLECTION)?.items ??
          [],
      );
  };
  const tasks = async () => {
    const pull = await snapshot();
    if (pull.mode !== "snapshot") throw new Error("Expected snapshot");
    return taskRowSchema
      .array()
      .parse(pull.collections.find(({ collection }) => collection === TASKS_COLLECTION)?.items);
  };
  const events = async (taskId: string) =>
    listTaskEventsResultSchema.parse(
      await kernel.query({
        accountId: "member",
        type: LIST_TASK_EVENTS_QUERY,
        payload: { taskId },
      }),
    ).events;
  const create = (id: string, name: string, category: TaskStatusRow["category"], extra = {}) =>
    mutate(CREATE_TASK_STATUS_MUTATION, {
      id,
      name,
      category,
      ...extra,
    });
  const del = (id: string, targetId?: string, actor = "member") =>
    mutate(DELETE_TASK_STATUS_MUTATION, { id, ...(targetId && { targetId }) }, actor);
  const undoDelete = (operationId: string, actor = "member") =>
    mutate(UNDO_TASK_STATUS_DELETE_MUTATION, { operationId }, actor);
  const createTask = (id: string, statusId?: string, title = id) =>
    mutate(CREATE_TASK_MUTATION, {
      id,
      title,
      ...(statusId && { statusId }),
    });
  return {
    store,
    kernel,
    mutate,
    snapshot,
    statuses,
    tasks,
    events,
    create,
    del,
    undoDelete,
    createTask,
  };
}

describe("Task status delete is a merge", () => {
  it("enforces open/closed consistency and role compatibility", async () => {
    const f = await fixture();
    try {
      await f.create("staging", "Staging", "started");
      // Staging is open; Accepted is Completed.
      await expect(f.del("staging", "status_accepted")).rejects.toMatchObject({
        code: "INVALID_MUTATION",
        message: "A Started status can only merge into an open status.",
      });
      // Accepted is Completed; Staging is open.
      await expect(f.del("status_accepted", "staging")).rejects.toMatchObject({
        code: "INVALID_MUTATION",
        message: "A Completed status can only merge into a Completed status.",
      });
      // Completed into another Completed is allowed.
      await f.create("shipped", "Shipped", "completed");
      await f.mutate(DELETE_TASK_STATUS_MUTATION, {
        id: "status_accepted",
        targetId: "shipped",
      });
      // Canceled into Duplicate (Canceled) is allowed.
      await f.del("status_canceled", "status_duplicate");
      // Open role constraints: New Tasks cannot go into Started.
      await f.create("next_up", "Next up", "unstarted");
      await expect(f.del("status_planned", "status_in_progress")).rejects.toMatchObject({
        code: "INVALID_MUTATION",
        message: "New Tasks can only start in a Backlog or Unstarted status.",
      });
      // Review requests only go to Started.
      await expect(f.del("status_in_review", "status_planned")).rejects.toMatchObject({
        code: "INVALID_MUTATION",
        message: "Review requests can only go to a Started status.",
      });
      // Started into another Started succeeds and moves the role.
      await f.create("staging_qa", "Staging QA", "started");
      const merged = deleteTaskStatusResultSchema.parse(
        (await f.del("status_in_review", "staging_qa")).result,
      );
      expect(merged.status).toMatchObject({
        id: "status_in_review",
        deletedAt: expect.any(Number),
        mergedIntoId: "staging_qa",
        roles: [],
      });
      expect(merged.target).toMatchObject({
        id: "staging_qa",
        roles: ["review_requested"],
        deletedAt: null,
        mergedIntoId: null,
      });
      // A status without roles or Tasks can merge when a target is given.
      await f.del("staging", "status_backlog");
      // Backlog holds no roles and has no Tasks: direct delete is allowed.
      const direct = deleteTaskStatusResultSchema.parse((await f.del("status_backlog")).result);
      expect(direct.status).toMatchObject({
        id: "status_backlog",
        deletedAt: expect.any(Number),
        mergedIntoId: null,
      });
      expect(direct.taskCount).toBe(0);
    } finally {
      f.store.close();
    }
  });

  it("rejects self, cycle, deleted targets, and direct delete when Tasks or roles remain", async () => {
    const f = await fixture();
    try {
      await f.create("staging", "Staging", "started");
      await expect(f.del("staging", "staging")).rejects.toMatchObject({
        code: "INVALID_MUTATION",
        message: "A status cannot merge into itself.",
      });
      await f.create("qa", "QA", "started");
      // A chain loop through a non-canonical target is refused defensively.
      f.store.run("UPDATE task_statuses SET merged_into_id = ? WHERE id = ?", "staging", "qa");
      await expect(f.del("staging", "qa")).rejects.toMatchObject({
        code: "INVALID_MUTATION",
      });
      f.store.run("UPDATE task_statuses SET merged_into_id = NULL WHERE id = ?", "qa");

      await f.del("qa", "staging");
      // A deleted/merged target is rejected.
      await expect(f.del("status_planned", "qa")).rejects.toMatchObject({
        code: "NOT_FOUND",
        message: "This status no longer exists.",
      });
      // A target whose merge chain points back to the source is a cycle.
      await expect(f.del("staging", "qa")).rejects.toMatchObject({
        code: "INVALID_MUTATION",
      });

      // The last Completed status still holds the accepted role; direct delete is refused.
      await expect(f.del("status_accepted")).rejects.toMatchObject({
        code: "INVALID_MUTATION",
      });
      // A status with a Task but no roles cannot be deleted directly either.
      await f.createTask("task-in-staging", "staging");
      await expect(f.del("staging")).rejects.toMatchObject({
        code: "INVALID_MUTATION",
      });
    } finally {
      f.store.close();
    }
  });

  it("sets deleted_at and merged_into_id, moves roles, and leaves Task rows and events untouched", async () => {
    const f = await fixture();
    try {
      await f.create("staging", "Staging", "started");
      await f.create("qa", "QA", "started");
      await f.createTask("task-1", "qa", "Verify staging");
      await f.mutate(MOVE_TASK_STATUS_ROLE_MUTATION, {
        role: "review_requested",
        statusId: "qa",
      });
      const taskBefore = (await f.tasks()).find((task) => task.id === "task-1");
      const eventsBefore = await f.events("task-1");
      const rolesBefore = (await f.statuses()).find((status) => status.id === "qa")?.roles;
      expect(rolesBefore).toEqual(["review_requested"]);

      const deleted = deleteTaskStatusResultSchema.parse((await f.del("qa", "staging")).result);
      expect(deleted.taskCount).toBe(1);
      expect(deleted.status).toMatchObject({
        id: "qa",
        deletedAt: 1_800_000_000_000,
        mergedIntoId: "staging",
        roles: [],
      });
      expect(deleted.target).toMatchObject({
        id: "staging",
        roles: ["review_requested"],
        deletedAt: null,
        mergedIntoId: null,
      });

      const rows = await f.statuses();
      const all = new Map(rows.map((status) => [status.id, status]));
      expect(all.get("qa")).toMatchObject({
        deletedAt: 1_800_000_000_000,
        mergedIntoId: "staging",
        roles: [],
      });
      expect(all.get("staging")).toMatchObject({ roles: ["review_requested"] });
      // The deleted row stays in the synced collection with its historical name.
      expect(all.get("qa")?.name).toBe("QA");
      expect(resolveTaskStatus("qa", all)?.id).toBe("staging");

      const tasksAfter = await f.tasks();
      expect(tasksAfter.find((task) => task.id === "task-1")).toEqual(taskBefore);
      expect(tasksAfter.find((task) => task.id === "task-1")?.statusId).toBe("qa");
      expect(await f.events("task-1")).toEqual(eventsBefore);
    } finally {
      f.store.close();
    }
  });

  it("keeps the deleted status name available for a new status and refuses Undo on conflict", async () => {
    const f = await fixture();
    try {
      await f.create("staging", "Staging", "started");
      const delAck = await f.del("staging", "status_in_review");
      expect(taskStatusNameKey("Staging")).toBe("staging");
      const recreated = await f.create("staging_2", "Staging", "started");
      expect(recreated.result).toMatchObject({ status: { id: "staging_2", name: "Staging" } });
      await expect(f.undoDelete(delAck.mutationId)).rejects.toMatchObject({
        code: "CONFLICT",
        message: "Another status is named Staging now. Nothing changed.",
      });
      const live = (await f.statuses()).filter(
        (status) => status.deletedAt === null && status.mergedIntoId === null,
      );
      expect(live.filter((status) => status.nameKey === "staging")).toHaveLength(1);
    } finally {
      f.store.close();
    }
  });

  it("resolves multi-hop chains and reports the original deleted source and deleter on offline writes", async () => {
    const f = await fixture();
    try {
      await f.create("staging", "Staging", "started");
      await f.create("qa", "QA", "started");
      const first = await f.mutate(
        DELETE_TASK_STATUS_MUTATION,
        {
          id: "qa",
          targetId: "staging",
        },
        "owner",
      );
      const firstResult = deleteTaskStatusResultSchema.parse(first.result);
      expect(firstResult.status.deletedAt).toBe(1_800_000_000_000);
      const second = await f.del("staging", "status_in_review");
      expect(second.result).toMatchObject({ status: { mergedIntoId: "status_in_review" } });

      const statusRows = await f.statuses();
      const map = new Map(statusRows.map((status) => [status.id, status]));
      expect(resolveTaskStatus("qa", map)?.id).toBe("status_in_review");
      expect(resolveTaskStatus("staging", map)?.id).toBe("status_in_review");
      expect(resolveTaskStatus("qa", statusOnly(map))?.id).toBe("status_in_review");

      const created = createTaskResultSchema.parse(
        (await f.createTask("task-created", "qa", "Created in QA")).result,
      );
      expect(created.task).toMatchObject({
        identifier: "PAY-1",
        statusId: "status_in_review",
      });
      expect(created.statusMoves).toEqual([
        {
          taskId: "task-created",
          taskIdentifier: "PAY-1",
          sourceStatusId: "qa",
          sourceStatusName: "QA",
          targetStatusId: "status_in_review",
          targetStatusName: "In review",
          deletedByAccountId: "owner",
          deletedByName: "Mei",
        },
      ]);

      await f.createTask("task-2", "status_backlog", "Existing");
      const updated = updateTaskResultSchema.parse(
        (await f.mutate(UPDATE_TASK_MUTATION, { id: "task-2", statusId: "staging" }, "member"))
          .result,
      );
      expect(updated.task.statusId).toBe("status_in_review");
      expect(updated.statusMoves?.[0]).toMatchObject({
        taskIdentifier: "PAY-2",
        sourceStatusName: "Staging",
        targetStatusName: "In review",
        deletedByName: "Leen",
      });

      const bulk = taskBatchUpdateResultSchema.parse(
        (
          await f.mutate(UPDATE_MANY_TASKS_MUTATION, {
            ids: ["task-2"],
            patch: { statusId: "qa" },
          })
        ).result,
      );
      expect(bulk.tasks[0]?.statusId).toBe("status_in_review");
      expect(bulk.statusMoves?.[0]).toMatchObject({
        taskIdentifier: "PAY-2",
        sourceStatusName: "QA",
        targetStatusName: "In review",
        deletedByName: "Mei",
      });
    } finally {
      f.store.close();
    }
  });

  it("undoes a delete by restoring the status and roles, and refuses moved roles and Guests", async () => {
    const f = await fixture();
    try {
      await f.create("staging", "Staging", "started");
      await f.createTask("task-1", "status_in_review", "Review checkout");
      await f.createTask("task-2", "status_in_review", "Review billing");
      const delAck = await f.mutate(
        DELETE_TASK_STATUS_MUTATION,
        { id: "status_in_review", targetId: "staging" },
        "member",
      );
      const deleted = deleteTaskStatusResultSchema.parse(delAck.result);
      expect(deleted.taskCount).toBe(2);
      expect(deleted.target?.roles).toEqual(["review_requested"]);

      const undone = undoTaskStatusDeleteResultSchema.parse(
        (await f.undoDelete(delAck.mutationId)).result,
      );
      expect(undone.status).toMatchObject({
        id: "status_in_review",
        name: "In review",
        roles: ["review_requested"],
        deletedAt: null,
        mergedIntoId: null,
      });
      expect(undone.target).toMatchObject({ id: "staging", roles: [] });
      const rows = await f.statuses();
      const map = new Map(rows.map((status) => [status.id, status]));
      expect(map.get("status_in_review")?.roles).toEqual(["review_requested"]);
      expect(map.get("staging")?.roles).toEqual([]);
      expect(resolveTaskStatus("status_in_review", map)?.id).toBe("status_in_review");
      // Tasks were never rewritten and resolve back to the restored status.
      expect((await f.tasks()).map((task) => task.statusId)).toEqual([
        "status_in_review",
        "status_in_review",
      ]);
      await expect(f.undoDelete(delAck.mutationId, "owner")).rejects.toMatchObject({
        code: "CONFLICT",
      });
      await expect(f.undoDelete(delAck.mutationId)).rejects.toMatchObject({
        code: "CONFLICT",
        message: "This status deletion was already undone.",
      });

      // Direct delete of an empty status undoes without touching roles or targets.
      const direct = await f.del("status_backlog");
      const directUndo = undoTaskStatusDeleteResultSchema.parse(
        (await f.undoDelete(direct.mutationId)).result,
      );
      expect(directUndo.status).toMatchObject({
        id: "status_backlog",
        deletedAt: null,
        mergedIntoId: null,
        roles: [],
      });
      expect(directUndo.target).toBeUndefined();

      // Refuse Undo after a role moved since, naming the mover and role.
      const secondDel = await f.mutate(
        DELETE_TASK_STATUS_MUTATION,
        { id: "status_in_review", targetId: "staging" },
        "member",
      );
      await f.mutate(
        MOVE_TASK_STATUS_ROLE_MUTATION,
        { role: "review_requested", statusId: "status_in_progress" },
        "owner",
      );
      await expect(f.undoDelete(secondDel.mutationId)).rejects.toMatchObject({
        code: "CONFLICT",
        message: "Mei moved Review requests after you did. Nothing changed.",
      });
      const afterRefusal = await f.statuses();
      expect(afterRefusal.find((status) => status.id === "staging")?.roles).toEqual([]);
      expect(afterRefusal.find((status) => status.id === "status_in_progress")?.roles).toEqual([
        "work_started",
        "review_requested",
      ]);

      await expect(
        f.mutate(
          DELETE_TASK_STATUS_MUTATION,
          { id: "status_planned", targetId: "status_backlog" },
          "guest",
        ),
      ).rejects.toMatchObject({ code: "GUEST_READ_ONLY" });
      await expect(
        f.mutate(
          DELETE_TASK_STATUS_MUTATION,
          { id: "status_planned", targetId: "status_backlog" },
          "owner",
        ),
      ).resolves.toMatchObject({ deduplicated: false });
    } finally {
      f.store.close();
    }
  });

  it("keeps the historical status name in Task activity after delete", async () => {
    const f = await fixture();
    try {
      await f.create("staging", "Staging", "started");
      await f.createTask("task-1", "status_planned", "Ship checkout");
      await f.mutate(UPDATE_TASK_MUTATION, { id: "task-1", statusId: "staging" });
      await f.del("staging", "status_in_review");
      const events = await f.events("task-1");
      const moved = events.findLast((event) => event.kind === "status_changed");
      expect(moved).toMatchObject({ fromValue: "status_planned", toValue: "staging" });
      const names = new Map((await f.statuses()).map((status) => [status.id, status.name]));
      expect(moved && formatTaskEventSummary(moved, { statusNames: names })).toBe(
        "Leen moved from Planned to Staging",
      );
      // The deleted row remains visible in the synced collection for historical labels.
      expect(names.get("staging")).toBe("Staging");
    } finally {
      f.store.close();
    }
  });
});

function statusOnly(
  map: ReadonlyMap<string, TaskStatusRow>,
): Map<string, Pick<TaskStatusRow, "id" | "mergedIntoId" | "deletedAt">> {
  return new Map(
    [...map].map(([id, status]) => [
      id,
      { id: status.id, mergedIntoId: status.mergedIntoId, deletedAt: status.deletedAt },
    ]),
  );
}
