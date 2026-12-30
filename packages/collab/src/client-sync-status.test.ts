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
  openCollabDocument,
  type CollabConnectWebSocket,
  type CollabPersistenceError,
  type CollabPersistencePort,
  type CollabSyncError,
  type CollabWebSocket,
} from "./client.ts";
import {
  COLLAB_MAX_STATE_BYTES,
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
      await session.flushPersistence();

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
