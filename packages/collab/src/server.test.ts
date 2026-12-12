import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";

import {
  COLLAB_MAX_STATE_BYTES,
  COLLAB_REVISION_R2_THRESHOLD_BYTES,
  formatTaskDescriptionRoomId,
  markdownToYjsState,
  yjsStateToMarkdown,
} from "./schema.ts";
import {
  CollabRevisionStore,
  CollabRoomStorage,
  buildReplaceDocumentUpdate,
  checkMergedUpdateSize,
  type CollabBlobStoragePort,
} from "./server.ts";

function makeMemoryBlobs(): {
  readonly port: CollabBlobStoragePort;
  readonly map: Map<string, string>;
} {
  const map = new Map<string, string>();
  return {
    map,
    port: {
      put(key, value) {
        map.set(key, value);
        return Promise.resolve();
      },
      get(key) {
        return Promise.resolve(map.get(key) ?? null);
      },
      delete(key) {
        map.delete(key);
        return Promise.resolve();
      },
    },
  };
}

describe("@sigo/collab/server", () => {
  describe("CollabRoomStorage durability, compaction, and one-time seeding", () => {
    it("appends updates to SQLite log, restores from snapshot + log tail across reloads, and compacts log on save", () => {
      const sqlite = openNodeSqliteStore(":memory:");
      try {
        const storage = new CollabRoomStorage(sqlite);
        const liveDoc = new Y.Doc();

        // Simulate two sequential updates arriving from two editors before any compaction.
        const update1 = markdownToYjsState("# Draft\n\nFirst paragraph");
        storage.appendUpdate({
          update: update1,
          actorAccountId: "acct-alice",
          actorName: "Alice",
          now: 1_000,
        });
        Y.applyUpdate(liveDoc, update1);

        const replaceRes = buildReplaceDocumentUpdate(
          liveDoc,
          "# Draft\n\nFirst paragraph\n\nSecond paragraph",
        );
        storage.appendUpdate({
          update: replaceRes.update,
          actorAccountId: "acct-bob",
          actorName: "Bob",
          now: 2_000,
        });
        Y.applyUpdate(liveDoc, replaceRes.update);

        // Simulate eviction/restart BEFORE onSave compaction: fresh Y.Doc restores everything from log!
        const afterEvictionDoc = new Y.Doc();
        const loadedBeforeCompact = storage.loadIntoDoc(afterEvictionDoc);
        expect(loadedBeforeCompact.hasPersistedState).toBe(true);
        expect(loadedBeforeCompact.latestSeq).toBe(2);
        expect(loadedBeforeCompact.revisionDirty).toBe(true);
        expect(loadedBeforeCompact.revisionEditors).toEqual(["acct-alice", "acct-bob"]);
        expect(loadedBeforeCompact.revisionEditorNames).toEqual({
          "acct-alice": "Alice",
          "acct-bob": "Bob",
        });
        expect(yjsStateToMarkdown(Y.encodeStateAsUpdate(afterEvictionDoc))).toContain(
          "Second paragraph",
        );

        // Compact into snapshot (onSave), then append one more log entry after compaction.
        const compacted = storage.compact(liveDoc, 3_000);
        expect(compacted.compactedSeq).toBe(2);

        const update3 = buildReplaceDocumentUpdate(
          liveDoc,
          "# Draft\n\nFirst paragraph\n\nSecond paragraph\n\nThird paragraph",
        ).update;
        storage.appendUpdate({ update: update3, actorAccountId: "acct-alice", now: 4_000 });
        Y.applyUpdate(liveDoc, update3);

        // Reload again: combines compacted snapshot (seq 2) + log tail (seq 3).
        const afterWakeDoc = new Y.Doc();
        const loadedAfterWake = storage.loadIntoDoc(afterWakeDoc);
        expect(loadedAfterWake.hasPersistedState).toBe(true);
        expect(loadedAfterWake.latestSeq).toBe(3);
        expect(loadedAfterWake.revisionEditors).toEqual(["acct-alice", "acct-bob"]);
        expect(yjsStateToMarkdown(Y.encodeStateAsUpdate(afterWakeDoc))).toContain(
          "Third paragraph",
        );

        // Consuming pending revision returns both editors and their display names, then clears dirty flag.
        const consumed = storage.consumePendingRevision(5_000);
        expect(consumed).toEqual({
          editors: ["acct-alice", "acct-bob"],
          editorNames: { "acct-alice": "Alice", "acct-bob": "Bob" },
        });
        expect(storage.consumePendingRevision(6_000)).toBeNull();
      } finally {
        sqlite.close();
      }
    });

    it("seeds from markdown at most once when empty and never duplicates on subsequent loads or client-created docs", () => {
      const sqlite = openNodeSqliteStore(":memory:");
      try {
        const storage = new CollabRoomStorage(sqlite);
        const doc = new Y.Doc();

        const first = storage.seedOnceFromMarkdown(doc, "# From Bot\n\n- [ ] Check spec", 1_000);
        expect(first).toBe(true);
        expect(yjsStateToMarkdown(Y.encodeStateAsUpdate(doc))).toBe(
          "# From Bot\n\n- [ ] Check spec",
        );

        // Calling seedOnceFromMarkdown again does nothing (no duplication).
        const second = storage.seedOnceFromMarkdown(doc, "# From Bot\n\n- [ ] Check spec", 2_000);
        expect(second).toBe(false);
        expect(yjsStateToMarkdown(Y.encodeStateAsUpdate(doc))).toBe(
          "# From Bot\n\n- [ ] Check spec",
        );

        // Reloading into a fresh doc and attempting to seed again also does nothing.
        const reloaded = new Y.Doc();
        storage.loadIntoDoc(reloaded);
        expect(
          storage.seedOnceFromMarkdown(reloaded, "# From Bot\n\n- [ ] Check spec", 3_000),
        ).toBe(false);
        expect(yjsStateToMarkdown(Y.encodeStateAsUpdate(reloaded))).toBe(
          "# From Bot\n\n- [ ] Check spec",
        );
      } finally {
        sqlite.close();
      }
    });

    it("rejects updates that would push the merged Yjs state beyond 512 KB", () => {
      const doc = new Y.Doc();
      const smallUpdate = markdownToYjsState("Short description");
      const smallCheck = checkMergedUpdateSize(doc, smallUpdate, COLLAB_MAX_STATE_BYTES);
      expect(smallCheck.allowed).toBe(true);
      Y.applyUpdate(doc, smallUpdate);

      // Construct an update exceeding a tight cap (and verify default 512 KB cap as well).
      const largeText = "a".repeat(600 * 1024);
      const largeUpdate = markdownToYjsState(largeText);
      const overCap = checkMergedUpdateSize(doc, largeUpdate, COLLAB_MAX_STATE_BYTES);
      expect(overCap.allowed).toBe(false);
      expect(overCap.mergedBytes).toBeGreaterThan(COLLAB_MAX_STATE_BYTES);
      // Original doc remained unmodified by the size probe.
      expect(yjsStateToMarkdown(Y.encodeStateAsUpdate(doc))).toBe("Short description");
    });
  });

  describe("CollabRevisionStore inline and R2 overflow storage", () => {
    it("stores inline revisions, offloads oversized bodies to R2, lists descending, and purges cleanly", async () => {
      const sqlite = openNodeSqliteStore(":memory:");
      const blobs = makeMemoryBlobs();
      try {
        const store = new CollabRevisionStore(sqlite, {
          blobStorage: blobs.port,
          r2ThresholdBytes: COLLAB_REVISION_R2_THRESHOLD_BYTES,
        });
        const roomId = formatTaskDescriptionRoomId("task-1");

        const rev1 = await store.recordRevision({
          id: "rev-1",
          workspaceId: "ws-1",
          roomId,
          entityType: "task",
          entityId: "task-1",
          markdown: "Initial body",
          editorAccountIds: ["acct-alice"],
          editorNames: { "acct-alice": "Alice" },
          now: 10_000,
        });
        expect(rev1.revisionNumber).toBe(1);
        expect(rev1.editorNames).toEqual({ "acct-alice": "Alice" });
        expect(blobs.map.size).toBe(0);

        const largeMarkdown = `# Big spec\n\n${"x".repeat(COLLAB_REVISION_R2_THRESHOLD_BYTES + 1024)}`;
        const rev2 = await store.recordRevision({
          id: "rev-2",
          workspaceId: "ws-1",
          roomId,
          entityType: "task",
          entityId: "task-1",
          markdown: largeMarkdown,
          editorAccountIds: ["acct-alice", "acct-bob"],
          editorNames: { "acct-alice": "Alice", "acct-bob": "Bob" },
          now: 20_000,
        });
        expect(rev2.revisionNumber).toBe(2);
        expect(blobs.map.has("workspaces/ws-1/revisions/rev-2.md")).toBe(true);

        const list = store.listRevisions(roomId);
        expect(list.map((r) => r.id)).toEqual(["rev-2", "rev-1"]);
        expect(list[0]?.editorAccountIds).toEqual(["acct-alice", "acct-bob"]);
        expect(list[0]?.editorNames).toEqual({ "acct-alice": "Alice", "acct-bob": "Bob" });

        const detail1 = await store.getRevision("rev-1");
        expect(detail1?.markdown).toBe("Initial body");
        expect(detail1?.editorNames).toEqual({ "acct-alice": "Alice" });
        const detail2 = await store.getRevision("rev-2");
        expect(detail2?.markdown).toBe(largeMarkdown);
        expect(detail2?.editorNames).toEqual({ "acct-alice": "Alice", "acct-bob": "Bob" });

        await store.purgeEntityRevisions("task", "task-1");
        expect(store.listRevisions(roomId)).toEqual([]);
        expect(blobs.map.size).toBe(0);
      } finally {
        sqlite.close();
      }
    });
  });
});
