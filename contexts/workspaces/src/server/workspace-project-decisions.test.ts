import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { afterEach, beforeEach, expect, it } from "vitest";

import { createProjectsWorkspaceModule, WorkspaceStoreKernel } from "../server.ts";

const projectId = crypto.randomUUID();
const id = crypto.randomUUID();
const identity = { projectId, id };
const text = "退款以银行到账时间为准";
let store: ReturnType<typeof openNodeSqliteStore>;
let kernel: WorkspaceStoreKernel;
let now: number;

function mutate(type: string, payload: unknown, accountId = "author") {
  return kernel.executeMutation({ accountId, mutationId: crypto.randomUUID(), type, payload });
}

beforeEach(async () => {
  now = 100;
  store = openNodeSqliteStore(":memory:");
  kernel = new WorkspaceStoreKernel({
    store,
    verifyOutgoing: true,
    modules: [createProjectsWorkspaceModule()],
    now: () => now,
  });
  await kernel.applyRosterSnapshot({
    workspaceId: "ws-1",
    workspaceKey: "PAY",
    rosterVersion: 1,
    deletedAt: null,
    members: [
      { accountId: "owner", role: "owner", name: "Mei" },
      { accountId: "lead", role: "member", name: "Leen" },
      { accountId: "author", role: "member", name: "Alex" },
      { accountId: "other", role: "member", name: "Sam" },
      { accountId: "guest", role: "guest" },
    ],
  });
  await mutate(
    "projects.create",
    { id: projectId, name: "Payments", leadAccountId: "lead" },
    "owner",
  );
});

afterEach(() => store.close());

it("shares the original author and date with Guests after the Project finishes", async () => {
  const created = await mutate("projects.addDecision", { ...identity, text });
  const decision = {
    ...identity,
    text,
    authorAccountId: "author",
    createdAt: 100,
    takenBackAt: null,
  };
  expect(created.result).toEqual({ decision });
  expect(created.changes).toMatchObject([
    { collection: "project_decisions", entityId: id, payload: decision },
    {
      collection: "project_events",
      payload: { kind: "decision_added", actorAccountId: "author", fromValue: null },
    },
  ]);
  await mutate("projects.update", { id: projectId, status: "completed" }, "lead");
  expect(await kernel.pull({ accountId: "guest", sinceSeq: 0 })).toMatchObject({
    mode: "snapshot",
    collections: expect.arrayContaining([{ collection: "project_decisions", items: [decision] }]),
  });
});

it("limits edits, withdrawal and restoration to the author and current lead", async () => {
  const created = await mutate("projects.addDecision", { ...identity, text });
  const edit = { ...identity, text: "退款以记账日为准" };
  for (const actor of ["other", "owner"]) {
    await expect(mutate("projects.updateDecision", edit, actor)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(mutate("projects.takeBackDecision", identity, actor)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  }
  now = 200;
  const updated = await mutate("projects.updateDecision", edit, "lead");
  expect(updated.changes).toMatchObject([
    { payload: { ...edit, authorAccountId: "author", createdAt: 100 } },
    {
      payload: {
        kind: "decision_updated",
        actorAccountId: "lead",
        fromValue: JSON.stringify(created.changes[0]?.payload),
      },
    },
  ]);
  await mutate("projects.update", { id: projectId, leadAccountId: "other" }, "lead");
  await expect(mutate("projects.takeBackDecision", identity, "lead")).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  const taken = await mutate("projects.takeBackDecision", identity, "other");
  expect(taken.changes).toMatchObject([
    { payload: { takenBackAt: 200 } },
    {
      payload: {
        kind: "decision_taken_back",
        actorAccountId: "other",
        fromValue: JSON.stringify(updated.changes[0]?.payload),
      },
    },
  ]);
  await expect(mutate("projects.restoreDecision", identity, "owner")).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  await expect(mutate("projects.updateDecision", edit)).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  expect(await kernel.pull({ accountId: "guest", sinceSeq: updated.seq })).toMatchObject({
    mode: "delta",
    changes: expect.arrayContaining(taken.changes),
  });
  const restored = await mutate("projects.restoreDecision", identity);
  expect(restored.result).toEqual(updated.result);
  expect(restored.changes[1]?.payload).toMatchObject({
    kind: "decision_restored",
    fromValue: JSON.stringify(taken.changes[0]?.payload),
  });
  await mutate("projects.updateDecision", { ...identity, text });
  await mutate("projects.takeBackDecision", identity);
  expect(await mutate("projects.restoreDecision", identity, "other")).toMatchObject({
    result: created.result,
  });
});

it("rejects Guest writes and forged authorship without publishing any change", async () => {
  const created = await mutate("projects.addDecision", { ...identity, text });
  for (const [type, payload] of [
    ["addDecision", { projectId, id: crypto.randomUUID(), text }],
    ["updateDecision", { ...identity, text: "New wording" }],
    ["takeBackDecision", identity],
    ["restoreDecision", identity],
  ] as const) {
    await expect(mutate(`projects.${type}`, payload, "guest")).rejects.toMatchObject({
      code: "GUEST_READ_ONLY",
    });
  }
  for (const invalid of [
    { ...identity, text, authorAccountId: "lead" },
    { ...identity, text, createdAt: 1 },
    { ...identity, text: " " },
    { ...identity, text: "a".repeat(301) },
    { ...identity, text: "a\u0000b" },
  ]) {
    await expect(mutate("projects.addDecision", invalid)).rejects.toMatchObject({
      code: "INVALID_MUTATION",
    });
  }
  await expect(
    mutate("projects.takeBackDecision", { ...identity, projectId: crypto.randomUUID() }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(await kernel.pull({ accountId: "guest", sinceSeq: created.seq })).toMatchObject({
    changes: [],
  });
});

it("retains taken back decisions through trash and removes them on permanent Project purge", async () => {
  await mutate("projects.addDecision", { ...identity, text });
  await mutate("projects.takeBackDecision", identity);
  await mutate("projects.delete", { id: projectId }, "lead");
  await expect(mutate("projects.restoreDecision", identity)).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
  await mutate("projects.restore", { id: projectId }, "lead");
  await mutate("projects.restoreDecision", identity);
  const deleted = await mutate("projects.delete", { id: projectId }, "lead");
  now += 31 * 24 * 60 * 60 * 1000;
  await kernel.onAlarm();
  expect(await kernel.pull({ accountId: "guest", sinceSeq: deleted.seq })).toMatchObject({
    mode: "delta",
    changes: expect.arrayContaining([
      expect.objectContaining({ collection: "project_decisions", op: "delete", entityId: id }),
      expect.objectContaining({ collection: "projects", op: "delete", entityId: projectId }),
    ]),
  });
});
