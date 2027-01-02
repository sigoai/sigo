import { readFileSync } from "node:fs";

import { readUpdates } from "@sigo/comments/server";
import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it, onTestFinished } from "vitest";
import { z } from "zod";

import {
  countMetFindings,
  describeDeliveryRisk,
  formatTaskEventSummary,
  listTaskEventsResultSchema,
  readTaskChecklist,
  taskDeliveryResultSchema,
  taskDeliveryRowSchema,
  taskRowSchema,
} from "./contract.ts";
import { createTasksWorkspaceModule } from "./server.ts";

const roster = {
  workspaceId: "ws",
  workspaceKey: "PAY",
  rosterVersion: 1,
  deletedAt: null,
  members: [
    { accountId: "ada", role: "owner", name: "Ada" },
    { accountId: "leen", role: "member", name: "Leen" },
  ],
} as const;

const report = {
  summary: "The pay window opens at once.",
  findings: [
    { item: "It opens within 300 ms", finding: "met", note: "" },
    { item: "VoiceOver reads the price", finding: "not_verified", note: "No device." },
  ],
  checks: [{ name: "ci-ok", result: "passed", url: "https://ci.example/1" }],
  pullRequest: "https://github.com/acme/checkout/pull/12",
  files: [],
  source: { kind: "no_repository" },
};

async function fixture() {
  const store = openNodeSqliteStore(":memory:");
  onTestFinished(() => store.close());
  let now = 1_000;
  let writes = 0;
  const kernel = new WorkspaceStoreKernel({
    store,
    verifyOutgoing: true,
    mutationRetentionMs: 50,
    now: () => now,
    modules: [
      createTasksWorkspaceModule({
        resolveEnvironment: async () => ({ accountId: "leen", name: "Leen's MacBook" }),
      }),
    ],
  });
  await kernel.applyRosterSnapshot(roster, { init: true });
  const mutate = (type: string, payload: object, accountId = "leen") => {
    now += 100;
    writes += 1;
    return kernel.executeMutation({ type, payload, mutationId: `write-${writes}`, accountId });
  };
  await mutate("tasks.create", { id: "task", title: "Fix it" });
  const task = async () => {
    const pull = await kernel.pull({ accountId: "ada", sinceSeq: 0 });
    if (pull.mode !== "snapshot") throw new Error("Expected a snapshot");
    const items = (name: string) => pull.collections.find((it) => it.collection === name)?.items;
    const [row] = taskRowSchema.array().parse(items("tasks"));
    if (!row) throw new Error("Expected the Task");
    return { row, deliveries: taskDeliveryRowSchema.array().parse(items("task_deliveries")) };
  };
  return {
    kernel,
    mutate,
    task,
    start: async (id: string, accountId = "leen") => {
      now += 100;
      return kernel.executeMutation({
        type: "tasks.startWork",
        payload: { taskId: "task", environmentId: "mac", agentName: "Codex", startedAt: now },
        mutationId: id,
        accountId,
      });
    },
    deliver: async (workId: string, more: object = {}, accountId = "leen") =>
      taskDeliveryResultSchema.parse(
        (
          await mutate(
            "tasks.deliver",
            { taskId: "task", environmentId: "mac", workId, ...report, ...more },
            accountId,
          )
        ).result,
      ),
    accept: (revision: number, accountId = "leen", more: object = {}) =>
      mutate(
        "tasks.decideDelivery",
        { taskId: "task", revision, decision: "accepted", ...more },
        accountId,
      ),
    sendBack: (revision: number, feedback = "Keep the word Pay.") =>
      mutate("tasks.decideDelivery", {
        taskId: "task",
        revision,
        decision: "changes_requested",
        feedback,
      }),
    waiting: (accountId = "leen") => readUpdates(store, accountId)[0]?.waiting?.reason ?? null,
    events: async () =>
      listTaskEventsResultSchema
        .parse(
          await kernel.query({
            accountId: "ada",
            type: "tasks.listEvents",
            payload: { taskId: "task" },
          }),
        )
        .events.map((event) => formatTaskEventSummary(event)),
  };
}

