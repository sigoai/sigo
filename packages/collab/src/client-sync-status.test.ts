import "fake-indexeddb/auto";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { afterEach, describe, expect, it } from "vitest";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";

import { MESSAGE_SYNC, YPS_CUSTOM_PREFIX } from "./client-support.ts";
import {
  bindCollabWorkspace,
  clearAllCollabStorage,
  hasLocalCollabDocument,
  openCollabDocument,
  createIndexedDbCollabPersistence,
  type CollabConnectWebSocket,
  type CollabPersistenceError,
  type CollabPersistencePort,
  type CollabSyncError,
  type CollabWebSocket,
} from "./client.ts";
import {
  COLLAB_MAX_STATE_BYTES,
  COLLAB_XML_FRAGMENT_NAME,
  COLLAB_SIZE_WARNING_THRESHOLD_BYTES,
  formatDocumentBodyRoomId,
} from "./schema.ts";

afterEach(async () => {
  await clearAllCollabStorage();
});

function createFailingPersistence(options: {
  shouldFail: () => Error | null;
}): CollabPersistencePort & { readonly savedStates: Uint8Array[] } {
  const savedStates: Uint8Array[] = [];
  return {
    savedStates,
    async load() {
      return savedStates.at(-1) ?? null;
    },
    async save(_workspaceId, _roomId, state) {
      const err = options.shouldFail();
      if (err) throw err;
      savedStates.push(new Uint8Array(state));
    },
    async loadRecord() {
      const state = savedStates.at(-1);
      return state ? { state } : null;
    },
    async saveRecord(_workspaceId, _roomId, record) {
      const err = options.shouldFail();
      if (err) throw err;
      savedStates.push(new Uint8Array(record.state));
    },
    async deleteDocument() {},
    async clearWorkspace() {},
    async clearAll() {},
  };
}

interface FakeSocketController {
  readonly socket: CollabWebSocket;
  emitMessage(data: unknown): void;
  emitClose(code?: number, reason?: string): void;
  setSendError(err: Error | null): void;
}

function createInMemoryYjsServerSocket(serverDoc: Y.Doc): FakeSocketController {
  const listeners = new Map<
    string,
    Set<(event: { data?: unknown; code?: number; reason?: string }) => void>
  >();
  let readyState = 1;
  let sendError: Error | null = null;

  const emit = (type: string, event: { data?: unknown; code?: number; reason?: string }) => {
    for (const listener of listeners.get(type) ?? []) {
      listener(event);
    }
  };

  const sendServerSyncStep1 = () => {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeSyncStep1(encoder, serverDoc);
    emit("message", { data: encoding.toUint8Array(encoder) });
  };

  const socket: CollabWebSocket = {
    get readyState() {
      return readyState;
    },
    send(data) {
      if (sendError) throw sendError;
      if (typeof data === "string") return;
      const bytes =
        data instanceof Uint8Array
          ? data
          : data instanceof ArrayBuffer
            ? new Uint8Array(data)
            : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      const decoder = decoding.createDecoder(bytes);
      const msgType = decoding.readVarUint(decoder);
      if (msgType !== MESSAGE_SYNC) return;
      const syncType = decoding.readVarUint(decoder);
      if (syncType === syncProtocol.messageYjsSyncStep1) {
        // Mirror YServer: send server SyncStep1, then reply with SyncStep2.
        sendServerSyncStep1();
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MESSAGE_SYNC);
        syncProtocol.readSyncStep1(decoder, encoder, serverDoc);
        if (encoding.length(encoder) > 1) {
          emit("message", { data: encoding.toUint8Array(encoder) });
        }
      } else if (
        syncType === syncProtocol.messageYjsSyncStep2 ||
        syncType === syncProtocol.messageYjsUpdate
      ) {
        const update = decoding.readVarUint8Array(decoder);
        if (update.byteLength > 0) {
          Y.applyUpdate(serverDoc, update);
        }
      }
    },
    close(code = 1000, reason = "") {
      if (readyState === 3) return;
      readyState = 3;
      emit("close", { code, reason });
    },
    addEventListener(type, listener) {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    },
  };

  return {
    socket,
    emitMessage: (data) => emit("message", { data }),
    emitClose: (code = 1006, reason = "network_drop") => {
      readyState = 3;
      emit("close", { code, reason });
    },
    setSendError: (err) => {
      sendError = err;
    },
  };
}

