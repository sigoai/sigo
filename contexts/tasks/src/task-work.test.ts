import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it, onTestFinished } from "vitest";

import { tasksCollectionDescriptor } from "./client.ts";
import { formatTaskEventSummary, listTaskEventsResultSchema, taskRowSchema } from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";

const roster = {
  workspaceId: "ws",
  workspaceKey: "PAY",
  rosterVersion: 1,
  deletedAt: null,
  members: [
    { accountId: "ada", role: "owner", name: "Ada" },
    { accountId: "leen", role: "member", name: "Leen" },
    { accountId: "guest", role: "guest", name: "Guest" },
  ],
} as const;

const start = { taskId: "task", environmentId: "mac", agentName: "Claude Code", startedAt: 100 };
const work = {
  id: "attempt",
  environmentId: "mac",
  agentName: "Claude Code",
  startedAt: 100,
  environmentName: "Leen's MacBook",
};
const assignee = { kind: "member", accountId: "leen" };

async function fixture() {
  const store = openNodeSqliteStore(":memory:");
  onTestFinished(() => store.close());
  let now = 200;
  const links = new Map([
    ["mac", { accountId: "leen", name: "Leen's MacBook" }],
    ["pc", { accountId: "leen", name: "Office PC" }],
    ["other", { accountId: "ada", name: "Ada's Computer" }],
  ]);
  const kernel = new WorkspaceStoreKernel({
    store,
    verifyOutgoing: true,
    mutationRetentionMs: 50,
    now: () => now,
    modules: [createTasksWorkspaceModule({ resolveEnvironment: async (id) => links.get(id) })],
  });
  await kernel.applyRosterSnapshot(roster, { init: true });
  const mutate = (type: string, payload: object, mutationId: string, accountId = "leen") =>
    kernel.executeMutation({ type, payload, mutationId, accountId });
  const created = await mutate("tasks.create", { id: "task", title: "Fix it" }, "create");
  const events = async () =>
    listTaskEventsResultSchema.parse(
      await kernel.query({
        accountId: "ada",
        type: "tasks.listEvents",
        payload: { taskId: "task" },
      }),
    ).events;
  const snapshot = async () => {
    const pull = await kernel.pull({ accountId: "ada", sinceSeq: 0 });
    if (pull.mode !== "snapshot") throw new Error("Expected a snapshot");
    return taskRowSchema
      .array()
      .parse(pull.collections.find((c) => c.collection === "tasks")?.items);
  };
  return {
    kernel,
    links,
    mutate,
    events,
    snapshot,
    seq: created.seq,
    advance: () => {
      now += 100;
    },
    end: (outcome: string, workId = "attempt", environmentId = "mac") =>
      mutate("tasks.endWork", { taskId: "task", workId, outcome, environmentId }, "end-" + workId),
    start: (id = "attempt", environmentId = "mac") =>
      mutate("tasks.startWork", { ...start, environmentId }, id),
  };
}

it("assigns and starts in one write, replays once and publishes the work to other members", async () => {
  const f = await fixture();
  const first = await f.start();
  const expected = { assignee, work, statusId: "status_in_progress" };
  expect(first.result).toMatchObject({ task: expected });
  expect(await f.start()).toMatchObject({ deduplicated: true, result: first.result });
  const [task] = await f.snapshot();
  expect(task).toMatchObject(expected);
  expect(tasksCollectionDescriptor.parseEntry(task)).toMatchObject({ ok: true, item: expected });
  expect(await f.kernel.pull({ accountId: "ada", sinceSeq: f.seq })).toMatchObject({
    mode: "delta",
    changes: [{ collection: "tasks", payload: expected }],
  });
  const events = await f.events();
  expect(events.map((e) => e.kind)).toEqual([
    "created",
    "status_changed",
    "assigned",
    "work_started",
  ]);
  expect(events.at(-1)).toMatchObject({ actorName: "Leen", payload: { work } });
});

