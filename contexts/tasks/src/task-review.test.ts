import { readUpdates } from "@sigo/comments/server";
import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it, onTestFinished } from "vitest";

import { taskRowSchema } from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";

// One round of work is reviewed once (ADR-0132).

const member = (accountId: string) => ({ kind: "member", accountId });

/** `parent` with `one` and `two` below it, and `deep` below `one`. All are Leen's. */
async function fixture() {
  const store = openNodeSqliteStore(":memory:");
  onTestFinished(() => store.close());
  let now = 1_000;
  let writes = 0;
  const kernel = new WorkspaceStoreKernel({
    store,
    verifyOutgoing: true,
    now: () => now,
    modules: [
      createTasksWorkspaceModule({
        resolveEnvironment: async (id) => ({ accountId: id, name: `Mac of ${id}` }),
      }),
    ],
  });
  await kernel.applyRosterSnapshot(
    {
      workspaceId: "ws",
      workspaceKey: "PAY",
      rosterVersion: 1,
      deletedAt: null,
      members: [
        { accountId: "ada", role: "owner", name: "Ada" },
        { accountId: "leen", role: "member", name: "Leen" },
      ],
    },
    { init: true },
  );
  const mutate = (type: string, payload: object, accountId = "leen", mutationId?: string) => {
    now += 100;
    writes += 1;
    return kernel.executeMutation({
      type,
      payload,
      mutationId: mutationId ?? `write-${String(writes)}`,
      accountId,
    });
  };
  for (const [id, parentTaskId] of [
    ["parent", null],
    ["one", "parent"],
    ["two", "parent"],
    ["deep", "one"],
  ] as const)
    await mutate("tasks.create", { id, title: id, parentTaskId, assignee: member("leen") });

  const start = async (taskId: string, accountId = "leen") => {
    const workId = `work-${taskId}-${String(writes)}`;
    const fields = { taskId, environmentId: accountId, agentName: "Codex", startedAt: now };
    await mutate("tasks.startWork", fields, accountId, workId);
    return { taskId, environmentId: accountId, workId };
  };
  const report = (work: Awaited<ReturnType<typeof start>>, unmet = 0) =>
    mutate(
      "tasks.deliver",
      {
        ...work,
        summary: "Done.",
        findings: [
          { item: "It opens", finding: "met", note: "" },
          ...Array.from({ length: unmet }, (_, index) => ({
            item: `Item ${String(index)}`,
            finding: "not_verified",
            note: "No device.",
          })),
        ],
        checks: [],
        pullRequest: null,
        files: [],
        source: { kind: "no_repository" },
      },
      work.environmentId,
    );
  return {
    mutate,
    start,
    report,
    deliver: async (taskId: string, unmet = 0, accountId = "leen") =>
      report(await start(taskId, accountId), unmet),
    accept: (taskId: string, revision: number, includes?: object[]) =>
      mutate("tasks.decideDelivery", {
        taskId,
        revision,
        decision: "accepted",
        ...(includes && { includes }),
      }),
    sendBack: (taskId: string, revision: number) =>
      mutate("tasks.decideDelivery", {
        taskId,
        revision,
        decision: "changes_requested",
        feedback: "Once more.",
      }),
    asked: (accountId = "leen") =>
      readUpdates(store, accountId)
        .filter(({ waiting }) => waiting?.reason === "review")
        .map(({ subject }) => subject.id)
        .toSorted(),
    task: async (id: string) => {
      const pull = await kernel.pull({ accountId: "ada", sinceSeq: 0 });
      if (pull.mode !== "snapshot") throw new Error("Expected a snapshot");
      const items = pull.collections.find((it) => it.collection === "tasks")?.items;
      const row = taskRowSchema
        .array()
        .parse(items)
        .find((it) => it.id === id);
      if (!row) throw new Error(`Expected ${id}`);
      return row;
    },
  };
}

const ALL = [
  { taskId: "one", revision: 1 },
  { taskId: "two", revision: 1 },
  { taskId: "deep", revision: 1 },
];

