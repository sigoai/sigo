import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it } from "vitest";

import { DOCUMENTS_SYNC_CONTRACT } from "./document-sync-contract.ts";
import { createWorkspaceDocumentsModule } from "./server.ts";

it("declares every synced collection and mutation in the Workspace sync contract", async () => {
  const module = createWorkspaceDocumentsModule();
  expect(Object.keys(module.mutations ?? {}).toSorted()).toEqual(
    Object.keys(DOCUMENTS_SYNC_CONTRACT.mutations).toSorted(),
  );

  const store = openNodeSqliteStore(":memory:");
  try {
    const kernel = new WorkspaceStoreKernel({ verifyOutgoing: true, store, modules: [module] });
    await kernel.applyRosterSnapshot(
      {
        workspaceId: "ws-1",
        workspaceKey: "PAY",
        rosterVersion: 1,
        deletedAt: null,
        members: [{ accountId: "owner-1", role: "owner", name: "Ada" }],
      },
      { init: true },
    );
    const pulled = await kernel.pull({ accountId: "owner-1", sinceSeq: 0 });
    if (pulled.mode !== "snapshot") throw new Error("Expected a snapshot.");
    expect(pulled.collections.map(({ collection }) => collection).toSorted()).toEqual(
      Object.keys(DOCUMENTS_SYNC_CONTRACT.collections).toSorted(),
    );
  } finally {
    store.close();
  }
});