it("rejects a second start on either computer and names the one already working", async () => {
  const f = await fixture();
  const [first, second] = await Promise.allSettled([f.start(), f.start("racing", "pc")]);
  expect(first.status).toBe("fulfilled");
  expect(second).toMatchObject({
    status: "rejected",
    reason: {
      code: "CONFLICT",
      message: expect.stringContaining("Leen's MacBook"),
      data: { reason: "task_already_worked", environmentName: "Leen's MacBook" },
    },
  });
  await expect(f.start("new")).rejects.toMatchObject({ data: { reason: "task_already_worked" } });
  expect((await f.events()).filter((e) => e.kind === "work_started")).toHaveLength(1);
});

it("refuses absent or foreign links, Guests and other members without changing the Task", async () => {
  const f = await fixture();
  for (const environmentId of ["missing", "other"]) {
    await expect(f.start(environmentId, environmentId)).rejects.toMatchObject({
      code: "FORBIDDEN",
      data: { reason: "environment_not_linked" },
    });
  }
  await expect(f.mutate("tasks.startWork", start, "guest", "guest")).rejects.toMatchObject({
    code: "GUEST_READ_ONLY",
  });
  await f.mutate(
    "tasks.update",
    { id: "task", assignee: { kind: "member", accountId: "ada" } },
    "assign",
  );
  await expect(f.start()).rejects.toMatchObject({
    code: "CONFLICT",
    message: expect.stringContaining("Ada"),
    data: { reason: "task_assigned_elsewhere", assigneeName: "Ada" },
  });
  expect((await f.events()).map((e) => e.kind)).toEqual(["created", "assigned"]);
});

it.each([
  ["status_accepted", "task_closed"],
  ["status_canceled", "task_canceled"],
  ["status_duplicate", "task_canceled"],
])("refuses work at %s", async (statusId, reason) => {
  const f = await fixture();
  await f.mutate("tasks.update", { id: "task", statusId }, "close");
  await expect(f.start()).rejects.toMatchObject({ code: "CONFLICT", data: { reason } });
  expect(await f.snapshot()).toMatchObject([{ statusId, assignee: null }]);
});

it("refuses a deleted Task", async () => {
  const f = await fixture();
  await f.mutate("tasks.delete", { id: "task" }, "delete");
  await expect(f.start()).rejects.toMatchObject({
    code: "CONFLICT",
    data: { reason: "task_deleted" },
  });
});

it.each([
  ["completed", "status_in_review"],
  ["abandoned", "status_in_progress"],
  ["lost", "status_in_progress"],
  ["canceled", "status_in_progress"],
])("ends work as %s exactly once", async (outcome, statusId) => {
  const f = await fixture();
  await f.start();
  const end = await f.end(outcome);
  expect(end.result).toMatchObject({ task: { statusId, assignee } });
  expect(await f.end(outcome)).toMatchObject({ deduplicated: true });
  const tasks = await f.snapshot();
  expect(tasks).toMatchObject([{ statusId, assignee }]);
  expect(tasks[0]).not.toHaveProperty("work");
  const ends = (await f.events()).filter((e) => e.kind === "work_ended");
  expect(ends).toMatchObject([{ payload: { work, outcome } }]);
  await f.start("second");
  expect(await f.snapshot()).toMatchObject([{ statusId, work: { id: "second" } }]);
});

it("uses the configured roles and retains work through unrelated edits", async () => {
  const f = await fixture();
  await f.mutate(
    "taskStatuses.moveRole",
    { role: "work_started", statusId: "status_changes_requested" },
    "startRole",
  );
  await f.mutate(
    "taskStatuses.moveRole",
    { role: "review_requested", statusId: "status_in_progress" },
    "endRole",
  );
  await f.start();
  await f.mutate("tasks.update", { id: "task", title: "Change the title", assignee }, "edit");
  expect(await f.snapshot()).toMatchObject([{ work, statusId: "status_changes_requested" }]);
  await f.end("completed");
  expect(await f.snapshot()).toMatchObject([{ statusId: "status_in_progress" }]);
});