it("asks once for a round, and Accept settles everything that was seen", async () => {
  const at = await fixture();
  const round = await at.start("parent");
  await at.deliver("deep");
  await at.deliver("one", 2);
  await at.deliver("two");
  expect(at.asked()).toEqual([]);
  expect((await at.task("one")).delivery).toEqual({ revision: 1, state: "open", unmet: 2 });
  await at.report(round);
  expect(at.asked()).toEqual(["parent"]);
  await at.accept("parent", 1, ALL);
  expect(at.asked()).toEqual([]);
  for (const id of ["parent", "one", "two", "deep"])
    expect(await at.task(id)).toMatchObject({
      statusId: "status_accepted",
      delivery: { state: "accepted" },
    });
});

it("asks about a Sub-task by itself while nobody works on the Task above", async () => {
  const at = await fixture();
  await at.deliver("one");
  expect(at.asked()).toEqual(["one"]);
  // A round that begins later takes the question over.
  const round = await at.start("parent");
  expect(at.asked()).toEqual([]);
  await at.mutate("tasks.endWork", { ...round, outcome: "abandoned" });
  expect(at.asked()).toEqual(["one"]);
});

it("leaves out what the person did not see, and asks about it after", async () => {
  const at = await fixture();
  const round = await at.start("parent");
  await at.deliver("one");
  await at.deliver("two");
  await at.report(round);
  await at.sendBack("one", 1);
  await at.deliver("one");
  expect(at.asked()).toEqual(["parent"]);
  await at.accept("parent", 1, ALL);
  expect((await at.task("one")).delivery).toMatchObject({ revision: 2, state: "open" });
  expect((await at.task("two")).statusId).toBe("status_accepted");
  expect(at.asked()).toEqual(["one"]);
});

it("includes no result that an agent works on again, nor a Task from elsewhere", async () => {
  const at = await fixture();
  await at.mutate("tasks.create", { id: "other", title: "other", assignee: member("leen") });
  await at.deliver("other");
  const round = await at.start("parent");
  await at.deliver("one");
  await at.report(round);
  await at.start("one");
  await at.accept("parent", 1, [
    { taskId: "one", revision: 1 },
    { taskId: "other", revision: 1 },
  ]);
  expect((await at.task("one")).delivery?.state).toBe("open");
  expect((await at.task("other")).delivery?.state).toBe("open");
});

it("stays one question while changes to the whole are made", async () => {
  const at = await fixture();
  const round = await at.start("parent");
  await at.deliver("one");
  await at.report(round);
  await at.sendBack("parent", 1);
  expect(at.asked()).toEqual([]);
  await at.deliver("parent");
  expect(at.asked()).toEqual(["parent"]);
});

it("decides for nobody else", async () => {
  const at = await fixture();
  await at.mutate("tasks.update", { id: "two", assignee: member("ada") });
  const round = await at.start("parent");
  await at.deliver("two", 0, "ada");
  expect(at.asked("ada")).toEqual(["two"]);
  await at.report(round);
  await at.accept("parent", 1, [{ taskId: "two", revision: 1 }]);
  expect((await at.task("two")).delivery?.state).toBe("open");
  // With the same person again, the round that is open takes it over.
  await at.mutate("tasks.update", { id: "parent", statusId: "status_in_progress" });
  await at.start("parent");
  await at.mutate("tasks.update", { id: "two", assignee: member("leen") });
  expect([at.asked(), at.asked("ada")]).toEqual([[], []]);
});

it("follows a Task that is moved, closed above, or restored", async () => {
  const at = await fixture();
  await at.start("parent");
  await at.deliver("one");
  await at.deliver("two");
  const move = (parentTaskId: string | null) =>
    at.mutate("tasks.move", { ids: ["one"], parentTaskId });
  await move(null);
  expect(at.asked()).toEqual(["one"]);
  await move("parent");
  expect(at.asked()).toEqual([]);
  await at.mutate("tasks.delete", { id: "parent", subtree: true });
  expect(at.asked()).toEqual([]);
  // Deleting ended the work, so there is no round any more.
  await at.mutate("tasks.restore", { id: "parent" });
  expect(at.asked()).toEqual(["one", "two"]);
  await at.start("parent");
  await at.mutate("tasks.update", { id: "parent", statusId: "status_canceled" });
  expect(at.asked()).toEqual(["one", "two"]);
});
