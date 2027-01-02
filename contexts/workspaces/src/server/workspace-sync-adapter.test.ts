import { call } from "@orpc/server";
import { expect, it, vi } from "vitest";
import { z } from "zod";

import type { WorkspaceChangeRecord } from "../sync-contract.ts";
import type { WorkspaceStoreKernel } from "./workspace-store-kernel.ts";
import { createWorkspaceSyncAdapter, type SyncContractStep } from "./workspace-sync-adapter.ts";
import { workspaceSyncRouter } from "./workspace-sync-router.ts";

// v1 called the title `name`, v2 called it `title`, v3 calls it `heading` and has private rows.
const v1 = z.object({ name: z.string() });
const v2 = z.object({ title: z.string() });
const v3 = z.object({ heading: z.string(), hidden: z.boolean().optional() });

const steps: readonly SyncContractStep[] = [
  {
    from: 1,
    collections: {
      notes: {
        toOlder: (row) => ({ name: v2.parse(row).title }),
        examples: [{ title: "A" }],
      },
    },
    mutations: {
      "notes.add": {
        newerType: "notes.create",
        toNewer: (payload) => ({ title: v1.parse(payload).name }),
        resultToOlder: (result) => ({ name: v2.parse(result).title }),
        examples: [{ payload: { name: "A" }, result: { title: "A" } }],
      },
    },
  },
  {
    from: 2,
    collections: {
      notes: {
        toOlder: (row) => {
          const { heading, hidden } = v3.parse(row);
          return hidden ? null : { title: heading };
        },
        examples: [{ heading: "A" }],
      },
    },
    mutations: {
      "notes.create": {
        toNewer: (payload) => ({ heading: v2.parse(payload).title }),
        resultToOlder: (result) => ({ title: v3.parse(result).heading }),
        examples: [{ payload: { title: "A" }, result: { heading: "A" } }],
      },
    },
  },
];

function upsert(payload: unknown, collection = "notes"): WorkspaceChangeRecord {
  const at = { seq: 7, entityId: "n1", actorAccountId: "ada", createdAt: 1 };
  return { ...at, collection, op: "upsert", payload };
}

it("leaves everything as it is for the current version", () => {
  const adapter = createWorkspaceSyncAdapter(3, steps);
  const change = upsert({ heading: "Plan" });
  expect(adapter.change(change)).toEqual(change);
  const input = { mutationId: "m1", type: "notes.create", payload: { heading: "Plan" } };
  expect(adapter.mutation(input)).toEqual(input);
});

it("takes a row down through every step, and leaves other collections alone", () => {
  const change = upsert({ heading: "Plan" });
  expect(createWorkspaceSyncAdapter(2, steps).change(change).payload).toEqual({ title: "Plan" });
  expect(createWorkspaceSyncAdapter(1, steps).change(change).payload).toEqual({ name: "Plan" });
  const other = upsert({ any: 1 }, "labels");
  expect(createWorkspaceSyncAdapter(1, steps).change(other)).toEqual(other);
});

it("sends a deletion with the same sequence for a row the older version cannot show", () => {
  const adapter = createWorkspaceSyncAdapter(1, steps);
  const hidden = { heading: "Plan", hidden: true };
  expect(adapter.change(upsert(hidden))).toEqual({ ...upsert(null), op: "delete" });
  const snapshot = {
    mode: "snapshot",
    seq: 7,
    workspaceKey: "PAY",
    role: "member",
    collections: [{ collection: "notes", deferred: true, items: [hidden, { heading: "B" }] }],
  } as const;
  expect(
    adapter.pullOutput({
      ...snapshot,
      collections: snapshot.collections.map((entry) => ({ ...entry, items: [...entry.items] })),
    }),
  ).toEqual({
    ...snapshot,
    collections: [{ collection: "notes", deferred: true, items: [{ name: "B" }] }],
  });
});

it("renames a collection and its ids, also in a deletion, and converts a query result", () => {
  const adapter = createWorkspaceSyncAdapter(1, [
    {
      from: 1,
      collections: {
        entries: {
          olderName: "notes",
          entityIdToOlder: (id) => id.replace("note:", ""),
          toOlder: (row) => ({ name: v2.parse(row).title }),
          examples: [{ title: "A" }],
        },
      },
      mutations: {},
      queries: { "notes.get": { resultToOlder: (row) => ({ name: v2.parse(row).title }) } },
    },
  ]);
  const change = { ...upsert({ title: "A" }, "entries"), entityId: "note:n1" };
  expect(adapter.change(change)).toEqual(upsert({ name: "A" }));
  expect(adapter.change({ ...change, op: "delete", payload: null })).toEqual({
    ...upsert(null),
    op: "delete",
  });
  expect(adapter.queryResult("notes.get", { title: "A" })).toEqual({ name: "A" });
  expect(adapter.queryResult("notes.list", { title: "A" })).toEqual({ title: "A" });
});

it("answers an old client in its own shapes while the store sees current ones", async () => {
  const executeMutation = vi.fn(async () => ({
    mutationId: "m1",
    seq: 7,
    result: { heading: "Plan" },
    changes: [upsert({ heading: "Plan" })],
    deduplicated: false,
  }));
  const pull = vi.fn(async () => ({
    mode: "delta" as const,
    seq: 7,
    workspaceKey: "PAY",
    role: "member" as const,
    changes: [upsert({ heading: "Plan" })],
  }));
  const context = {
    kernel: { executeMutation, pull } as unknown as WorkspaceStoreKernel,
    accountId: "ada",
    adapter: createWorkspaceSyncAdapter(1, steps),
  };
  for (const recoveryGeneration of [1, undefined]) {
    await expect(
      call(
        workspaceSyncRouter.mutate,
        { recoveryGeneration, mutationId: "late", type: "notes.add", payload: { name: "Stale" } },
        { context: { ...context, recoveryGeneration: 2 } },
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  }
  expect(executeMutation).not.toHaveBeenCalled();
  const output = await call(
    workspaceSyncRouter.mutate,
    { mutationId: "m1", type: "notes.add", payload: { name: "Plan" } },
    { context },
  );
  expect(executeMutation).toHaveBeenCalledWith({
    accountId: "ada",
    contractVersion: 1,
    mutationId: "m1",
    type: "notes.create",
    payload: { heading: "Plan" },
  });
  expect(output.result).toEqual({ name: "Plan" });
  expect(output.changes[0]?.payload).toEqual({ name: "Plan" });
  expect(await call(workspaceSyncRouter.pull, { sinceSeq: 6 }, { context })).toMatchObject({
    changes: [{ seq: 7, payload: { name: "Plan" } }],
  });
});

it("advertises the recovery protocol and preserves the stamp on every initial frame", async () => {
  const { WORKSPACE_SYNC_PROTOCOL, workspacePullInputSchema } = await import("../sync-contract.ts");
  const { buildInitialSyncEvents } = await import("./workspace-sync-router.ts");
  expect(WORKSPACE_SYNC_PROTOCOL).toBe("sigo-workspace-sync.v9");
  expect(workspacePullInputSchema.parse({ sinceSeq: 92, recoveryGeneration: 2 })).toHaveProperty(
    "recoveryGeneration",
    2,
  );
  const events = buildInitialSyncEvents({
    mode: "snapshot",
    seq: 70,
    workspaceKey: "ABC",
    role: "owner",
    recoveryGeneration: 2,
    collections: [{ collection: "items", items: [{ id: "a" }] }],
  });
  expect(events).toHaveLength(4);
  for (const event of events) expect(event).toHaveProperty("recoveryGeneration", 2);
});
