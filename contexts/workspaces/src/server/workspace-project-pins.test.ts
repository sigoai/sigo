import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { afterEach, beforeEach, expect, it } from "vitest";

import { createProjectsWorkspaceModule, syncChangeFor, WorkspaceStoreKernel } from "../server.ts";

const projectId = "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9";
const owner = { accountId: "owner", role: "owner" } as const;
const member = { accountId: "member", role: "member" } as const;
const guest = { accountId: "guest", role: "guest" } as const;
const broadcasts: Parameters<typeof syncChangeFor>[0][] = [];
let store: ReturnType<typeof openNodeSqliteStore>;
let kernel: WorkspaceStoreKernel;
let now: number;

function write(
  accountId: string,
  type: string,
  payload: unknown,
  mutationId = crypto.randomUUID(),
) {
  return kernel.executeMutation({ accountId, type, payload, mutationId });
}

async function pins(accountId: string) {
  const snapshot = await kernel.pull({ accountId, sinceSeq: 0 });
  if (snapshot.mode !== "snapshot") throw new Error("Expected a snapshot.");
  return snapshot.collections.find(({ collection }) => collection === "project_pins")?.items;
}

function roster(rosterVersion: number, members: (typeof owner | typeof member | typeof guest)[]) {
  return kernel.applyRosterSnapshot({
    workspaceId: "ws-1",
    workspaceKey: "PAY",
    rosterVersion,
    deletedAt: null,
    members,
  });
}

beforeEach(async () => {
  now = 100;
  store = openNodeSqliteStore(":memory:");
  kernel = new WorkspaceStoreKernel({
    store,
    verifyOutgoing: true,
    modules: [createProjectsWorkspaceModule()],
    now: () => now,
    onBroadcastChanges: (changes) => broadcasts.push(...changes),
  });
  await roster(1, [owner, member, guest]);
  await write("owner", "projects.create", { id: projectId, name: "Payments" });
  broadcasts.length = 0;
});

afterEach(() => store.close());

it("shares a pin and its removal across devices of one account and hides even its ID from everyone else", async () => {
  const { seq } = await kernel.pull({ accountId: "member", sinceSeq: 0 });
  const pinned = await write("member", "projects.setPinned", { projectId, pinned: true });
  const pin = { id: expect.any(String), projectId };
  expect(pinned.changes).toMatchObject([
    { collection: "project_pins", op: "upsert", payload: pin },
  ]);
  const id = pinned.changes[0]?.entityId;
  expect(id).not.toBe(projectId);
  expect(await pins("member")).toEqual([{ id, projectId }]);
  for (const accountId of ["owner", "guest"]) expect(await pins(accountId)).toEqual([]);
  const unpinned = await write("member", "projects.setPinned", { projectId, pinned: false });
  expect(unpinned.changes).toMatchObject([
    { collection: "project_pins", op: "delete", entityId: id, payload: null },
  ]);
  expect(await pins("member")).toEqual([]);
  const changes = [...pinned.changes, ...unpinned.changes];
  for (const accountId of ["member", "owner", "guest"]) {
    const expected =
      accountId === "member"
        ? changes
        : changes.map(({ seq, createdAt }) => ({
            seq,
            createdAt,
            collection: "withheld",
            op: "delete",
            entityId: "withheld",
            payload: null,
            actorAccountId: null,
          }));
    expect(await kernel.pull({ accountId, sinceSeq: seq })).toMatchObject({
      mode: "delta",
      changes: expected,
    });
    expect(broadcasts.map((change) => syncChangeFor(change, accountId))).toEqual(expected);
  }
});

it("uses the authenticated account and applies the requested state only once", async () => {
  const input = { projectId, pinned: true };
  await expect(write("guest", "projects.setPinned", input)).rejects.toMatchObject({
    code: "GUEST_READ_ONLY",
  });
  await expect(
    write("member", "projects.setPinned", { ...input, accountId: "owner" }),
  ).rejects.toMatchObject({ code: "INVALID_MUTATION" });
  await expect(
    write("member", "projects.setPinned", { ...input, projectId: crypto.randomUUID() }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  const pinned = await write("member", "projects.setPinned", input, "pin");
  expect(await write("member", "projects.setPinned", input, "pin")).toMatchObject({
    deduplicated: true,
    changes: pinned.changes,
  });
  expect((await write("member", "projects.setPinned", input)).changes).toEqual([]);
  expect(
    (await write("owner", "projects.setPinned", { projectId, pinned: false })).changes,
  ).toEqual([]);
  await write("owner", "projects.setPinned", input);
  expect(await pins("owner")).toHaveLength(1);
  expect(await pins("member")).toHaveLength(1);
  expect(await pins("owner")).not.toEqual(await pins("member"));
  await write("member", "projects.setPinned", { projectId, pinned: false });
  expect(await pins("owner")).toHaveLength(1);
  expect(await pins("member")).toEqual([]);
});

it("hides a deleted Project, shows it again on restore and removes all its pins at purge", async () => {
  const active = (accountId: string) =>
    kernel.query({ accountId, type: "projects.pinned", payload: {} });
  const pinned = await write("member", "projects.setPinned", { projectId, pinned: true });
  await write("owner", "projects.setPinned", { projectId, pinned: true });
  expect(await active("member")).toMatchObject([{ id: projectId, name: "Payments" }]);
  expect(await active("guest")).toEqual([]);
  await write("owner", "projects.delete", { id: projectId });
  expect(await active("member")).toEqual([]);
  expect(await pins("member")).toHaveLength(1);
  await expect(
    write("member", "projects.setPinned", { projectId, pinned: true }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  await write("owner", "projects.restore", { id: projectId });
  expect(await active("member")).toMatchObject([{ id: projectId, name: "Payments" }]);
  const { seq } = await write("owner", "projects.delete", { id: projectId });
  now += 31 * 24 * 60 * 60 * 1000;
  await kernel.onAlarm();
  expect(await pins("owner")).toEqual([]);
  expect(await pins("member")).toEqual([]);
  const id = pinned.changes[0]?.entityId;
  expect(await kernel.pull({ accountId: "member", sinceSeq: seq })).toMatchObject({
    changes: expect.arrayContaining([
      expect.objectContaining({ collection: "project_pins", entityId: id, op: "delete" }),
    ]),
  });
  expect(JSON.stringify(await kernel.pull({ accountId: "owner", sinceSeq: seq }))).not.toContain(
    id,
  );
});

it("forgets a member's pins when they leave or become a Guest", async () => {
  await write("member", "projects.setPinned", { projectId, pinned: true });
  await roster(2, [owner, guest]);
  await roster(3, [owner, member, guest]);
  expect(await pins("member")).toEqual([]);
  await write("member", "projects.setPinned", { projectId, pinned: true });
  await roster(4, [owner, { ...member, role: "guest" }, guest]);
  expect(await pins("member")).toEqual([]);
});
