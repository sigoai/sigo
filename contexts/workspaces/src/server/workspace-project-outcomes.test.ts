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

it("shares evidence with Guests and preserves the original value when another Member removes it", async () => {
  await mutate("projects.addOutcome", { projectId, id, sentence });
  const identity = { projectId, outcomeId: id, id: crypto.randomUUID() };
  const check = { ...identity, kind: "check", command: "pnpm test", summary: "12 tests passed" };
  await expect(mutate("projects.addEvidence", check, "guest")).rejects.toMatchObject({
    code: "GUEST_READ_ONLY",
  });
  const added = await mutate("projects.addEvidence", check);
  const evidence = { ...check, createdBy: "member", createdAt: 100 };
  expect(added.result).toEqual({ evidence });
  expect(added.changes).toMatchObject([
    { collection: "project_evidence", entityId: identity.id, payload: evidence },
    {
      collection: "project_events",
      payload: {
        kind: "evidence_added",
        toValue: expect.any(String),
        fromValue: null,
        actorAccountId: "member",
      },
    },
  ]);
  const eventValue = (payload: unknown, key: "fromValue" | "toValue"): unknown =>
    JSON.parse(z.string().parse(z.record(z.string(), z.unknown()).parse(payload)[key]));
  expect(eventValue(added.changes[1]?.payload, "toValue")).toEqual({
    evidence,
    outcomeSentence: sentence,
  });
  expect(await kernel.pull({ accountId: "guest", sinceSeq: 0 })).toMatchObject({
    collections: expect.arrayContaining([{ collection: "project_evidence", items: [evidence] }]),
  });
  await expect(mutate("projects.removeEvidence", identity, "guest")).rejects.toMatchObject({
    code: "GUEST_READ_ONLY",
  });
  await expect(
    mutate("projects.removeEvidence", { ...identity, outcomeId: crypto.randomUUID() }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  await mutate("projects.updateOutcome", { projectId, id, sentence: "Receipt downloaded" });
  const beforeRemoval = await kernel.pull({ accountId: "guest", sinceSeq: added.seq });
  await mutate("projects.removeEvidence", identity, "owner");
  const delta = await kernel.pull({ accountId: "guest", sinceSeq: beforeRemoval.seq });
  expect(delta).toMatchObject({
    changes: [
      { collection: "project_evidence", entityId: identity.id, op: "delete", payload: null },
      {
        collection: "project_events",
        payload: {
          kind: "evidence_removed",
          fromValue: expect.any(String),
          toValue: null,
          actorAccountId: "owner",
        },
      },
    ],
  });
  if (delta.mode !== "delta") throw new Error("Expected changes.");
  expect(eventValue(delta.changes[1]?.payload, "fromValue")).toEqual({
    evidence,
    outcomeSentence: "Receipt downloaded",
  });
});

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

it("shares a reopening note and preserves the previous value without rewriting a concurrent edit", async () => {
  const identity = { projectId, id };
  await mutate("projects.addOutcome", { ...identity, sentence });
  await mutate("projects.markMet", identity);
  await mutate("projects.reopenOutcome", identity);
  await mutate(
    "projects.updateOutcome",
    { ...identity, sentence: "A receipt is downloadable" },
    "owner",
  );
  await mutate("projects.updateOutcome", { ...identity, note: "缺少退款测试" });
  const saved = await mutate("projects.updateOutcome", { ...identity, note: "缺少发票测试" });
  expect(saved.result).toMatchObject({
    outcome: { metAt: null, sentence: "A receipt is downloadable", note: "缺少发票测试" },
  });
  const snapshot = await kernel.pull({ accountId: "guest", sinceSeq: 0 });
  if (snapshot.mode !== "snapshot") throw new Error("Expected a snapshot.");
  expect(snapshot.collections).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        collection: "project_outcomes",
        items: [expect.objectContaining({ note: "缺少发票测试" })],
      }),
    ]),
  );
  const events = snapshot.collections.find(
    ({ collection }) => collection === "project_events",
  )?.items;
  const previous = events?.[0];
  expect(previous).toMatchObject({ kind: "outcome_updated" });
  expect(JSON.parse(String(previous?.fromValue))).toMatchObject({ note: "缺少退款测试" });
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
  const snapshot = await kernel.pull({ accountId: "guest", sinceSeq: 0 });
  if (snapshot.mode !== "snapshot") throw new Error("Expected a snapshot.");
  const events = snapshot.collections.find(
    ({ collection }) => collection === "project_events",
  )?.items;
  expect(events?.slice(0, 2)).toEqual([delta.changes[3]?.payload, delta.changes[1]?.payload]);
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

