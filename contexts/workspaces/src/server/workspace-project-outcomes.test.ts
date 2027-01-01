import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { afterEach, beforeEach, expect, it } from "vitest";
import { z } from "zod";

import { projectOutcomeSchema } from "../project-outcome-contract.ts";
import { calculateProjectProgress } from "../project-progress.ts";
import { createProjectsWorkspaceModule, WorkspaceStoreKernel } from "../server.ts";

const projectId = "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9";
const id = "660a1cdc-c11b-4c1f-98ac-ba8c680e45fa";
const sentence = "The shop can send a receipt";
let store: ReturnType<typeof openNodeSqliteStore>;
let kernel: WorkspaceStoreKernel;

function mutate(
  type: string,
  payload: unknown,
  accountId = "member",
  mutationId = crypto.randomUUID(),
) {
  return kernel.executeMutation({ accountId, mutationId, type, payload });
}

beforeEach(async () => {
  store = openNodeSqliteStore(":memory:");
  kernel = new WorkspaceStoreKernel({
    store,
    verifyOutgoing: true,
    modules: [createProjectsWorkspaceModule()],
    now: () => 100,
  });
  await kernel.applyRosterSnapshot({
    workspaceId: "ws-1",
    workspaceKey: "PAY",
    rosterVersion: 1,
    deletedAt: null,
    members: [
      { accountId: "owner", role: "owner", name: "Mei" },
      { accountId: "member", role: "member", name: "Leen" },
      { accountId: "guest", role: "guest" },
    ],
  });
  await mutate("projects.create", { id: projectId, name: "Payments" }, "owner");
});

afterEach(() => store.close());

it("shares a Member's outcome with a Guest and records its creation in Project Activity", async () => {
  const created = await mutate("projects.addOutcome", { projectId, id, sentence });
  expect(created.result).toMatchObject({
    outcome: { id, projectId, sentence, metAt: null, metBy: null, deletedAt: null },
  });
  expect(created.changes).toMatchObject([
    { collection: "project_outcomes", entityId: id, payload: { sentence } },
    {
      collection: "project_events",
      payload: { kind: "outcome_added", fromValue: null, actorAccountId: "member" },
    },
  ]);
  const snapshot = await kernel.pull({ accountId: "guest", sinceSeq: 0 });
  expect(snapshot).toMatchObject({
    mode: "snapshot",
    collections: expect.arrayContaining([
      { collection: "project_outcomes", items: [created.changes[0]?.payload] },
    ]),
  });
});

it("orders concurrent mark and reopen commands, records both previous states and ignores a repeated mark", async () => {
  const created = await mutate("projects.addOutcome", { projectId, id, sentence });
  const identity = { projectId, id };
  const [met, reopened] = await Promise.all([
    mutate("projects.markMet", identity, "owner", "mark"),
    mutate("projects.reopenOutcome", identity, "member"),
  ]);
  expect(met.result).toMatchObject({ outcome: { metAt: 100, metBy: "owner" } });
  expect(reopened.result).toMatchObject({ outcome: { metAt: null, metBy: null } });
  const delta = await kernel.pull({ accountId: "guest", sinceSeq: created.seq });
  if (delta.mode !== "delta") throw new Error("Expected changes.");
  expect(delta.changes.map(({ payload }) => payload)).toMatchObject([
    { metAt: 100 },
    { kind: "outcome_met", actorAccountId: "owner", fromValue: expect.any(String) },
    { metAt: null },
    { kind: "outcome_reopened", actorAccountId: "member", fromValue: expect.any(String) },
  ]);
  const previous = (payload: unknown): unknown =>
    JSON.parse(z.object({ fromValue: z.string() }).parse(payload).fromValue);
  expect(previous(delta.changes[1]?.payload)).toEqual(created.changes[0]?.payload);
  expect(previous(delta.changes[3]?.payload)).toEqual(met.changes[0]?.payload);
  expect(await mutate("projects.markMet", identity, "owner", "mark")).toMatchObject({
    deduplicated: true,
    seq: met.seq,
  });
  expect(await mutate("projects.reopenOutcome", identity, "owner")).toMatchObject({ changes: [] });
  const marked = await mutate("projects.markMet", identity);
  expect(await mutate("projects.markMet", identity, "owner")).toMatchObject({
    changes: [],
    result: marked.result,
  });
});

