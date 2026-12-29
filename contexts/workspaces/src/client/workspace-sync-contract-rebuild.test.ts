import "fake-indexeddb/auto";
import { createIndexedDbSyncStorage, openSyncSession, syncDbName } from "@sigo/sync-client";
import { IDBFactory } from "fake-indexeddb";
import { expect, it } from "vitest";

import { WORKSPACE_SYNC_CONTRACT_VERSION } from "../contract/sync-contract-version.ts";
import { createTestHarness, itemsDescriptor } from "./testing/workspace-sync-harness.ts";
import {
  isOutdatedWorkspaceChange,
  openWorkspaceSyncSession,
  type WorkspaceMutationRejection,
} from "./workspace-sync-client.ts";
import { workspaceSyncDbName, workspaceSyncMetadataFields } from "./workspace-sync-idb.ts";
import { workspaceMutationRejectionSchema } from "./workspace-sync-outbox.ts";

// Replicas belong to one contract version (ADR-0090): another version discards the cached rows and
// never replays queued changes, but keeps their content for the person to copy.

const serviceOrigin = "https://api.test";
const workspaceId = "ws-1";
const scope = { serviceOrigin, accountId: "alice", kind: "workspace", id: workspaceId };
const unownedDb = `sigo-workspace-sync:v1:${encodeURIComponent(serviceOrigin)}:${workspaceId}`;

/** Leaves the database of an older client behind: one cached row and one change it never sent. */
async function writeOldReplica(
  indexedDB: IDBFactory,
  dbName: string,
  contractVersion: number | undefined,
): Promise<void> {
  const storage = createIndexedDbSyncStorage({
    dbName,
    scopeId: workspaceId,
    indexedDB,
    metadataFields: workspaceSyncMetadataFields,
  });
  await storage.saveSnapshot({
    seq: 40,
    scopeKey: "PAY",
    role: "owner",
    collections: { items: [{ id: "item-1", number: 1, name: "Old shape" }] },
  });
  storage.close();
  const old = openSyncSession({
    scope,
    replica: { dbName, metadataFields: workspaceSyncMetadataFields },
    indexedDB,
    contractVersion,
    broadcastChannel: null,
    autoReconnect: false,
    collections: [],
    transport: {
      connect: () => Promise.reject(new Error("Offline")),
      createHttpClient: () => {
        throw new Error("Offline");
      },
      decodeEvent: () => undefined,
    },
  });
  const queued = old
    .mutate({
      mutationId: "offline-create",
      type: "items.create",
      payload: { id: "draft", title: "Written offline" },
    })
    .catch(() => undefined);
  await expect.poll(() => old.getPendingCount()).toBe(1);
  old.close();
  await queued;
}

async function databaseNames(indexedDB: IDBFactory): Promise<(string | undefined)[]> {
  return (await indexedDB.databases()).map(({ name }) => name);
}

