// Document persistence and Yjs/awareness frame emission for a live collab socket.
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";

import type { CollabPersistedDocument, CollabPersistencePort } from "./client-persistence.ts";
import {
  IDB_ORIGIN,
  MESSAGE_AWARENESS,
  MESSAGE_SYNC,
  REMOTE_ORIGIN,
  type CollabSyncError,
} from "./client-support.ts";
import { COLLAB_INITIAL_GENERATION } from "./schema.ts";

export interface CollabDocumentSyncOptions {
  readonly doc: Y.Doc;
  readonly awareness: awarenessProtocol.Awareness;
  readonly persistence: CollabPersistencePort | null;
  readonly workspaceId: string;
  readonly roomId: string;
  readonly getGeneration: () => number | null;
  readonly getSyncedBase: () => Uint8Array | null;
  readonly getLocalEditSeq: () => number;
  readonly isSynced: () => boolean;
  readonly isRecovering: () => boolean;
  readonly isDestroyed: () => boolean;
  readonly socket: () => { readonly readyState: number; send(data: Uint8Array): void } | null;
  readonly notify: () => void;
  readonly notifyAwareness?: (() => void) | undefined;
  readonly onLocalEdit?: ((sentOnSyncedSocket: boolean) => void) | undefined;
  readonly onStateBytesChange?: ((bytes: number) => void) | undefined;
  readonly onPersistSuccess?: ((persistedSeq: number) => void) | undefined;
  readonly onPersistError?: ((error: unknown) => void) | undefined;
  readonly onSendError?: ((error: CollabSyncError) => void) | undefined;
}

export interface CollabDocumentSync {
  rememberLoaded(record: CollabPersistedDocument): void;
  schedulePersist(): void;
  persistNow: () => Promise<boolean>;
  persistBeforeClose(): Promise<void>;
  sendPayload(payload: Uint8Array): boolean;
  sendSyncStep1(targetDoc?: Y.Doc): boolean;
  sendAwarenessState(clientIds: number[]): void;
  rebind(nextDoc: Y.Doc, nextAwareness: awarenessProtocol.Awareness): void;
  dispose(): void;
}

const conflict = () =>
  new Error(
    "The document changed before it could be saved. Copy your changes before reopening it.",
  );

