// Document persistence and Yjs/awareness frame emission for a live collab socket.
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";

import type { CollabPersistencePort } from "./client-persistence.ts";
import {
  IDB_ORIGIN,
  MESSAGE_AWARENESS,
  MESSAGE_SYNC,
  REMOTE_ORIGIN,
  type CollabSyncError,
} from "./client-support.ts";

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
  schedulePersist(): void;
  persistNow(): Promise<boolean>;
  flush(): Promise<void>;
  sendPayload(payload: Uint8Array): boolean;
  sendSyncStep1(targetDoc?: Y.Doc): boolean;
  sendAwarenessState(clientIds: number[]): void;
  rebind(nextDoc: Y.Doc, nextAwareness: awarenessProtocol.Awareness): void;
  dispose(): void;
}

/** Wire document updates and awareness changes to IndexedDB and the active socket. */
export function createCollabDocumentSync(options: CollabDocumentSyncOptions): CollabDocumentSync {
  const { persistence } = options;
  let activeDoc = options.doc;
  let activeAwareness = options.awareness;
  let persistChain: Promise<boolean> = Promise.resolve(true);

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

  const persistSnapshot = (snapshot: Uint8Array): Promise<boolean> => {
    if (!persistence || options.isDestroyed()) return Promise.resolve(true);
    const generation = options.getGeneration();
    const syncedBase = options.getSyncedBase();
    const targetSeq = options.getLocalEditSeq();
    const nextPersist = persistChain.then(async (): Promise<boolean> => {
      if (options.isDestroyed()) return true;
      try {
        if (persistence.saveRecord) {
          await persistence.saveRecord(options.workspaceId, options.roomId, {
            state: snapshot,
            ...(generation !== null && { generation }),
            ...(syncedBase !== null && syncedBase.byteLength > 0 && { syncedBase }),
          });
        } else {
          await persistence.save(options.workspaceId, options.roomId, snapshot);
        }
        if (!options.isDestroyed()) {
          options.onPersistSuccess?.(targetSeq);
        }
        return true;
      } catch (error: unknown) {
        if (!options.isDestroyed()) {
          options.onPersistError?.(error);
        }
        return false;
      }
    });
    persistChain = nextPersist;
    return nextPersist;
  };

  const persistNow = (): Promise<boolean> => {
    if (!persistence || options.isDestroyed()) return Promise.resolve(true);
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
    schedulePersist,
    persistNow,
    flush: async () => {
      await persistNow();
    },
    sendPayload: sendBinary,
    sendSyncStep1,
    sendAwarenessState,
    rebind(nextDoc, nextAwareness) {
      activeDoc.off("update", onDocUpdate);
      activeAwareness.off("update", onAwarenessUpdate);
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