it("a report ends the work, adds a revision, asks its person and moves the Task in one write", async () => {
  const at = await fixture();
  await at.start("one");
  expect(at.waiting()).toBeNull();
  const { task, delivery } = await at.deliver("one");
  expect(task).toMatchObject({
    statusId: "status_in_review",
    delivery: { revision: 1, state: "open" },
  });
  expect(task.work).toBeUndefined();
  expect(delivery).toMatchObject({ ...report, id: "one", revision: 1, agentName: "Codex" });
  expect(at.waiting()).toBe("review");
  expect(at.waiting("ada")).toBeNull();
  expect(await at.task()).toEqual({ row: task, deliveries: [delivery] });
  expect((await at.events()).at(-1)).toBe("Codex delivered r1 on Leen's MacBook");
});

it("a repeat adds no second revision, also when its receipt is gone", async () => {
  const at = await fixture();
  await at.start("one");
  const first = await at.deliver("one");
  expect(await at.deliver("one", { summary: "Other words" })).toEqual(first);
  await expect(at.deliver("one", {}, "ada")).rejects.toMatchObject({
    data: { reason: "work_ended" },
  });
});

it("a report is refused when its work is over, and nothing of it stays", async () => {
  const at = await fixture();
  await at.start("one");
  await at.mutate("tasks.update", { id: "task", assignee: { kind: "member", accountId: "ada" } });
  await expect(at.deliver("one")).rejects.toMatchObject({ data: { reason: "work_ended" } });
  const { row, deliveries } = await at.task();
  expect(row.delivery).toBeUndefined();
  expect(deliveries).toEqual([]);
});

it("what the report may not hold is refused", async () => {
  const at = await fixture();
  await at.start("one");
  for (const more of [
    { summary: "  " },
    { findings: [{ item: "It opens", finding: "not_met", note: "" }] },
    { checks: [{ name: "ci", result: "passed", url: "file:///etc/passwd" }] },
    { pullRequest: "sigo://task/1" },
    { directory: "/Users/ada/secret" },
  ])
    await expect(at.deliver("one", more)).rejects.toMatchObject({ code: "INVALID_MUTATION" });
});

it("changes go back to the next work, whose report is the next revision", async () => {
  const at = await fixture();
  await at.start("one");
  await at.deliver("one");
  await at.sendBack(1);
  expect((await at.task()).row).toMatchObject({
    statusId: "status_changes_requested",
    delivery: { revision: 1, state: "changes_requested" },
  });
  expect(at.waiting()).toBeNull();
  await at.start("two");
  expect((await at.task()).row.statusId).toBe("status_in_progress");
  const { task } = await at.deliver("two");
  expect(task).toMatchObject({
    statusId: "status_in_review",
    delivery: { revision: 2, state: "open" },
  });
  await expect(at.accept(1)).rejects.toMatchObject({ data: { reason: "review_superseded" } });
  await at.accept(2);
  const { row, deliveries } = await at.task();
  expect(row).toMatchObject({ statusId: "status_accepted", delivery: { state: "accepted" } });
  expect(deliveries.map(({ decision }) => decision?.kind)).toEqual([
    "changes_requested",
    "accepted",
  ]);
  expect(at.waiting()).toBeNull();
  expect(await at.events()).toEqual(
    expect.arrayContaining(["Leen asked for changes to r1", "Leen accepted r2"]),
  );
  expect((await at.events()).join()).not.toContain("without review");
});

