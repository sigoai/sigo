import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { afterEach, beforeEach, expect, it } from "vitest";
import { z } from "zod";

import { WorkspaceStoreKernel, type WorkspaceMutationHandler } from "./workspace-store-kernel.ts";

const post: WorkspaceMutationHandler = (ctx, payload) => {
  ctx.emitChange({ collection: "posts", op: "upsert", entityId: ctx.mutationId, payload });
  return { role: ctx.actorRole };
};

let store: ReturnType<typeof openNodeSqliteStore>;
let kernel: WorkspaceStoreKernel;

beforeEach(async () => {
  store = openNodeSqliteStore(":memory:");
  kernel = new WorkspaceStoreKernel({
    store,
    modules: [
      {
        name: "posts",
        mutations: {
          "posts.undeclared": post,
          "posts.member": post,
          "posts.guest": post,
        },
        syncContract: {
          collections: { posts: z.string() },
          mutations: {
            "posts.member": { minimumRole: "member", input: z.string(), result: z.unknown() },
            "posts.guest": { minimumRole: "guest", input: z.string(), result: z.unknown() },
          },
        },
      },
    ],
  });
  await applyRoster(1, null);
});

afterEach(() => store.close());

function applyRoster(rosterVersion: number, deletedAt: number | null) {
  return kernel.applyRosterSnapshot(
    {
      workspaceId: "ws-1",
      workspaceKey: "PAY",
      rosterVersion,
      deletedAt,
      members: [
        { accountId: "owner", role: "owner" },
        { accountId: "member", role: "member" },
        { accountId: "guest", role: "guest" },
      ],
    },
    { init: rosterVersion === 1 },
  );
}

function mutate(accountId: string, type: string, mutationId = `${accountId}-${type}`) {
  return kernel.executeMutation({ accountId, mutationId, type, payload: "hello" });
}

const GUEST_REFUSAL = {
  code: "GUEST_READ_ONLY",
  message: "Guests can only view and comment in this Workspace.",
};

it("runs a mutation declared for Guests for every role", async () => {
  for (const role of ["guest", "member", "owner"]) {
    expect(await mutate(role, "posts.guest")).toMatchObject({
      result: { role },
      changes: [{ collection: "posts", payload: "hello", actorAccountId: role }],
    });
  }
});

it("refuses Guests a mutation that declares Member or no role, and writes nothing", async () => {
  for (const type of ["posts.undeclared", "posts.member"]) {
    await expect(mutate("guest", type)).rejects.toMatchObject(GUEST_REFUSAL);
    expect(await mutate("member", type)).toMatchObject({ result: { role: "member" } });
    expect(await mutate("owner", type)).toMatchObject({ result: { role: "owner" } });
  }
  expect((await kernel.pull({ accountId: "guest", sinceSeq: 0 })).seq).toBe(4);
});

it("refuses Guests an unknown mutation before telling them it is unknown", async () => {
  await expect(mutate("guest", "posts.unknown")).rejects.toMatchObject(GUEST_REFUSAL);
  await expect(mutate("member", "posts.unknown")).rejects.toMatchObject({
    code: "INVALID_MUTATION",
  });
});

it("keeps mutation IDs reserved for rooms out of reach of Guests", async () => {
  await expect(mutate("guest", "posts.guest", "room:1")).rejects.toMatchObject({
    code: "INVALID_MUTATION",
  });
});

it("hides the Workspace from non-members and after deletion, even for a Guest mutation", async () => {
  await expect(mutate("outsider", "posts.guest")).rejects.toMatchObject({ code: "NOT_FOUND" });
  await applyRoster(2, Date.now());
  for (const accountId of ["guest", "member", "owner"]) {
    await expect(mutate(accountId, "posts.guest")).rejects.toMatchObject({ code: "NOT_FOUND" });
  }
});
