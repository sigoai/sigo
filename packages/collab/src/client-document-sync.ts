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
  readonly isDestroyed: () => boolean;
  readonly socket: () => { readonly readyState: number; send(data: Uint8Array): void } | null;
  readonly notify: () => void;
  readonly notifyAwareness?: (() => void) | undefined;
}

export interface CollabDocumentSync {
  schedulePersist(): void;
  flush(): Promise<void>;
  sendPayload(payload: Uint8Array): void;
  sendSyncStep1(): void;
  sendAwarenessState(clientIds: number[]): void;
  dispose(): void;
}

/** Wire document updates and awareness changes to IndexedDB and the active socket. */
export function createCollabDocumentSync(options: CollabDocumentSyncOptions): CollabDocumentSync {
  const { doc, awareness, persistence } = options;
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
    const snapshot = Y.encodeStateAsUpdate(doc);
    persistChain = persistChain
      .then(() => persistence.save(options.workspaceId, options.roomId, snapshot))
      .catch(() => {
        // Persistence errors do not break in-memory editing.
      });
  };

  const sendSyncStep1 = () => {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeSyncStep1(encoder, doc);
    sendBinary(encoding.toUint8Array(encoder));
  };

  const sendAwarenessState = (clientIds: number[]) => {
    if (clientIds.length === 0) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(
      encoder,
      awarenessProtocol.encodeAwarenessUpdate(awareness, clientIds),
    );
    sendBinary(encoding.toUint8Array(encoder));
  };

  const onDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin !== IDB_ORIGIN) schedulePersist();
    const socket = options.socket();
    if (origin !== REMOTE_ORIGIN && origin !== IDB_ORIGIN && socket?.readyState === 1) {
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
    if (origin !== REMOTE_ORIGIN && options.socket()?.readyState === 1) {
      const changed = [...changes.added, ...changes.updated, ...changes.removed];
      sendAwarenessState(changed);
    }
    options.notifyAwareness?.();
  };

  doc.on("update", onDocUpdate);
  awareness.on("update", onAwarenessUpdate);

  return {
    schedulePersist,
    flush: async () => {
      schedulePersist();
      await persistChain;
    },
    sendPayload: sendBinary,
    sendSyncStep1,
    sendAwarenessState,
    dispose() {
      doc.off("update", onDocUpdate);
      awareness.off("update", onAwarenessUpdate);
    },
  };
}
