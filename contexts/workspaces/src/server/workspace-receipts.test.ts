import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { expect, it } from "vitest";

import { WorkspaceStoreKernel } from "./workspace-store-kernel.ts";

it("only replays a receipt for its recovery generation, actor and mutation type", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    let generation = 1;
    const kernel = new WorkspaceStoreKernel({
      store,
      modules: [
        {
          name: "notes",
          mutations: {
            "notes.create": (ctx) =>
              ctx.emitChange({ op: "delete", entityId: "id", collection: "notes", payload: null }),
          },
        },
      ],
      recoveryGeneration: () => generation,
    });
    await kernel.applyRosterSnapshot(
      {
        workspaceId: "w",
        workspaceKey: "PAY",
        rosterVersion: 1,
        deletedAt: null,
        members: [
          { accountId: "owner", role: "owner" },
          { accountId: "peer", role: "member" },
        ],
      },
      { init: true },
    );
    const mutation = {
      accountId: "owner",
      mutationId: "same",
      type: "notes.create",
      payload: { id: "a", title: "One" },
    };
    await kernel.executeMutation(mutation);
    expect(kernel.hasMutationReceipt("same", "owner", "notes.create")).toBe(true);
    await expect(kernel.executeMutation({ ...mutation, accountId: "peer" })).rejects.toMatchObject({
      code: "INVALID_MUTATION",
    });
    await expect(
      kernel.executeMutation({ ...mutation, type: "notes.delete" }),
    ).rejects.toMatchObject({ code: "INVALID_MUTATION" });
    generation = 2;
    expect(kernel.hasMutationReceipt("same", "owner", "notes.create")).toBe(false);
    const current = { ...mutation, payload: { id: "b", title: "Two" } };
    expect(await kernel.executeMutation(current)).toMatchObject({
      deduplicated: false,
      mutationId: "same",
      seq: 2,
    });
    expect(await kernel.executeMutation(current)).toMatchObject({
      deduplicated: true,
      mutationId: "same",
      seq: 2,
    });
  } finally {
    store.close();
  }
});