describe("@sigo/collab/client sync and persistence status", () => {
  it.each([
    { code: 4403, reason: "member_removed" },
    { code: 4404, reason: "room_purged" },
  ])(
    "does not recreate a deleted local document on destroy after $reason",
    async ({ code, reason }) => {
      const server = new Y.Doc();
      const socket = createInMemoryYjsServerSocket(server);
      const workspaceId = "ws-removed";
      const roomId = formatDocumentBodyRoomId("doc-removed");
      const session = openCollabDocument({
        workspaceId,
        roomId,
        serviceOrigin: "https://api.test",
        getToken: () => "token",
        connectWebSocket: async () => socket.socket,
      });
      try {
        await session.synced;
        session.appendParagraph("Retired document");
        await session.flushPersistence();
        expect(await hasLocalCollabDocument(workspaceId, roomId)).toBe(true);
        socket.emitClose(code, reason);
        expect(session.getStatus()).toBe("revoked");
        expect(await session.flushPersistence()).toBe(false);
        await session.destroy();
        await expect.poll(() => hasLocalCollabDocument(workspaceId, roomId)).toBe(false);
      } finally {
        await session.destroy();
        server.destroy();
      }
    },
  );

  it("does not acknowledge a reset as saved by merging the rejected edit back from another tab", async () => {
    const server = new Y.Doc();
    const socket = createInMemoryYjsServerSocket(server);
    const options = {
      workspaceId: "ws-reset",
      roomId: formatDocumentBodyRoomId("doc-reset"),
      serviceOrigin: "https://api.test",
      getToken: () => "token",
    };
    const editor = openCollabDocument({ ...options, connectWebSocket: async () => socket.socket });
    const peer = openCollabDocument({ ...options, online: false });
    try {
      await Promise.all([editor.synced, peer.localReady]);
      socket.emitMessage(
        YPS_CUSTOM_PREFIX + JSON.stringify({ type: "role_changed", readOnly: true }),
      );
      await expect.poll(() => editor.isReadOnly()).toBe(true);
      socket.setSendError(new Error("Read only"));
      editor.appendParagraph("Rejected");
      socket.emitMessage(
        YPS_CUSTOM_PREFIX +
          JSON.stringify({ type: "error", code: "read_only", message: "Read only" }),
      );
      await editor.flushPersistence();
      peer.appendParagraph("Other tab");
      await peer.flushPersistence();
      socket.setSendError(null);
      socket.emitMessage(
        YPS_CUSTOM_PREFIX + JSON.stringify({ type: "role_changed", readOnly: false }),
      );
      await expect.poll(() => editor.getMarkdown()).not.toContain("Rejected");
      expect(await editor.flushPersistence()).toBe(false);
      expect(editor.getSaveError()).not.toBeNull();
    } finally {
      await Promise.all([editor.destroy(), peer.destroy()]);
      server.destroy();
    }
  });

  it("keeps both edits when two offline tabs write to the same local document", async () => {
    const options = {
      workspaceId: "ws-tabs",
      roomId: formatDocumentBodyRoomId("doc-tabs"),
      serviceOrigin: "https://api.test",
      getToken: () => "token",
      online: false,
    };
    const first = openCollabDocument(options);
    const second = openCollabDocument(options);
    try {
      await Promise.all([first.localReady, second.localReady]);
      first.appendParagraph("First tab");
      await first.flushPersistence();
      second.appendParagraph("Second tab");
      await second.flushPersistence();
    } finally {
      await Promise.all([first.destroy(), second.destroy()]);
    }
    const reopened = openCollabDocument(options);
    try {
      await reopened.localReady;
      const text = reopened.document.getXmlFragment(COLLAB_XML_FRAGMENT_NAME).toString();
      expect(text).toContain("Second tab");
      expect(text).toContain("First tab");
    } finally {
      await reopened.destroy();
    }
  });

  it("keeps simultaneous offline edits when three tabs save together and one edits again", async () => {
    const options = {
      workspaceId: "ws-simultaneous",
      roomId: formatDocumentBodyRoomId("doc-simultaneous"),
      serviceOrigin: "https://api.test",
      getToken: () => "token",
      online: false,
    };
    const first = openCollabDocument(options);
    const second = openCollabDocument(options);
    const third = openCollabDocument(options);
    try {
      await Promise.all([first.localReady, second.localReady, third.localReady]);
      first.appendParagraph("First tab");
      second.appendParagraph("Second tab");
      third.appendParagraph("Third tab");
      await Promise.all([
        first.flushPersistence(),
        second.flushPersistence(),
        third.flushPersistence(),
      ]);
      first.appendParagraph("Another edit");
      await first.flushPersistence();
      expect(first.getSyncState().saveError).toBeNull();
      expect(second.getSyncState().saveError).toBeNull();
      expect(third.getSyncState().saveError).toBeNull();
    } finally {
      await Promise.all([first.destroy(), second.destroy(), third.destroy()]);
    }
    const reopened = openCollabDocument(options);
    try {
      await reopened.localReady;
      const text = reopened.document.getXmlFragment(COLLAB_XML_FRAGMENT_NAME).toString();
      expect(text).toContain("First tab");
      expect(text).toContain("Second tab");
      expect(text).toContain("Another edit");
      expect(text).toContain("Third tab");
    } finally {
      await reopened.destroy();
    }
  });

  it("does not recreate a document deleted while another tab is open", async () => {
    const persistence = createIndexedDbCollabPersistence();
    const workspaceId = "ws-deleted";
    const roomId = formatDocumentBodyRoomId("doc-deleted");
    const session = openCollabDocument({
      workspaceId,
      roomId,
      serviceOrigin: "https://api.test",
      getToken: () => "token",
      online: false,
      persistence,
    });
    try {
      await session.localReady;
      session.appendParagraph("Before");
      expect(await session.flushPersistence()).toBe(true);
      await persistence.deleteDocument(workspaceId, roomId);
      session.appendParagraph("After");
      expect(await session.flushPersistence()).toBe(false);
    } finally {
      await session.destroy();
    }
    expect(await persistence.loadRecord!(workspaceId, roomId)).toBeNull();
  });

  it("does not replace a newer generation on disk with an edit based on an older one", async () => {
    const persistence = createIndexedDbCollabPersistence();
    const options = {
      workspaceId: "ws-newer",
      roomId: formatDocumentBodyRoomId("doc-newer"),
      serviceOrigin: "https://api.test",
      getToken: () => "token",
      online: false,
      persistence,
    };
    const session = openCollabDocument(options);
    const updated = new Y.Doc();
    try {
      await session.localReady;
      session.appendParagraph("Before");
      await session.flushPersistence();
      const state = Y.encodeStateAsUpdate(updated);
      await persistence.saveRecord!(options.workspaceId, options.roomId, { state, generation: 2 });
      session.appendParagraph("After");
      await session.flushPersistence();
      expect(session.getSyncState().saveError).not.toBeNull();
      expect(await persistence.loadRecord!(options.workspaceId, options.roomId)).toEqual({
        state,
        generation: 2,
      });
    } finally {
      await session.destroy();
      updated.destroy();
    }
  });

  it("persists edits that arrive while closing the editor with a blocked save", async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const persistence = createFailingPersistence({ shouldFail: () => null });
    const session = openCollabDocument({
      workspaceId: "ws-close",
      roomId: formatDocumentBodyRoomId("doc-close"),
      serviceOrigin: "https://api.test",
      getToken: () => "token",
      online: false,
      persistence: {
        ...persistence,
        async saveRecord(workspaceId, roomId, record) {
          started.resolve();
          await release.promise;
          await persistence.saveRecord?.(workspaceId, roomId, record);
        },
      },
    });
    await session.localReady;
    session.appendParagraph("First");
    const closing = session.destroy();
    await started.promise;
    session.appendParagraph("Last");
    const expected = Y.encodeStateAsUpdate(session.document);
    release.resolve();
    await closing;
    expect(persistence.savedStates.at(-1)).toEqual(expected);
  });

  it("writes only the latest full snapshot while a previous save is blocked", async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const persistence = createFailingPersistence({ shouldFail: () => null });
    const session = openCollabDocument({
      workspaceId: "ws-burst",
      roomId: formatDocumentBodyRoomId("doc-burst"),
      serviceOrigin: "https://api.test",
      getToken: () => "token",
      online: false,
      persistence: {
        ...persistence,
        async saveRecord(workspaceId, roomId, record) {
          started.resolve();
          await release.promise;
          await persistence.saveRecord?.(workspaceId, roomId, record);
        },
      },
    });
    try {
      await session.localReady;
      session.appendParagraph("First");
      await started.promise;
      for (let index = 0; index < 100; index++) session.appendParagraph(String(index));
      const flushed = session.flushPersistence();
      release.resolve();
      await flushed;
      expect(persistence.savedStates).toHaveLength(2);
      expect(persistence.savedStates.at(-1)).toEqual(Y.encodeStateAsUpdate(session.document));
    } finally {
      release.resolve();
      await session.destroy();
    }
  });

  it("keeps the recovery base isolated from local edits and persistence buffers", async () => {
    const initial = new Y.Doc();
    initial.getText("content").insert(0, "Saved remotely");
    const base = Y.encodeStateAsUpdate(initial);
    initial.destroy();
    const bases: Uint8Array[] = [];
    const session = openCollabDocument({
      workspaceId: "ws-base",
      roomId: formatDocumentBodyRoomId("doc-base"),
      serviceOrigin: "https://api.test",
      getToken: () => "token",
      online: false,
      persistence: {
        ...createFailingPersistence({ shouldFail: () => null }),
        async loadRecord() {
          return { state: base, syncedBase: base, generation: 1 };
        },
        async saveRecord(_workspaceId, _roomId, record) {
          if (record.syncedBase) {
            bases.push(record.syncedBase.slice());
            record.syncedBase.fill(0);
          }
        },
      },
    });
    try {
      await session.localReady;
      session.appendParagraph("First");
      await session.flushPersistence();
      session.appendParagraph("Second");
      await session.flushPersistence();
      expect(bases).toEqual([base, base]);
    } finally {
      await session.destroy();
    }
  });

  it("surfaces local persistence QuotaExceededError as saveError and recovers on retrySave", async () => {
    let injectedError: Error | null = Object.assign(new Error("Storage quota exceeded"), {
      name: "QuotaExceededError",
    });
    const persistence = createFailingPersistence({ shouldFail: () => injectedError });
    const saveErrors: Array<CollabPersistenceError | null> = [];

    const session = openCollabDocument({
      workspaceId: "ws-save-err",
      roomId: formatDocumentBodyRoomId("doc-save-err-1"),
      serviceOrigin: "https://api.sigo.test",
      getToken: () => "test-token",
      online: false,
      persistence,
      onSaveError: (err) => saveErrors.push(err),
    });

    try {
      await session.localReady;
      expect(session.getSaveError()).toBeNull();

      session.appendParagraph("Unsaved local note");
      expect(await session.flushPersistence()).toBe(false);

      expect(session.getSaveError()).toEqual({
        code: "quota_exceeded",
        message: "Storage quota exceeded",
      });
      expect(session.getPendingChangesCount()).toBeGreaterThanOrEqual(1);
      expect(session.getSyncState().saveError?.code).toBe("quota_exceeded");
      expect(saveErrors.at(-1)?.code).toBe("quota_exceeded");

      // Retrying while storage is still full fails and keeps saveError active.
      expect(await session.retrySave()).toBe(false);
      expect(session.getSaveError()?.code).toBe("quota_exceeded");

      // Once storage frees up, retrySave persists the state and clears saveError.
      injectedError = null;
      expect(await session.retrySave()).toBe(true);
      expect(session.getSaveError()).toBeNull();
      expect(session.getSyncState().saveError).toBeNull();
      expect(saveErrors.at(-1)).toBeNull();
      expect(persistence.savedStates.length).toBeGreaterThanOrEqual(1);
    } finally {
      await session.destroy();
    }
  });

  it.each(["offline", "retry"])("replaces an unfinished handshake on %s", async (action) => {
    const server = new Y.Doc();
    const stale = createInMemoryYjsServerSocket(server);
    const current = createInMemoryYjsServerSocket(server);
    const opening = Promise.withResolvers<CollabWebSocket>();
    let attempts = 0;
    const session = openCollabDocument({
      workspaceId: "ws-handshake",
      roomId: formatDocumentBodyRoomId("doc-handshake"),
      serviceOrigin: "https://api.test",
      getToken: () => "test-token",
      persistence: false,
      reconnect: false,
      connectWebSocket: async () => (++attempts === 1 ? opening.promise : current.socket),
    });
    try {
      await expect.poll(() => attempts).toBe(1);
      session.appendParagraph("Written during the handshake");
      if (action === "offline") {
        session.setOnline(false);
        session.setOnline(true);
      } else {
        await session.retrySync();
      }
      await expect.poll(() => session.getStatus()).toBe("synced");
      expect(session.getPendingChangesCount()).toBe(0);
      opening.resolve(stale.socket);
      await expect.poll(() => stale.socket.readyState).toBe(3);
      expect(current.socket.readyState).toBe(1);
      expect(session.getStatus()).toBe("synced");
      expect(attempts).toBe(2);
    } finally {
      opening.resolve(stale.socket);
      await session.destroy();
      server.destroy();
    }
  });

  it("surfaces syncError without blocking local edits or persistence, and syncs cleanly on retrySync", async () => {
    const serverDoc = new Y.Doc();
    let allowConnect = false;
    let activeController: FakeSocketController | null = null;
    const syncErrors: Array<CollabSyncError | null> = [];
    const pendingCounts: number[] = [];

    const connectWebSocket: CollabConnectWebSocket = async () => {
      if (!allowConnect) {
        throw new Error("Simulated 503 sync failure");
      }
      activeController = createInMemoryYjsServerSocket(serverDoc);
      return activeController.socket;
    };

    const session = openCollabDocument({
      workspaceId: "ws-sync-err",
      roomId: formatDocumentBodyRoomId("doc-sync-err-1"),
      serviceOrigin: "https://api.sigo.test",
      getToken: () => "test-token",
      online: true,
      reconnect: false,
      connectWebSocket,
      onSyncError: (err) => syncErrors.push(err),
      onPendingChangesChange: (count) => pendingCounts.push(count),
    });

    try {
      await session.localReady;
      await Promise.resolve();
      await Promise.resolve();

      expect(session.getSyncError()).toEqual({
        code: "connection_failed",
        message: "Simulated 503 sync failure",
      });
      expect(syncErrors.at(-1)?.code).toBe("connection_failed");

      // Editing continues locally and persists to IndexedDB while syncError is active.
      session.appendParagraph("Edit one while sync failed");
      session.appendParagraph("Edit two while sync failed");
      session.appendParagraph("Edit three while sync failed");
      await session.flushPersistence();

      expect(session.getSaveError()).toBeNull();
      expect(session.getPendingChangesCount()).toBe(3);
      expect(pendingCounts.at(-1)).toBe(3);
      expect(session.getMarkdown()).toContain("Edit three while sync failed");

      // Recover server and invoke retrySync() -> syncs edits, clears syncError, resets pending count to 0.
      allowConnect = true;
      await session.retrySync();

      expect(session.getStatus()).toBe("synced");
      expect(session.getSyncError()).toBeNull();
      expect(session.getPendingChangesCount()).toBe(0);
      expect(syncErrors.at(-1)).toBeNull();
      expect(pendingCounts.at(-1)).toBe(0);

      // Server doc received all three locally authored paragraphs.
      const serverSession = openCollabDocument({
        workspaceId: "ws-sync-err",
        roomId: formatDocumentBodyRoomId("doc-sync-err-verify"),
        serviceOrigin: "https://api.sigo.test",
        getToken: () => "test-token",
        online: false,
        persistence: false,
      });
      Y.applyUpdate(serverSession.document, Y.encodeStateAsUpdate(serverDoc));
      expect(serverSession.getMarkdown()).toContain("Edit one while sync failed");
      expect(serverSession.getMarkdown()).toContain("Edit two while sync failed");
      expect(serverSession.getMarkdown()).toContain("Edit three while sync failed");
      await serverSession.destroy();

      // A send failure on an open socket is never swallowed either.
      expect(activeController).not.toBeNull();
      activeController!.setSendError(new Error("Socket buffer closed"));
      session.appendParagraph("Failed to send paragraph");
      expect(session.getSyncError()).toEqual({
        code: "send_failed",
        message: "Socket buffer closed",
      });
      expect(session.getPendingChangesCount()).toBe(1);

      // Switching offline clears syncError while preserving pending changes count.
      session.setOnline(false);
      expect(session.getStatus()).toBe("offline");
      expect(session.getSyncError()).toBeNull();
      expect(session.getPendingChangesCount()).toBe(1);
    } finally {
      await session.destroy();
      serverDoc.destroy();
    }
  });

  it("tracks approaching 512 KB warning and over-limit exceeded status (local and server wire error)", async () => {
    const serverDoc = new Y.Doc();
    let controller: FakeSocketController | null = null;
    const session = openCollabDocument({
      workspaceId: "ws-size-limit",
      roomId: formatDocumentBodyRoomId("doc-size-1"),
      serviceOrigin: "https://api.sigo.test",
      getToken: () => "test-token",
      online: true,
      reconnect: false,
      persistence: false,
      connectWebSocket: async () => {
        controller = createInMemoryYjsServerSocket(serverDoc);
        return controller.socket;
      },
    });

    try {
      await session.synced;
      expect(session.getSyncState().size.status).toBe("ok");

      // Push above 400 KB approaching threshold, still under 512 KB.
      session.appendParagraph("a".repeat(COLLAB_SIZE_WARNING_THRESHOLD_BYTES + 4 * 1024));
      const approaching = session.getSyncState().size;
      expect(approaching.status).toBe("approaching");
      expect(approaching.bytes).toBeGreaterThanOrEqual(COLLAB_SIZE_WARNING_THRESHOLD_BYTES);
      expect(approaching.bytes).toBeLessThanOrEqual(COLLAB_MAX_STATE_BYTES);

      // Server size_limit_exceeded wire message marks size as exceeded immediately.
      controller!.emitMessage(
        `${YPS_CUSTOM_PREFIX}${JSON.stringify({
          type: "error",
          code: "size_limit_exceeded",
          message: "Document exceeds 512 KB",
          maxBytes: COLLAB_MAX_STATE_BYTES,
          actualBytes: COLLAB_MAX_STATE_BYTES + 2048,
        })}`,
      );
      expect(session.getSyncState().size.status).toBe("exceeded");
      // size_limit_exceeded is a size error, not a retryable sync connection error.
      expect(session.getSyncError()).toBeNull();

      // Trimming content back under 512 KB clears exceeded back to approaching/ok.
      session.setMarkdown("Trimmed back to safe size");
      const trimmed = session.getSyncState().size;
      expect(trimmed.status).not.toBe("exceeded");
    } finally {
      await session.destroy();
      serverDoc.destroy();
    }
  });
});

