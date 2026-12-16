import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";

import {
  DOCUMENT_OFFLINE_RECENT_MAX_AGE_MS,
  DOCUMENT_OFFLINE_RECENT_MAX_COUNT,
  clearAllDocumentOfflineReasons,
  clearWorkspaceDocumentOfflineReasons,
  createIndexedDbDocumentOfflineReasonsPersistence,
  createWorkspaceDocumentOfflineReasonsStore,
  hasAnyOfflineReason,
  isDocumentOfflineReady,
} from "../client.ts";
import { createDocumentId, createWorkspaceDocumentListItem } from "../contract.ts";

function makeDoc(
  title: string,
  overrides: Partial<ReturnType<typeof createWorkspaceDocumentListItem>> = {},
) {
  const id = overrides.id ?? createDocumentId();
  return {
    ...createWorkspaceDocumentListItem({ id, title }, 1_000, "owner"),
    ...overrides,
  };
}

describe("document_offline_reasons device-only store (SIGO-800)", () => {
  it("retains a Document while any reason holds and evicts only when all reasons drop", async () => {
    const dbName = `sigo-offline-reasons-test-${crypto.randomUUID()}`;
    const persistence = createIndexedDbDocumentOfflineReasonsPersistence(dbName);
    const store = createWorkspaceDocumentOfflineReasonsStore({
      workspaceId: "ws-1",
      persistence,
    });
    await store.hydrate();

    const parent = makeDoc("Parent");
    const child = makeDoc("Child", { parentId: parent.id });
    const grandchild = makeDoc("Grandchild", { parentId: child.id });
    const sibling = makeDoc("Sibling");
    const docs = [parent, child, grandchild, sibling];

    // Open parent -> retained via recent, initially not complete until synced.
    const openParent = await store.recordOpened(parent.id, { now: 10_000 });
    expect(openParent.record.recentAt).toBe(10_000);
    expect(openParent.record.downloadState).toBe("none");
    expect(store.isOfflineReady(parent.id)).toBe(false);

    // Mark parent download complete -> now offline ready.
    await store.markDownloadState(parent.id, "complete", { syncedAt: 10_500 });
    expect(store.isOfflineReady(parent.id)).toBe(true);
    expect(store.get(parent.id)?.lastSyncedAt).toBe(10_500);

    // Refreshing an already-complete Document never downgrades it back to downloading.
    await store.markDownloadState(parent.id, "downloading");
    expect(store.get(parent.id)?.downloadState).toBe("complete");
    expect(store.isOfflineReady(parent.id)).toBe(true);

    // Pin parent -> child and grandchild inherit and need download; parent is already complete.
    const pinResult = await store.setPinned(parent.id, true, docs, { now: 11_000 });
    expect(pinResult.evictedDocumentIds).toEqual([]);
    expect(new Set(pinResult.needsDownloadIds)).toEqual(new Set([child.id, grandchild.id]));
    expect(store.get(parent.id)?.pinned).toBe(true);
    expect(store.get(child.id)?.inheritedFrom).toEqual([parent.id]);
    expect(store.get(grandchild.id)?.inheritedFrom).toEqual([parent.id]);
    expect(store.get(sibling.id)).toBeUndefined();

    // Child starts downloading (interrupted) -> NOT offline ready; grandchild completes -> offline ready.
    await store.markDownloadState(child.id, "downloading");
    await store.markDownloadState(grandchild.id, "complete", { syncedAt: 11_500 });
    expect(store.isOfflineReady(child.id)).toBe(false);
    expect(store.isOfflineReady(grandchild.id)).toBe(true);

    // Also pin grandchild explicitly so unpinning parent keeps grandchild.
    await store.setPinned(grandchild.id, true, docs, { now: 12_000 });

    // Unpin parent -> parent stays via recent, grandchild stays via own pin, child has zero reasons and evicts.
    const unpinResult = await store.setPinned(parent.id, false, docs, { now: 13_000 });
    expect(unpinResult.evictedDocumentIds).toEqual([child.id]);
    expect(store.get(child.id)).toBeUndefined();
    expect(store.get(parent.id)?.pinned).toBe(false);
    expect(store.get(parent.id)?.recentAt).toBe(10_000);
    expect(store.isOfflineReady(parent.id)).toBe(true);
    expect(store.get(grandchild.id)?.pinned).toBe(true);
    expect(store.get(grandchild.id)?.inheritedFrom).toEqual([]);
    expect(store.isOfflineReady(grandchild.id)).toBe(true);
  });

  it("prunes recent entries only when beyond BOTH 50 most recent AND 30 days, preserving pinned/inherited docs", async () => {
    const dbName = `sigo-offline-reasons-prune-${crypto.randomUUID()}`;
    const persistence = createIndexedDbDocumentOfflineReasonsPersistence(dbName);
    const store = createWorkspaceDocumentOfflineReasonsStore({
      workspaceId: "ws-prune",
      persistence,
    });
    await store.hydrate();

    const now = 100 * 24 * 60 * 60 * 1000;
    const withinWindow = now - 10 * 24 * 60 * 60 * 1000;
    const expiredBase = now - DOCUMENT_OFFLINE_RECENT_MAX_AGE_MS - 5 * 24 * 60 * 60 * 1000;

    // 1. 60 Documents all opened within 30 days -> ALL 60 stay retained.
    const freshDocs = Array.from({ length: DOCUMENT_OFFLINE_RECENT_MAX_COUNT + 10 }, (_, i) =>
      makeDoc(`Fresh ${i}`),
    );
    for (const [i, doc] of freshDocs.entries()) {
      await store.recordOpened(doc.id, {
        now: withinWindow + i * 1_000,
        pruneNow: now,
        markComplete: true,
      });
    }
    expect(store.list().length).toBe(DOCUMENT_OFFLINE_RECENT_MAX_COUNT + 10);

    // 2. Fresh store with 55 Documents all older than 30 days:
    //    oldest 5 exceed both thresholds -> 4 unpinned evict, 1 pinned loses recentAt but stays retained!
    const store2 = createWorkspaceDocumentOfflineReasonsStore({
      workspaceId: "ws-prune-expired",
      persistence,
    });
    await store2.hydrate();

    const oldDocs = Array.from({ length: DOCUMENT_OFFLINE_RECENT_MAX_COUNT + 5 }, (_, i) =>
      makeDoc(`Old ${i}`),
    );
    for (const [i, doc] of oldDocs.entries()) {
      await store2.recordOpened(doc.id, {
        now: expiredBase + i * 1_000,
        pruneNow: expiredBase + i * 1_000,
        markComplete: true,
      });
    }
    const oldestDoc = oldDocs.at(0);
    expect(oldestDoc).toBeDefined();
    if (!oldestDoc) return;
    // Pin the very oldest doc before pruning at `now`.
    await store2.setPinned(oldestDoc.id, true, oldDocs, { now: expiredBase + 100_000 });

    const reconcile = await store2.reconcileTree(oldDocs, { now });
    const expectedEvicted = oldDocs.slice(1, 5).map((d) => d.id);
    expect(new Set(reconcile.evictedDocumentIds)).toEqual(new Set(expectedEvicted));

    // Oldest doc (index 0) was pinned -> recentAt cleared, still retained and offline-ready!
    const pinnedOld = store2.get(oldestDoc.id);
    expect(pinnedOld).toBeDefined();
    expect(pinnedOld?.recentAt).toBeNull();
    expect(pinnedOld?.pinned).toBe(true);
    expect(hasAnyOfflineReason(pinnedOld!)).toBe(true);
    expect(isDocumentOfflineReady(pinnedOld)).toBe(true);

    // Top 50 most recent (indices 5..54) still keep recentAt even though >30 days old.
    for (const doc of oldDocs.slice(5)) {
      expect(store2.get(doc.id)?.recentAt).not.toBeNull();
    }
  });

  it("recomputes inherited reasons on tree moves and persists across reloads & workspace cleanup", async () => {
    const dbName = `sigo-offline-reasons-move-${crypto.randomUUID()}`;
    const persistence = createIndexedDbDocumentOfflineReasonsPersistence(dbName);
    const store = createWorkspaceDocumentOfflineReasonsStore({
      workspaceId: "ws-a",
      persistence,
    });
    await store.hydrate();

    const pinnedRoot = makeDoc("Pinned Root");
    const otherRoot = makeDoc("Other Root");
    const movable = makeDoc("Movable", { parentId: otherRoot.id });
    const movableChild = makeDoc("Movable Child", { parentId: movable.id });
    const initialDocs = [pinnedRoot, otherRoot, movable, movableChild];

    await store.setPinned(pinnedRoot.id, true, initialDocs, { now: 1_000 });
    await store.markDownloadState(pinnedRoot.id, "complete", { syncedAt: 1_100 });
    expect(store.get(movable.id)).toBeUndefined();

    // Move `movable` under `pinnedRoot` -> both `movable` and `movableChild` gain inherited reason + need download.
    const movedInDocs = [
      pinnedRoot,
      otherRoot,
      { ...movable, parentId: pinnedRoot.id },
      movableChild,
    ];
    const afterMoveIn = await store.reconcileTree(movedInDocs, { now: 2_000 });
    expect(new Set(afterMoveIn.needsDownloadIds)).toEqual(new Set([movable.id, movableChild.id]));
    expect(store.get(movable.id)?.inheritedFrom).toEqual([pinnedRoot.id]);
    expect(store.get(movableChild.id)?.inheritedFrom).toEqual([pinnedRoot.id]);

    await store.markDownloadState(movable.id, "complete", { syncedAt: 2_100 });
    await store.markDownloadState(movableChild.id, "complete", { syncedAt: 2_200 });

    // Reload from IndexedDB -> state survives intact.
    const reloaded = createWorkspaceDocumentOfflineReasonsStore({
      workspaceId: "ws-a",
      persistence,
    });
    await reloaded.hydrate();
    expect(reloaded.isOfflineReady(pinnedRoot.id)).toBe(true);
    expect(reloaded.isOfflineReady(movable.id)).toBe(true);
    expect(reloaded.isOfflineReady(movableChild.id)).toBe(true);

    // Move `movable` back out -> both `movable` and `movableChild` lose last reason and evict.
    const afterMoveOut = await reloaded.reconcileTree(initialDocs, { now: 3_000 });
    expect(new Set(afterMoveOut.evictedDocumentIds)).toEqual(
      new Set([movable.id, movableChild.id]),
    );
    expect(reloaded.get(movable.id)).toBeUndefined();
    expect(reloaded.get(movableChild.id)).toBeUndefined();

    // Add a second workspace and verify scoped vs global cleanup.
    const storeB = createWorkspaceDocumentOfflineReasonsStore({
      workspaceId: "ws-b",
      persistence,
    });
    await storeB.hydrate();
    const docB = makeDoc("Doc B");
    await storeB.recordOpened(docB.id, { now: 4_000, markComplete: true });

    await clearWorkspaceDocumentOfflineReasons("ws-a", persistence);
    const reloadedA = createWorkspaceDocumentOfflineReasonsStore({
      workspaceId: "ws-a",
      persistence,
    });
    await reloadedA.hydrate();
    expect(reloadedA.list()).toEqual([]);

    const reloadedB = createWorkspaceDocumentOfflineReasonsStore({
      workspaceId: "ws-b",
      persistence,
    });
    await reloadedB.hydrate();
    expect(reloadedB.isOfflineReady(docB.id)).toBe(true);

    await clearAllDocumentOfflineReasons(persistence);
    const reloadedBAfterSignOut = createWorkspaceDocumentOfflineReasonsStore({
      workspaceId: "ws-b",
      persistence,
    });
    await reloadedBAfterSignOut.hydrate();
    expect(reloadedBAfterSignOut.list()).toEqual([]);
  });
});