/** Wire document updates and awareness changes to IndexedDB and the active socket. */
export function createCollabDocumentSync(options: CollabDocumentSyncOptions): CollabDocumentSync {
  const { persistence } = options;
  let activeDoc = options.doc;
  let activeAwareness = options.awareness;
  let lastEditorRecord: CollabPersistedDocument | null = null;
  // A replacement document may explicitly leave rejected edits behind.
  let binding = 0;
  let savedBinding = 0;
  let persistChain: Promise<boolean> = Promise.resolve(true);
  let pending: { record: CollabPersistedDocument; targetSeq: number; binding: number } | undefined;

  const sendBinary = (payload: Uint8Array): boolean => {
    const socket = options.socket();
    if (!socket || socket.readyState !== 1) return false;
    try {
      socket.send(payload);
      return true;
    } catch (error: unknown) {
      options.onSendError?.({
        code: "send_failed",
        message:
          error instanceof Error && error.message.trim().length > 0
            ? error.message
            : "Failed to send update to sync server.",
      });
      return false;
    }
  };

  async function saveEditorRecord(
    store: CollabPersistencePort,
    record: CollabPersistedDocument,
    source: number,
  ) {
    const { workspaceId, roomId } = options;
    if (!store.saveIfUnchanged || !store.loadRecord) {
      if (!store.saveRecord) return store.save(workspaceId, roomId, record.state);
      // A custom persistence port owns its copy, never the cached recovery base.
      const { syncedBase } = record;
      return store.saveRecord(workspaceId, roomId, {
        ...record,
        ...(syncedBase && { syncedBase: syncedBase.slice() }),
      });
    }

    if (await store.saveIfUnchanged(workspaceId, roomId, lastEditorRecord, record)) {
      lastEditorRecord = record;
      savedBinding = source;
      return;
    }
    // A reset discards local edits. A union with another tab's snapshot could reintroduce
    // those edits. Only a successful replacement can establish this editor's new baseline.
    if (source !== savedBinding) throw conflict();
    // A third writer can win between reading and comparing. Retry with the new
    // record, but never merge through a deletion or a compaction boundary.
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = await store.loadRecord(workspaceId, roomId);
      if (options.isDestroyed()) return;
      if (
        !current ||
        (current.generation ?? COLLAB_INITIAL_GENERATION) !==
          (record.generation ?? COLLAB_INITIAL_GENERATION)
      )
        break;
      const merged = {
        ...record,
        state: Y.mergeUpdates([current.state, record.state]),
        syncedBase:
          current.syncedBase && record.syncedBase
            ? Y.mergeUpdates([current.syncedBase, record.syncedBase])
            : (current.syncedBase ?? record.syncedBase),
      };
      if (await store.saveIfUnchanged(workspaceId, roomId, current, merged)) {
        // Remember only this editor's snapshot. Its next save must still include the peer's changes.
        lastEditorRecord = record;
        return;
      }
    }
    throw conflict();
  }

  const persistSnapshot = (snapshot: Uint8Array): Promise<boolean> => {
    if (!persistence || options.isDestroyed()) return Promise.resolve(false);
    const generation = options.getGeneration();
    const syncedBase = options.getSyncedBase();
    // Every record replaces the whole document. Keep one waiting record behind the
    // active write, including its generation, base and edit sequence from the same update.
    const queued = pending !== undefined;
    pending = {
      record: {
        state: snapshot,
        ...(generation !== null && { generation }),
        ...(syncedBase !== null && syncedBase.byteLength > 0 && { syncedBase }),
      },
      binding,
      targetSeq: options.getLocalEditSeq(),
    };
    if (queued) return persistChain;
    persistChain = persistChain.then(async () => {
      const latest = pending;
      pending = undefined;
      if (!latest || options.isDestroyed()) return false;
      try {
        await saveEditorRecord(persistence, latest.record, latest.binding);
        if (options.isDestroyed()) return false;
        options.onPersistSuccess?.(latest.targetSeq);
        return true;
      } catch (error: unknown) {
        if (!options.isDestroyed()) {
          options.onPersistError?.(error);
        }
        return false;
      }
    });
    return persistChain;
  };

  const persistNow = (): Promise<boolean> => {
    if (!persistence || options.isDestroyed()) return Promise.resolve(false);
    const snapshot = Y.encodeStateAsUpdate(activeDoc);
    options.onStateBytesChange?.(snapshot.byteLength);
    return persistSnapshot(snapshot);
  };

  const schedulePersist = () => {
    void persistNow();
  };

  const sendSyncStep1 = (targetDoc: Y.Doc = activeDoc): boolean => {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeSyncStep1(encoder, targetDoc);
    return sendBinary(encoding.toUint8Array(encoder));
  };

  const sendAwarenessState = (clientIds: number[]) => {
    if (clientIds.length === 0 || options.isRecovering()) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(
      encoder,
      awarenessProtocol.encodeAwarenessUpdate(activeAwareness, clientIds),
    );
    sendBinary(encoding.toUint8Array(encoder));
  };

  const onDocUpdate = (update: Uint8Array, origin: unknown) => {
    const snapshot = Y.encodeStateAsUpdate(activeDoc);
    options.onStateBytesChange?.(snapshot.byteLength);
    if (origin !== IDB_ORIGIN) {
      if (origin !== REMOTE_ORIGIN) {
        let sent = false;
        const socket = options.socket();
        if (!options.isRecovering() && options.isSynced() && socket?.readyState === 1) {
          const encoder = encoding.createEncoder();
          encoding.writeVarUint(encoder, MESSAGE_SYNC);
          syncProtocol.writeUpdate(encoder, update);
          sent = sendBinary(encoding.toUint8Array(encoder));
        }
        options.onLocalEdit?.(sent);
      }
      void persistSnapshot(snapshot);
    }
    options.notify();
  };

  const onAwarenessUpdate = (
    changes: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ) => {
    if (!options.isRecovering() && origin !== REMOTE_ORIGIN && options.socket()?.readyState === 1) {
      const changed = [...changes.added, ...changes.updated, ...changes.removed];
      sendAwarenessState(changed);
    }
    options.notifyAwareness?.();
  };

  activeDoc.on("update", onDocUpdate);
  activeAwareness.on("update", onAwarenessUpdate);

  return {
    rememberLoaded(record) {
      lastEditorRecord = record;
    },
    schedulePersist,
    persistNow,
    async persistBeforeClose() {
      // An editor update can queue another write while the final snapshot is saving.
      let lastWrite = persistNow();
      await lastWrite;
      while (lastWrite !== persistChain) {
        lastWrite = persistChain;
        await lastWrite;
      }
    },
    sendPayload: sendBinary,
    sendSyncStep1,
    sendAwarenessState,
    rebind(nextDoc, nextAwareness) {
      activeDoc.off("update", onDocUpdate);
      activeAwareness.off("update", onAwarenessUpdate);
      binding++;
      activeDoc = nextDoc;
      activeAwareness = nextAwareness;
      activeDoc.on("update", onDocUpdate);
      activeAwareness.on("update", onAwarenessUpdate);
    },
    dispose() {
      activeDoc.off("update", onDocUpdate);
      activeAwareness.off("update", onAwarenessUpdate);
    },
  };
}