it("discards delayed binary updates and revocation frames from a replaced room socket", async () => {
  const scope = { workspaceId: "late-room", serviceOrigin: "https://api.test", accountId: "alice" };
  const options = { ...scope, roomId: formatDocumentBodyRoomId("doc"), getToken: () => "token" };
  const oldRoom = new Y.Doc();
  const newRoom = new Y.Doc();
  const oldSocket = createInMemoryYjsServerSocket(oldRoom);
  const newSocket = createInMemoryYjsServerSocket(newRoom);
  bindCollabWorkspace({ ...scope, recoveryGeneration: 1 });
  const first = openCollabDocument({ ...options, connectWebSocket: async () => oldSocket.socket });
  await first.synced;
  first.appendParagraph("Delayed change");
  const message = encoding.createEncoder();
  encoding.writeVarUint(message, MESSAGE_SYNC);
  syncProtocol.writeUpdate(message, Y.encodeStateAsUpdate(oldRoom));
  bindCollabWorkspace({ ...scope, recoveryGeneration: 2 });
  const second = openCollabDocument({ ...options, connectWebSocket: async () => newSocket.socket });
  await second.synced;
  oldSocket.emitMessage(encoding.toUint8Array(message));
  oldSocket.emitClose(4403, "member_removed");
  expect(second.getStatus()).toBe("synced");
  expect(second.getMarkdown()).toBe("");
  expect(first.getMarkdown()).toBe("");
  await second.destroy();
  await first.destroy();
  oldRoom.destroy();
  newRoom.destroy();
});