it("keeps the last sentence and its predecessor when two Members edit together", async () => {
  await mutate("projects.addOutcome", { projectId, id, sentence });
  const [first, last] = await Promise.all([
    mutate("projects.updateOutcome", { projectId, id, sentence: "发票可下载" }, "owner"),
    mutate("projects.updateOutcome", { projectId, id, sentence: "收据可下载" }),
  ]);
  expect(first.changes[1]?.payload).toMatchObject({
    kind: "outcome_updated",
    fromValue: expect.stringContaining(sentence),
  });
  expect(last.changes[1]?.payload).toMatchObject({
    kind: "outcome_updated",
    fromValue: expect.stringContaining("发票可下载"),
  });
  const snapshot = await kernel.pull({ accountId: "owner", sinceSeq: 0 });
  expect(snapshot).toMatchObject({
    collections: expect.arrayContaining([
      {
        collection: "project_outcomes",
        items: [expect.objectContaining({ sentence: "收据可下载" })],
      },
    ]),
  });
});

it("moves outcomes between current neighbors and rejects stale or foreign anchors", async () => {
  const second = crypto.randomUUID();
  const third = crypto.randomUUID();
  const first = await mutate("projects.addOutcome", { projectId, id, sentence });
  await mutate("projects.addOutcome", { projectId, id: second, sentence: "Second" });
  await mutate("projects.addOutcome", { projectId, id: third, sentence: "Third" });
  const moved = await mutate("projects.moveOutcome", {
    projectId,
    id,
    beforeId: third,
    afterId: second,
  });
  expect(moved.changes[1]?.payload).toMatchObject({
    kind: "outcome_moved",
    fromValue: expect.stringContaining(sentence),
  });
  expect(await kernel.pull({ accountId: "guest", sinceSeq: 0 })).toMatchObject({
    collections: expect.arrayContaining([
      {
        collection: "project_outcomes",
        items: [
          expect.objectContaining({ id: second }),
          expect.objectContaining({ id }),
          expect.objectContaining({ id: third }),
        ],
      },
    ]),
  });
  await expect(
    mutate("projects.moveOutcome", { projectId, id, beforeId: second, afterId: third }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(
    mutate("projects.moveOutcome", { projectId, id, beforeId: crypto.randomUUID() }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(first.changes[0]?.payload).not.toEqual(moved.changes[0]?.payload);
});

it("keeps the removed outcome in Activity and excludes it from progress", async () => {
  const other = crypto.randomUUID();
  await mutate("projects.addOutcome", { projectId, id, sentence });
  await mutate("projects.addOutcome", { projectId, id: other, sentence: "Second" });
  await mutate("projects.markMet", { projectId, id });
  const removed = await mutate("projects.deleteOutcome", { projectId, id });
  expect(removed.changes).toMatchObject([
    { collection: "project_outcomes", payload: { deletedAt: 100 } },
    {
      collection: "project_events",
      payload: { kind: "outcome_deleted", fromValue: expect.stringContaining(sentence) },
    },
  ]);
  await expect(mutate("projects.markMet", { projectId, id })).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  const snapshot = await kernel.pull({ accountId: "guest", sinceSeq: 0 });
  if (snapshot.mode !== "snapshot") throw new Error("Expected a snapshot.");
  const outcomes = snapshot.collections.find(
    ({ collection }) => collection === "project_outcomes",
  )?.items;
  expect(calculateProjectProgress(z.array(projectOutcomeSchema).parse(outcomes))).toEqual({
    total: 1,
    completed: 0,
    ratio: 0,
  });
  await mutate("projects.deleteOutcome", { projectId, id: other });
  const empty = await kernel.pull({ accountId: "guest", sinceSeq: 0 });
  if (empty.mode !== "snapshot") throw new Error("Expected a snapshot.");
  expect(
    calculateProjectProgress(
      z
        .array(projectOutcomeSchema)
        .parse(
          empty.collections.find(({ collection }) => collection === "project_outcomes")?.items,
        ),
    ),
  ).toEqual({ total: 0, completed: 0, ratio: null });
});

it("denies every outcome write to a Guest before validating its payload", async () => {
  const baseline = await kernel.pull({ accountId: "guest", sinceSeq: 0 });
  for (const type of [
    "addOutcome",
    "updateOutcome",
    "moveOutcome",
    "deleteOutcome",
    "markMet",
    "reopenOutcome",
  ]) {
    await expect(mutate(`projects.${type}`, { projectId, id }, "guest")).rejects.toMatchObject({
      code: "GUEST_READ_ONLY",
    });
  }
  expect(await kernel.pull({ accountId: "guest", sinceSeq: 0 })).toEqual(baseline);
});