it("serializes two Members moving different outcomes before the same anchor", async () => {
  const second = crypto.randomUUID();
  const third = crypto.randomUUID();
  const initial = [];
  for (const [index, outcomeId] of [id, second, third].entries()) {
    const created = await mutate("projects.addOutcome", {
      projectId,
      id: outcomeId,
      sentence: "Outcome " + String(index + 1),
    });
    initial.push(projectOutcomeSchema.parse(created.changes[0]?.payload));
  }
  const before = await kernel.pull({ accountId: "guest", sinceSeq: 0 });
  await Promise.all([
    mutate("projects.moveOutcome", { projectId, id: second, beforeId: id }, "owner"),
    mutate("projects.moveOutcome", { projectId, id: third, beforeId: id }, "member"),
  ]);
  const delta = await kernel.pull({ accountId: "guest", sinceSeq: before.seq });
  if (delta.mode !== "delta") throw new Error("Expected changes.");
  const [first, firstEvent, last, lastEvent] = delta.changes.map(({ payload }) => payload);
  expect(delta.changes).toHaveLength(4);
  expect(first).toMatchObject({ id: second });
  expect(last).toMatchObject({ id: third });
  const moved = z.object({ fromValue: z.string(), toValue: z.string() });
  for (const [event, actorAccountId, previous, current, from, to] of [
    [firstEvent, "owner", initial[1], first, 2, 1],
    [lastEvent, "member", initial[2], last, 3, 2],
  ] as const) {
    expect(event).toMatchObject({
      kind: "outcome_moved",
      actorAccountId,
      details: { kind: "move", from, to },
    });
    const values = moved.parse(event);
    expect(JSON.parse(values.fromValue)).toEqual(previous);
    expect(JSON.parse(values.toValue)).toEqual(current);
  }
  const snapshot = await kernel.pull({ accountId: "guest", sinceSeq: 0 });
  if (snapshot.mode !== "snapshot") throw new Error("Expected a snapshot.");
  const collection = (name: string) =>
    snapshot.collections.find(({ collection }) => collection === name)?.items;
  expect(collection("project_outcomes")).toEqual([first, last, initial[0]]);
  expect(collection("project_events")?.slice(0, 2)).toEqual([lastEvent, firstEvent]);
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

it("rejects lone surrogate code units before storing or publishing a sentence", async () => {
  const malformed = JSON.parse('"A\\ud800B"');
  await expect(
    mutate("projects.addOutcome", { projectId, id, sentence: malformed }),
  ).rejects.toMatchObject({
    code: "INVALID_MUTATION",
  });
  const created = await mutate("projects.addOutcome", { projectId, id, sentence: "到账 🧾" });
  await expect(
    mutate("projects.updateOutcome", { projectId, id, sentence: malformed }),
  ).rejects.toMatchObject({
    code: "INVALID_MUTATION",
  });
  expect(await kernel.pull({ accountId: "guest", sinceSeq: created.seq })).toMatchObject({
    changes: [],
  });
});

it("rebalances keys inside one Project and sends every changed row to subscribers", async () => {
  const other = crypto.randomUUID();
  await mutate("projects.create", { id: other, name: "Billing" });
  await mutate("projects.addOutcome", { projectId: other, id: crypto.randomUUID(), sentence });
  const order = [id, crypto.randomUUID(), crypto.randomUUID()];
  for (const item of order) await mutate("projects.addOutcome", { projectId, id: item, sentence });
  const before = await kernel.pull({ accountId: "guest", sinceSeq: 0 });
  if (before.mode !== "snapshot") throw new Error("Expected a snapshot.");
  const readOutcomes = (snapshot: typeof before) =>
    z
      .array(projectOutcomeSchema)
      .parse(
        snapshot.collections.find(({ collection }) => collection === "project_outcomes")?.items,
      );
  const replica = new Map(readOutcomes(before).map((outcome) => [outcome.id, outcome]));
  for (let i = 0; i < 80; i++) {
    const first = order.shift()!;
    await mutate("projects.moveOutcome", { projectId, id: first, afterId: order.at(-1) });
    order.push(first);
  }
  const delta = await kernel.pull({ accountId: "guest", sinceSeq: before.seq });
  if (delta.mode !== "delta") throw new Error("Expected changes.");
  for (const change of delta.changes) {
    if (change.collection !== "project_outcomes") continue;
    const outcome = projectOutcomeSchema.parse(change.payload);
    expect(outcome.projectId).toBe(projectId);
    expect(outcome.orderKey.length).toBeLessThanOrEqual(64);
    replica.set(outcome.id, outcome);
  }
  const after = await kernel.pull({ accountId: "guest", sinceSeq: 0 });
  if (after.mode !== "snapshot") throw new Error("Expected a snapshot.");
  const outcomes = readOutcomes(after);
  expect(outcomes.filter((row) => row.projectId === projectId).map((row) => row.id)).toEqual(order);
  expect(new Map(outcomes.map((row) => [row.id, row]))).toEqual(replica);
});
