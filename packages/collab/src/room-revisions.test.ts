import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";
import { expect, it, vi } from "vitest";
import * as Y from "yjs";

import { TaskRoomWriteQueue } from "./room-description-conversion.ts";
import { restoreCollabRevision, type RevisionRestoreHost } from "./room-revisions.ts";
import { RoomSnapshots } from "./room-snapshots.ts";
import type { CollabRoomIdentity } from "./room-support.ts";
import { parseCollabRoomId, COLLAB_MAX_STATE_BYTES, COLLAB_XML_FRAGMENT_NAME } from "./schema.ts";
import {
  COLLAB_REVISIONS_MIGRATIONS,
  CollabRevisionStore,
  CollabRoomStorage,
  yDocToMarkdown,
} from "./server.ts";
import { yDocReadTitle, yDocSetTitle } from "./title-fragment.ts";

const identity: CollabRoomIdentity = {
  workspaceId: "workspace",
  entityType: "document",
  bodyKind: "body",
  roomId: "document-body:article",
  entityId: "article",
};

function fixture(now = () => 10, idleMs = 100, owner: CollabRoomIdentity = identity) {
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
  storage.seedOnce(
    document,
    { markdown: "Beta", ...(owner.entityType === "document" && { title: "Article" }) },
    1,
    null,
  );
  const host: RevisionRestoreHost = {
    document,
    collabStorage: storage,
    resolveIdentity: () => owner,
    readRevision: (owner, id) => revisions.getRevision(id, owner.roomId),
    maxStateBytes: () => COLLAB_MAX_STATE_BYTES,
    isPurged: () => false,
    now,
    scheduleAlarm: async () => {},
    flushMarkdownSnapshotIfDirty: async () => {},
    recordRevision: (owner, input) => revisions.recordRevision({ ...owner, ...input, now: 10 }),
  };
  const taskWrites = new TaskRoomWriteQueue();
  const snapshots = (options: Partial<ConstructorParameters<typeof RoomSnapshots>[0]> = {}) =>
    new RoomSnapshots({
      ...host,
      taskWrites,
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
      ...options,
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
    workspace,
    blobs,
    revisions,
    host,
    snapshots,
    taskWrites,
    edit,
    list: () => revisions.listRevisions(owner.roomId).revisions,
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

it("closes history after the last queued edit and before edits from a new session", async () => {
  const room = fixture();
  const admitted = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let reopened = false;
  const snapshots = room.snapshots({
    getConnections: () => (reopened ? [{ id: "new", readyState: 1 }] : []),
    async writeMarkdownSnapshot() {
      started.resolve();
      await release.promise;
    },
  });
  try {
    room.edit();
    const last = room.taskWrites.enqueue(async () => {
      await admitted.promise;
      room.edit(5);
    });
    const closing = snapshots.flushIfRoomEmpty("old");
    admitted.resolve();
    await last;
    await started.promise;
    reopened = true;
    const next = room.taskWrites.enqueue(() => room.edit(11));
    release.resolve();
    await Promise.all([closing, next]);
    const [revision] = room.list();
    if (!revision) throw new Error("Expected a closed revision.");
    const saved = await room.revisions.getRevision(revision.id);
    expect(saved?.body.content?.[0]?.content?.[0]?.text).toBe("Be!!ta");
    expect(room.host.collabStorage.readPendingState().dirty).toBe(true);
  } finally {
    admitted.resolve();
    release.resolve();
    room.close();
  }
});

it("keeps a reconnected room open when an earlier close is still writing history", async () => {
  const room = fixture();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const closed = vi.fn(async () => {});
  const deleteAlarm = vi.fn(async () => {});
  let reopened = false;
  const snapshots = room.snapshots({
    getConnections: () => (reopened ? [{ id: "new", readyState: 1 }] : []),
    deleteAlarm,
    setRoomOpenState: closed,
    async recordRevision(owner, input) {
      started.resolve();
      await release.promise;
      return room.host.recordRevision(owner, input);
    },
  });
  try {
    room.edit();
    const closing = snapshots.flushIfRoomEmpty("old");
    await started.promise;
    reopened = true;
    room.edit(11);
    await snapshots.scheduleAlarmForPendingWork(11);
    release.resolve();
    await closing;
    expect(deleteAlarm).not.toHaveBeenCalled();
    expect(closed).not.toHaveBeenCalled();
    expect(room.host.collabStorage.readPendingState().dirty).toBe(true);
  } finally {
    release.resolve();
    room.close();
  }
});

it("retains the alarm when another edit lands while the last connection closes", async () => {
  const room = fixture();
  const deleteAlarm = vi.fn(async () => {});
  const setAlarm = vi.fn(async () => {});
  const snapshots = room.snapshots({
    deleteAlarm,
    setAlarm,
    async recordRevision(owner, input) {
      room.edit(11);
      return room.host.recordRevision(owner, input);
    },
  });
  try {
    room.edit();
    await snapshots.flushIfRoomEmpty("old");
    expect(deleteAlarm).not.toHaveBeenCalled();
    expect(setAlarm).toHaveBeenCalledWith(20);
    expect(room.host.collabStorage.readPendingState().snapshotDirty).toBe(true);
  } finally {
    room.close();
  }
});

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

it.each(["task-description", "project-brief", "document-body"])(
  "upgrades %s without changing live content or retaining markdown history",
  async (prefix) => {
    const roomId = prefix + ":" + crypto.randomUUID();
    const parsed = parseCollabRoomId(roomId);
    if (!parsed) throw new Error("Expected a valid room.");
    const owner = { workspaceId: "workspace", roomId, ...parsed };
    const room = fixture(undefined, undefined, owner);
    try {
      const { workspace, blobs, revisions, host } = room;
      const oldKey = "workspaces/workspace/revisions/old.md";
      runNamespaceMigrations(
        workspace,
        [
          {
            ...COLLAB_REVISIONS_MIGRATIONS,
            migrations: COLLAB_REVISIONS_MIGRATIONS.migrations.slice(0, 3),
          },
        ],
        { now: () => 1 },
      );
      blobs.set(oldKey, "Obsolete");
      workspace.run(
        "INSERT INTO collab_revisions (id,room_id,entity_type,entity_id,revision_number,r2_key,byte_length,editor_account_ids_json,created_at) VALUES ('old',?,?,?,1,?,8,'[]',1)",
        roomId,
        owner.entityType,
        owner.entityId,
        oldKey,
      );
      const live = Y.encodeStateAsUpdate(host.document);
      await room.snapshots().recordStart();
      await room.snapshots().recordStart();
      await revisions.sweepRevisions(60_002);
      expect(blobs.has(oldKey)).toBe(false);
      expect(await revisions.getRevision("old")).toBeNull();
      const history = room.list();
      expect(history).toMatchObject([{ cause: "start", revisionNumber: 1 }]);
      const [start] = history;
      if (!start) throw new Error("Missing starting revision.");
      expect(await revisions.getRevision(start.id)).toMatchObject({
        title: owner.entityType === "document" ? "Article" : null,
        body: { content: [{ type: "paragraph", content: [{ text: "Beta" }] }] },
      });
      expect(Y.encodeStateAsUpdate(host.document)).toEqual(live);
    } finally {
      room.close();
    }
  },
);

it("keeps Undo after committing even if history and snapshot writes fail", async () => {
  const room = fixture(() => 150);
  try {
    await room.snapshots().recordStart();
    const [start] = room.list();
    if (!start) throw new Error("Expected a starting revision.");
    room.edit(10);
    const result = await restoreCollabRevision(
      {
        ...room.host,
        async recordRevision(owner, input) {
          if (input.cause === "restore") throw new Error("History unavailable.");
          return room.host.recordRevision(owner, input);
        },
        async flushMarkdownSnapshotIfDirty() {
          throw new Error("Snapshot unavailable.");
        },
      },
      { revisionId: start.id, actorAccountId: "alice" },
    );
    if (!result.ok || !result.undoRevisionId) throw new Error("Expected an Undo target.");
    expect(yDocToMarkdown(room.host.document)).toBe("Beta");
    await room.snapshots().closePendingRevision(300);
    expect(room.list()[0]).toMatchObject({ cause: "restore", restoredFromId: start.id });
    await restoreCollabRevision(room.host, {
      revisionId: result.undoRevisionId,
      actorAccountId: "alice",
    });
    expect(yDocToMarkdown(room.host.document)).toBe("Be!ta");
  } finally {
    room.close();
  }
});

it("keeps an empty pre-restore body and title as an Undo target", async () => {
  const room = fixture();
  try {
    await room.snapshots().recordStart();
    const [start] = room.list();
    if (!start) throw new Error("Missing version.");
    const { document } = room.host;
    document.getXmlFragment(COLLAB_XML_FRAGMENT_NAME).delete(0, 1);
    yDocSetTitle(document, "");
    const result = await restoreCollabRevision(room.host, {
      actorAccountId: "alice",
      revisionId: start.id,
    });
    if (!result.ok || !result.undoRevisionId) throw new Error("Expected an Undo target.");
    expect(yDocToMarkdown(document)).toBe("Beta");
    await restoreCollabRevision(room.host, {
      actorAccountId: "alice",
      revisionId: result.undoRevisionId,
    });
    expect(yDocToMarkdown(document)).toBe("");
    expect(yDocReadTitle(document)).toBe("");
  } finally {
    room.close();
  }
});
