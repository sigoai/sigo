// Document persistence and Yjs/awareness frame emission for a live collab socket.
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";

import type { CollabPersistencePort } from "./client-persistence.ts";
import { IDB_ORIGIN, MESSAGE_AWARENESS, MESSAGE_SYNC, REMOTE_ORIGIN } from "./client-support.ts";

export interface CollabDocumentSyncOptions {
  readonly doc: Y.Doc;
  readonly awareness: awarenessProtocol.Awareness;
  readonly persistence: CollabPersistencePort | null;
  readonly workspaceId: string;
  readonly roomId: string;
  readonly getGeneration: () => number | null;
  readonly getSyncedBase: () => Uint8Array | null;
  readonly isRecovering: () => boolean;
  readonly isDestroyed: () => boolean;
  readonly socket: () => { readonly readyState: number; send(data: Uint8Array): void } | null;
  readonly notify: () => void;
  readonly notifyAwareness?: (() => void) | undefined;
}

export interface CollabDocumentSync {
  schedulePersist(): void;
  flush(): Promise<void>;
  sendPayload(payload: Uint8Array): void;
  sendSyncStep1(targetDoc?: Y.Doc): void;
  sendAwarenessState(clientIds: number[]): void;
  rebind(nextDoc: Y.Doc, nextAwareness: awarenessProtocol.Awareness): void;
  dispose(): void;
}

/** Wire document updates and awareness changes to IndexedDB and the active socket. */
export function createCollabDocumentSync(options: CollabDocumentSyncOptions): CollabDocumentSync {
  const { persistence } = options;
  let activeDoc = options.doc;
  let activeAwareness = options.awareness;
  let persistChain: Promise<void> = Promise.resolve();

  const sendBinary = (payload: Uint8Array) => {
    const socket = options.socket();
    if (!socket || socket.readyState !== 1) return;
    try {
      socket.send(payload);
    } catch {
      // Ignore send errors on closing sockets.
    }
  };

  const schedulePersist = () => {
    if (!persistence || options.isDestroyed()) return;
    const snapshot = Y.encodeStateAsUpdate(activeDoc);
    const generation = options.getGeneration();
    const syncedBase = options.getSyncedBase();
    persistChain = persistChain
      .then(() => {
        if (persistence.saveRecord) {
          return persistence.saveRecord(options.workspaceId, options.roomId, {
            state: snapshot,
            ...(generation !== null && { generation }),
            ...(syncedBase !== null && syncedBase.byteLength > 0 && { syncedBase }),
          });
        }
        return persistence.save(options.workspaceId, options.roomId, snapshot);
      })
      .catch(() => {
        // Persistence errors do not break in-memory editing.
      });
  };

  const sendSyncStep1 = (targetDoc: Y.Doc = activeDoc) => {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeSyncStep1(encoder, targetDoc);
    sendBinary(encoding.toUint8Array(encoder));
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
    if (origin !== IDB_ORIGIN) schedulePersist();
    const socket = options.socket();
    if (
      !options.isRecovering() &&
      origin !== REMOTE_ORIGIN &&
      origin !== IDB_ORIGIN &&
      socket?.readyState === 1
    ) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.writeUpdate(encoder, update);
      sendBinary(encoding.toUint8Array(encoder));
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
    flush: async () => {
      schedulePersist();
      await persistChain;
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