it("rejects mismatched computers, members and outcomes on end", async () => {
  const f = await fixture();
  await f.start();
  await expect(f.end("completed", "attempt", "pc")).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(
    f.mutate(
      "tasks.endWork",
      { taskId: "task", environmentId: "other", workId: "attempt", outcome: "completed" },
      "other",
      "ada",
    ),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(f.end("bad")).rejects.toMatchObject({ code: "INVALID_MUTATION" });
  expect(await f.snapshot()).toMatchObject([{ work }]);
});

it.each([
  ["unassigned", { assignee: null }],
  ["reassigned", { assignee: { kind: "member", accountId: "ada" } }],
  ["closed", { statusId: "status_accepted" }],
  ["canceled", { statusId: "status_canceled" }],
])("cancels work when the Task is %s with the computer offline", async (_, patch) => {
  const f = await fixture();
  await f.start();
  f.links.clear();
  const result = await f.mutate("tasks.update", { id: "task", ...patch }, "update", "ada");
  expect(result.changes[0]?.payload).not.toHaveProperty("work");
  expect((await f.snapshot())[0]).not.toHaveProperty("work");
  expect((await f.events()).filter((e) => e.kind === "work_ended")).toMatchObject([
    { actorName: "Ada", payload: { work, outcome: "canceled" } },
  ]);
});

it("cancels work on deletion and never restores it", async () => {
  const f = await fixture();
  await f.start();
  f.links.clear();
  await f.mutate("tasks.delete", { id: "task" }, "delete");
  await f.mutate("tasks.restore", { id: "task" }, "restore");
  expect((await f.snapshot())[0]).not.toHaveProperty("work");
  expect((await f.events()).filter((e) => e.kind === "work_ended")).toMatchObject([
    { payload: { work, outcome: "canceled" } },
  ]);
});

it("cancels work when the Assignee becomes a Guest", async () => {
  const f = await fixture();
  await f.start();
  f.links.clear();
  await f.kernel.applyRosterSnapshot({
    ...roster,
    rosterVersion: 2,
    members: [roster.members[0], { ...roster.members[1], role: "guest" }, roster.members[2]],
  });
  expect((await f.snapshot())[0]).not.toHaveProperty("work");
  expect((await f.events()).filter((e) => e.kind === "work_ended")).toMatchObject([
    { payload: { work, outcome: "canceled" } },
  ]);
});

it("lets the Assignee end the work when its computer is unlinked, and keeps the Task theirs", async () => {
  const f = await fixture();
  await f.start();
  f.links.clear();
  await expect(
    f.mutate(
      "tasks.endWork",
      { taskId: "task", environmentId: "mac", workId: "attempt", outcome: "canceled" },
      "not-mine",
      "ada",
    ),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await f.end("canceled");
  expect(await f.snapshot()).toMatchObject([{ assignee, statusId: "status_in_progress" }]);
  const events = await f.events();
  expect(events.at(-1)).toMatchObject({ kind: "work_ended", actorName: "Leen" });
  expect(events.map((event) => formatTaskEventSummary(event)).at(-1)).toBe(
    "Claude Code was ended on Leen's MacBook by Leen",
  );
  // The late report of its agent changes nothing.
  await expect(
    f.mutate(
      "tasks.endWork",
      { taskId: "task", environmentId: "mac", workId: "attempt", outcome: "completed" },
      "late",
    ),
  ).rejects.toMatchObject({ data: { reason: "work_ended" } });
});

it("keeps a stale report from ending a new Attempt and a retry from reviving old work", async () => {
  const f = await fixture();
  await f.start();
  await f.mutate("tasks.update", { id: "task", assignee: null }, "unassign", "ada");
  f.advance();
  await f.mutate("tasks.update", { id: "task", title: "New title" }, "new-title");
  await expect(f.start()).rejects.toMatchObject({ data: { reason: "work_ended" } });
  expect(await f.snapshot()).toMatchObject([{ assignee: null }]);
  await f.start("new");
  await expect(f.end("completed")).rejects.toMatchObject({ data: { reason: "work_ended" } });
  expect(await f.snapshot()).toMatchObject([
    { work: { id: "new" }, statusId: "status_in_progress" },
  ]);
});

it("keeps a live start idempotent after the receipt expires", async () => {
  const f = await fixture();
  await f.start();
  f.advance();
  await f.mutate("tasks.update", { id: "task", title: "New title" }, "new-title");
  expect(await f.start()).toMatchObject({
    changes: [],
    result: { task: { work, title: "New title" } },
  });
  expect((await f.events()).filter((e) => e.kind === "work_started")).toHaveLength(1);
});

it("ends work on a sub-task when its parent is deleted", async () => {
  const f = await fixture();
  await f.mutate("tasks.create", { id: "parent", title: "Parent" }, "create-parent");
  await f.mutate("tasks.move", { ids: ["task"], parentTaskId: "parent" }, "move");
  await f.start();
  await f.mutate("tasks.delete", { id: "parent", subtree: true }, "delete-parent");
  await f.mutate("tasks.restore", { id: "parent" }, "restore-parent");
  expect((await f.snapshot()).find((t) => t.id === "task")).not.toHaveProperty("work");
  expect((await f.events()).filter((e) => e.kind === "work_ended")).toMatchObject([
    { payload: { work, outcome: "canceled" } },
  ]);
});

it("rejects malformed known work events without rejecting future Activity kinds", async () => {
  const f = await fixture();
  await f.start();
  const event = (await f.events()).at(-1);
  const accepts = (fields: object) =>
    listTaskEventsResultSchema.safeParse({ events: [{ ...event, ...fields }] }).success;
  expect(accepts({ payload: undefined })).toBe(false);
  expect(accepts({ payload: { addedLabels: [], removedLabels: [] } })).toBe(false);
  expect(accepts({ kind: "work_ended", payload: undefined })).toBe(false);
  expect(accepts({ kind: "work_ended", payload: { work } })).toBe(false);
  expect(accepts({ kind: "work_ended", payload: { work, outcome: "completed" } })).toBe(true);
  expect(accepts({ kind: "future_event", payload: { future: true } })).toBe(true);
});

it.each(["active", "ended"])("protects a creation batch after work is %s", async (state) => {
  const f = await fixture();
  await f.mutate(
    "tasks.createMany",
    {
      tasks: [{ id: "batch-task", title: "Fix it", assignee, statusId: "status_in_progress" }],
    },
    "batch",
  );
  await f.mutate("tasks.startWork", { ...start, taskId: "batch-task" }, "batch-work");
  if (state === "ended") {
    await f.mutate(
      "tasks.endWork",
      {
        taskId: "batch-task",
        workId: "batch-work",
        environmentId: "mac",
        outcome: "abandoned",
      },
      "end-batch-work",
    );
  }
  await expect(
    f.mutate("tasks.createMany", { undoOperationId: "batch" }, "undo"),
  ).rejects.toMatchObject({ data: { reason: "task_create_batch_undo_conflict" } });
});

it("names the computer when a different member tries to start active work", async () => {
  const f = await fixture();
  await f.start();
  await expect(
    f.mutate("tasks.startWork", { ...start, environmentId: "other" }, "racing", "ada"),
  ).rejects.toMatchObject({
    message: expect.stringContaining("Leen's MacBook"),
    data: { reason: "task_already_worked", environmentName: "Leen's MacBook" },
  });
});

it("keeps work on an equivalent assignment and clears it when the member leaves", async () => {
  const f = await fixture();
  await f.mutate(
    "tasks.update",
    {
      id: "task",
      assignee: { accountId: "leen", kind: "member" },
    },
    "assign",
  );
  await f.start();
  await f.mutate("tasks.update", { id: "task", assignee }, "same");
  expect(await f.snapshot()).toMatchObject([{ assignee, work }]);
  await f.kernel.applyRosterSnapshot({
    ...roster,
    rosterVersion: 2,
    members: roster.members.filter((m) => m.accountId !== "leen"),
  });
  expect(await f.snapshot()).toMatchObject([{ assignee: null }]);
  expect((await f.events()).filter((event) => event.kind === "assigned")).toHaveLength(1);
  expect((await f.events()).filter((event) => event.kind === "work_ended")).toHaveLength(1);
});
