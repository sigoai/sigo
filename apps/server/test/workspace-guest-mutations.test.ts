import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { WorkspaceStoreKernel } from "@sigo/workspaces/server";
import { expect, it } from "vitest";

import { defaultWorkspaceContentModules } from "../src/workspace-store-wiring.ts";
import { WORKSPACE_SYNC_CONTRACT_PARTS } from "../src/workspace-sync-contract.ts";

/** Every synced mutation a Guest may send. Opening one to Guests is a decision: add it here. */
const GUEST_MUTATIONS: ReadonlySet<string> = new Set([
  "tasks.postComment",
  "tasks.editComment",
  "tasks.deleteComment",
  "tasks.restoreComment",
  "tasks.setCommentThreadResolution",
  "tasks.setCommentReaction",
  "tasks.setFollowing",
  "tasks.markUpdatesRead",
  "tasks.undoMarkUpdatesRead",
]);

it("refuses a Guest every synced mutation that is not opened to Guests", async () => {
  const store = openNodeSqliteStore(":memory:");
  try {
    const kernel = new WorkspaceStoreKernel({
      store,
      modules: defaultWorkspaceContentModules({ DB: {} as D1Database }),
    });
    await kernel.applyRosterSnapshot(
      {
        workspaceId: "ws-1",
        workspaceKey: "PAY",
        rosterVersion: 1,
        deletedAt: null,
        members: [
          { accountId: "owner", role: "owner" },
          { accountId: "guest", role: "guest" },
        ],
      },
      { init: true },
    );

    const types = WORKSPACE_SYNC_CONTRACT_PARTS.flatMap((part) => Object.keys(part.mutations));
    expect(types).toContain("tasks.create");
    const refusals = await Promise.all(
      types.map(async (type) => {
        const error: unknown = await kernel
          .executeMutation({ accountId: "guest", mutationId: `guest-${type}`, type, payload: {} })
          .then(
            () => null,
            (reason: unknown) => reason,
          );
        return { type, error };
      }),
    );
    const refused = refusals.filter(
      ({ error }) =>
        error instanceof Error &&
        "code" in error &&
        error.code === "GUEST_READ_ONLY" &&
        error.message === "Guests can only view and comment in this Workspace.",
    );
    expect(refused.map(({ type }) => type)).toEqual(
      types.filter((type) => !GUEST_MUTATIONS.has(type)),
    );
  } finally {
    store.close();
  }
});