it("only the person who has the Task decides, and no agent", async () => {
  const at = await fixture();
  await at.start("one");
  await at.deliver("one");
  const reviewer = { data: { reason: "not_reviewer" } };
  await expect(at.accept(1, "ada")).rejects.toMatchObject(reviewer);
  await expect(at.accept(1, "leen", { via: "Codex" })).rejects.toMatchObject({
    data: { reason: "person_only" },
  });
  const done = { id: "task", statusId: "status_accepted" };
  await expect(at.mutate("tasks.update", { ...done, via: "Codex" })).rejects.toMatchObject({
    data: { reason: "review_open" },
  });
  await at.mutate("tasks.update", { id: "task", assignee: null });
  await expect(at.accept(1)).rejects.toMatchObject(reviewer);
  await at.mutate("tasks.update", { id: "task", assignee: { kind: "member", accountId: "ada" } });
  expect([at.waiting(), at.waiting("ada")]).toEqual([null, "review"]);
  await at.accept(1, "ada");
  await expect(at.sendBack(1)).rejects.toMatchObject({ data: { reason: "review_decided" } });
  // The same answer again is no second one.
  await at.accept(1, "ada");
  expect((await at.events()).filter((line) => line === "Ada accepted r1")).toHaveLength(1);
});

it("a review follows the Task and is settled by a decision, not by being seen", async () => {
  const at = await fixture();
  await at.start("one");
  await at.deliver("one");
  await at.mutate("comments.markUpdatesRead", {
    subjects: [{ kind: "task", id: "task" }],
    through: 1_000,
  });
  expect(at.waiting()).toBe("review");
  // Another open status is where a person puts it, and says nothing about the review.
  await at.mutate("tasks.update", { id: "task", statusId: "status_in_progress" });
  expect(at.waiting()).toBe("review");
  await at.mutate("tasks.update", { id: "task", statusId: "status_canceled" });
  expect(at.waiting()).toBeNull();
  await expect(at.accept(1)).rejects.toMatchObject({ data: { reason: "task_closed" } });
  await at.mutate("tasks.update", { id: "task", statusId: "status_in_review" });
  expect(at.waiting()).toBe("review");
  // New work leaves the review open, and accepting ends that work.
  await at.start("two");
  expect((await at.task()).row).toMatchObject({
    statusId: "status_in_review",
    work: { id: "two" },
    delivery: { revision: 1, state: "open" },
  });
  await at.accept(1);
  expect((await at.task()).row.work).toBeUndefined();
  await expect(at.deliver("two")).rejects.toMatchObject({ data: { reason: "work_ended" } });
});

it("a member who leaves is asked no more, and nobody else is", async () => {
  const at = await fixture();
  await at.start("one");
  await at.deliver("one");
  await at.kernel.applyRosterSnapshot({
    ...roster,
    rosterVersion: 2,
    members: [roster.members[0]],
  });
  expect((await at.task()).row).toMatchObject({ assignee: null, delivery: { state: "open" } });
  expect([at.waiting(), at.waiting("ada")]).toEqual([null, null]);
});

it("work of a client from before revisions moves the Task and adds none", async () => {
  const at = await fixture();
  await at.start("one");
  await at.mutate("tasks.endWork", {
    taskId: "task",
    environmentId: "mac",
    workId: "one",
    outcome: "completed",
  });
  const { row, deliveries } = await at.task();
  expect(row.statusId).toBe("status_in_review");
  expect(row.delivery).toBeUndefined();
  expect(deliveries).toEqual([]);
});

const checklists = z
  .array(z.object({ name: z.string(), description: z.string(), items: z.array(z.string()) }))
  .parse(JSON.parse(readFileSync(new URL("../fixtures/checklists.json", import.meta.url), "utf8")));

it.each(checklists)("reads a checklist: $name", ({ description, items }) => {
  expect(readTaskChecklist(description)).toEqual(items);
});

it("counts what is not shown to be done by kind", () => {
  const findings = [
    { finding: "met" },
    { finding: "not_verified" },
    { finding: "not_met" },
  ] as const;
  const checks = [{ result: "failed" }, { result: "failed" }, { result: "skipped" }] as const;
  expect(countMetFindings(findings)).toBe("1 of 3 met");
  expect(describeDeliveryRisk({ findings, checks })).toBe(
    "1 not met, 1 not verified, 2 checks failed, 1 check skipped",
  );
  const met = [{ finding: "met" }, { finding: "met" }] as const;
  expect(describeDeliveryRisk({ findings: met, checks: [{ result: "passed" }] })).toBe("All 2 met");
  expect(describeDeliveryRisk({ findings: [], checks: [] })).toBe("");
});