it.each([
  [
    "the account-scoped v5 replica",
    `sigo-workspace-sync:v5:${encodeURIComponent(serviceOrigin)}:alice:${workspaceId}`,
    5,
  ],
  ["the account replica without a version", syncDbName(scope), undefined],
  ["a replica that recorded its version", syncDbName(scope), 1],
])(
  "replaces %s with a fresh snapshot and keeps its queued change",
  async (_name, dbName, version) => {
    const harness = createTestHarness();
    const indexedDB = new IDBFactory();
    await writeOldReplica(indexedDB, dbName, version);
    await harness.kernel.applyRosterSnapshot({
      workspaceId,
      workspaceKey: "PAY",
      rosterVersion: 1,
      deletedAt: null,
      members: [{ accountId: "alice", role: "owner" }],
    });
    await harness.kernel.executeMutation({
      accountId: "alice",
      mutationId: "seed",
      type: "items.create",
      payload: { id: "item-1", title: "Current shape" },
    });
    const rejected: WorkspaceMutationRejection[] = [];
    const options = {
      workspaceId,
      serviceOrigin,
      accountId: "alice",
      getToken: () => "tok-alice",
      collections: [itemsDescriptor],
      indexedDB,
      broadcastChannel: null,
      autoReconnect: false,
      connectWebSocket: harness.connectAs("alice"),
      fetch: harness.fetchAs("alice"),
      onMutationRejected: (rejection: WorkspaceMutationRejection) => rejected.push(rejection),
    };
    harness.setOnline(false);
    const session = openWorkspaceSyncSession(options);
    try {
      await session.localReady;
      // Sequence 0 is what the first-load view shows progress for.
      expect(session.getSeq()).toBe(0);
      expect(session.getCollection(itemsDescriptor).list()).toEqual([]);
      expect(session.getPendingCount()).toBe(0);
      const outdated = {
        mutationId: "offline-create",
        type: "items.create",
        payload: { id: "draft", title: "Written offline" },
        code: "INVALID_MUTATION",
        reason: expect.stringContaining("older version of Sigo"),
        data: { reason: "outdated_change" },
      };
      expect(rejected).toEqual([outdated]);
      expect(rejected.map(isOutdatedWorkspaceChange)).toEqual([true]);
      expect(await databaseNames(indexedDB)).toEqual([
        workspaceSyncDbName(serviceOrigin, workspaceId, "alice"),
      ]);

      await expect.poll(() => session.getStatus()).toBe("disconnected");
      harness.setOnline(true);
      session.reconnect();
      await session.ready;
      await session.waitForOutboxIdle();
      const items = session.getCollection(itemsDescriptor);
      expect(items.list().map(({ title }) => title)).toEqual(["Current shape"]);
      expect(harness.sentMutationCounts.get("offline-create")).toBeUndefined();
      session.close();

      const reopened = openWorkspaceSyncSession(options);
      await reopened.ready;
      expect(rejected).toHaveLength(1);
      expect(await reopened.listArchivedMutations?.()).toEqual([outdated]);
      expect(harness.sentMutationCounts.get("offline-create")).toBeUndefined();
      reopened.close();
    } finally {
      session.close();
      harness.close();
    }
  },
);

it("names the replica by contract version and Account", () => {
  expect(workspaceSyncDbName(serviceOrigin, workspaceId, "alice")).toBe(
    `sigo-workspace-sync:v${String(WORKSPACE_SYNC_CONTRACT_VERSION)}:https%3A%2F%2Fapi.test:alice:ws-1`,
  );
});

it.each([false, true])(
  "never adopts an unscoped database (previously claimed: %s)",
  async (claimed) => {
    const indexedDB = new IDBFactory();
    await writeOldReplica(indexedDB, unownedDb, undefined);
    if (claimed) {
      const claim = indexedDB.open(unownedDb);
      await new Promise<void>((resolve) => {
        claim.addEventListener("success", () => {
          const tx = claim.result.transaction("meta", "readwrite");
          tx.objectStore("meta").put({ key: "replica_owner", accountId: "alice" });
          tx.addEventListener("complete", () => {
            claim.result.close();
            resolve();
          });
        });
      });
    }
    const rejected: WorkspaceMutationRejection[] = [];
    const bob = openWorkspaceSyncSession({
      workspaceId,
      serviceOrigin,
      accountId: "bob",
      getToken: () => "tok-bob",
      collections: [itemsDescriptor],
      indexedDB,
      broadcastChannel: null,
      autoReconnect: false,
      connectWebSocket: () => Promise.reject(new Error("Offline")),
      onMutationRejected: (rejection) => rejected.push(rejection),
    });
    await bob.localReady;
    bob.close();
    expect(rejected).toEqual([]);
    expect(await databaseNames(indexedDB)).toContain(unownedDb);
  },
);

it("knows an outdated change by its data, and one that an earlier version stored by its text", () => {
  const refusal = { mutationId: "m", type: "items.create", payload: {}, code: "INVALID_MUTATION" };
  const isOutdated = (rest: { readonly reason: string; readonly data?: unknown }) =>
    isOutdatedWorkspaceChange(workspaceMutationRejectionSchema.parse({ ...refusal, ...rest }));
  // Releases before SIGO-1369 stored exactly this.
  const stored =
    "This change was made with an older version of Sigo and was not synced. Make it again if you still need it.";
  expect(isOutdated({ reason: stored })).toBe(true);
  expect(isOutdated({ reason: "Other words", data: { reason: "outdated_change" } })).toBe(true);
  expect(isOutdated({ reason: "Name is required" })).toBe(false);
  expect(isOutdated({ reason: stored, data: { reason: "task_deleted" } })).toBe(false);
});
