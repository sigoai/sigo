import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { expect, it } from "vitest";

import { PROJECTS_SYNC_CONTRACT } from "./project-sync-contract.ts";
import { createProjectsWorkspaceModule, WorkspaceStoreKernel } from "./server.ts";

it("declares every synced collection and mutation in the Workspace sync contract", async () => {
  const module = createProjectsWorkspaceModule();
  expect(Object.keys(module.mutations ?? {}).toSorted()).toEqual(
    Object.keys(PROJECTS_SYNC_CONTRACT.mutations).toSorted(),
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
      Object.keys(PROJECTS_SYNC_CONTRACT.collections).toSorted(),
    );
  } finally {
    store.close();
  }
});
