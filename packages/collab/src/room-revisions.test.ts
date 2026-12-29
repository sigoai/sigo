import { openNodeSqliteStore } from "@sigo/sqlite-store";
import { expect, it } from "vitest";
import * as Y from "yjs";

import { restoreCollabRevision, type RevisionRestoreHost } from "./room-revisions.ts";
import { RoomSnapshots } from "./room-snapshots.ts";
import type { CollabRoomIdentity } from "./room-support.ts";
import { COLLAB_MAX_STATE_BYTES, COLLAB_XML_FRAGMENT_NAME } from "./schema.ts";
import { CollabRevisionStore, CollabRoomStorage, yDocToMarkdown } from "./server.ts";
import { yDocReadTitle, yDocSetTitle } from "./title-fragment.ts";

const identity: CollabRoomIdentity = {
  workspaceId: "workspace",
  entityType: "document",
  bodyKind: "body",
  roomId: "document-body:article",
  entityId: "article",
};

function fixture(now = () => 10, idleMs = 100) {
  const room = openNodeSqliteStore(":memory:");
  const workspace = openNodeSqliteStore(":memory:");
  const storage = new CollabRoomStorage(room);
  const blobs = new Map<string, string>();
  let offline = false;
  const revisions = new CollabRevisionStore(workspace, {
    r2ThresholdBytes: 1,
    blobStorage: {
      async put(key, body) {
        if (offline) throw new Error("Storage offline.");
        blobs.set(key, body);
      },
      async get(key) {
        return blobs.get(key) ?? null;
      },
      async delete(key) {
        blobs.delete(key);
      },
    },
  });
  const document = new Y.Doc();
  storage.seedOnce(document, { markdown: "Beta", title: "Article" }, 1, null);
  const host: RevisionRestoreHost = {
    document,
    collabStorage: storage,
    resolveIdentity: () => identity,
    readRevision: (owner, id) => revisions.getRevision(id, owner.roomId),
    maxStateBytes: () => COLLAB_MAX_STATE_BYTES,
    isPurged: () => false,
    now,
    flushMarkdownSnapshotIfDirty: async () => {},
    recordRevision: (owner, input) => revisions.recordRevision({ ...owner, ...input, now: 10 }),
  };
  const snapshots = () =>
    new RoomSnapshots({
      ...host,
      getDocument: () => document,
      currentGeneration: () => 1,
      snapshotDebounceMs: () => 10,
      revisionIdleMs: () => idleMs,
      compactionIdleMs: () => 100,
      compactionThresholdBytes: () => COLLAB_MAX_STATE_BYTES,
      writeMarkdownSnapshot: async () => {},
      compactGenerationIfNeeded: async () => false,
      reportRoomMetrics: () => {},
      getAlarm: async () => null,
      setAlarm: async () => {},
      deleteAlarm: async () => {},
      getConnections: () => [],
      setRoomOpenState: async () => {},
    });
  function edit(at = 4) {
    const before = Y.encodeStateVector(document);
    const paragraph = document.getXmlFragment(COLLAB_XML_FRAGMENT_NAME).get(0);
    if (!(paragraph instanceof Y.XmlElement)) throw new Error("Expected paragraph.");
    const text = paragraph.get(0);
    if (!(text instanceof Y.XmlText)) throw new Error("Expected text.");
    text.insert(2, "!");
    yDocSetTitle(document, "New title");
    storage.appendUpdate({
      update: Y.encodeStateAsUpdate(document, before),
      actorAccountId: "bob",
      actorName: "Bob",
      now: at,
    });
  }
  return {
    host,
    snapshots,
    edit,
    list: () => revisions.listRevisions(identity.roomId).revisions,
    setOffline: (value: boolean) => {
      offline = value;
    },
    close: () => {
      document.destroy();
      workspace.close();
      room.close();
    },
  };
}

it("retries an unavailable start on wake without blocking the room or duplicating history", async () => {
  const room = fixture();
  try {
    room.setOffline(true);
    await room.snapshots().recordStart();
    expect(room.list()).toEqual([]);
    expect(yDocToMarkdown(room.host.document)).toBe("Beta");
    room.setOffline(false);
    await room.snapshots().recordStart();
    await room.snapshots().recordStart();
    expect(room.list()).toMatchObject([{ cause: "start" }]);
    const [start] = room.list();
    if (!start) throw new Error("Expected a starting revision.");
    expect(await room.host.readRevision(identity, start.id)).toMatchObject({ title: "Article" });
  } finally {
    room.close();
  }
});

it("rejects unavailable or oversized restores without losing edits and restores the pending version through Undo", async () => {
  const room = fixture();
  try {
    await room.snapshots().recordStart();
    const [start] = room.list();
    if (!start) throw new Error("Expected a starting revision.");
    room.edit();
    const input = { revisionId: start.id, actorAccountId: "alice", actorName: "Alice" };
    const { host } = room;
    await expect(
      restoreCollabRevision({ ...host, reserveWrite: async () => false }, input),
    ).resolves.toMatchObject({ ok: false, code: "write_unavailable" });
    const oversized = await host.recordRevision(identity, {
      body: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            attrs: { blockId: "huge" },
            content: [{ type: "text", text: "x".repeat(COLLAB_MAX_STATE_BYTES) }],
          },
        ],
      },
      title: "Too big",
      editorAccountIds: [],
      cause: "edit",
      restoredFromId: null,
      restoredFromCreatedAt: null,
    });
    if (!oversized) throw new Error("Expected an oversized target.");
    await expect(
      restoreCollabRevision(host, { ...input, revisionId: oversized.id }),
    ).resolves.toMatchObject({ ok: false, code: "size_limit_exceeded" });
    expect(room.list()).toHaveLength(2);
    expect(yDocToMarkdown(host.document)).toBe("Be!ta");
    const restored = await restoreCollabRevision(host, input);
    if (!restored.ok || !restored.undoRevisionId) throw new Error("Expected an Undo target.");
    expect(yDocToMarkdown(host.document)).toBe("Beta");
    expect(yDocReadTitle(host.document)).toBe("Article");
    expect(room.list()).toMatchObject([
      {
        cause: "restore",
        restoredFromId: start.id,
        restoredFromCreatedAt: start.createdAt,
        editors: [{ name: "Alice" }],
      },
      { cause: "edit", id: restored.undoRevisionId, editors: [{ name: "Bob" }] },
      { id: oversized.id },
      { cause: "start" },
    ]);
    await restoreCollabRevision(host, { ...input, revisionId: restored.undoRevisionId });
    expect(yDocToMarkdown(host.document)).toBe("Be!ta");
    expect(yDocReadTitle(host.document)).toBe("New title");
    expect(room.list()).toHaveLength(5);
  } finally {
    room.close();
  }
});

it("closes continuous edits at 30 minutes across wakes and resets the five-minute idle clock", async () => {
  const minute = 60_000;
  let now = 0;
  const room = fixture(() => now, 5 * minute);
  try {
    for (let i = 0; i < 30; i += 4) {
      now = i * minute;
      room.edit(now);
      await room.snapshots().alarm();
    }
    now = 30 * minute - 1;
    await room.snapshots().alarm();
    expect(room.list()).toHaveLength(0);
    now++;
    await room.snapshots().alarm();
    expect(room.list()).toHaveLength(1);
    room.edit(now);
    now += 5 * minute - 1;
    await room.snapshots().alarm();
    expect(room.list()).toHaveLength(1);
    now++;
    await room.snapshots().alarm();
    expect(room.list()).toHaveLength(2);
  } finally {
    room.close();
  }
});
