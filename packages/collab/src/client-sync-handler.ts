// Binary Yjs sync/awareness frame handling and generation-recovery handoff for openCollabDocument.
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";

import {
  MESSAGE_AWARENESS,
  MESSAGE_SYNC,
  REMOTE_ORIGIN,
  YPS_CUSTOM_PREFIX,
  messageToBytes,
} from "./client-support.ts";

export interface SocketSyncHandlerHost {
  handleServerWireMessage(rawJson: string): void;
  getActiveDoc(): Y.Doc;
  getSyncedBaseDoc(): Y.Doc;
  getActiveAwareness(): awarenessProtocol.Awareness;
  isRecovering(): boolean;
  sendPayload(payload: Uint8Array): boolean;
  schedulePersist(): void;
  markSynced(): void;
  finishGenerationRecovery(recoveryDoc: Y.Doc, recoverySyncedBase: Y.Doc): void;
}

export interface SocketMessageDispatcher {
  handleMessage(data: unknown): void;
  getInitialSyncDoc(): Y.Doc;
  cleanup(): void;
}

/** Creates a per-socket message dispatcher handling both normal sync and stale-generation recovery. */
export function createSocketMessageDispatcher(
  host: SocketSyncHandlerHost,
  recovering: boolean,
): SocketMessageDispatcher {
  let recoveryDoc: Y.Doc | null = recovering ? new Y.Doc() : null;
  let recoverySyncedBase: Y.Doc | null = recovering ? new Y.Doc() : null;
  let serverHasAllLocal = false;
  let sentToServerSV: Uint8Array | null = null;
  let syncSendFailed = false;

  const handleRecoverySync = (syncType: number, decoder: decoding.Decoder) => {
    if (!recoveryDoc || !recoverySyncedBase) return;
    if (syncType === syncProtocol.messageYjsSyncStep1) {
      // Never send updates back to the new generation until SyncStep2 finishes 3-way block replay.
      return;
    }
    if (syncType === syncProtocol.messageYjsSyncStep2) {
      const update = decoding.readVarUint8Array(decoder);
      if (update.byteLength > 0) {
        Y.applyUpdate(recoveryDoc, update, REMOTE_ORIGIN);
        Y.applyUpdate(recoverySyncedBase, update, REMOTE_ORIGIN);
      }
      const doneDoc = recoveryDoc;
      const doneBase = recoverySyncedBase;
      recoveryDoc = null;
      recoverySyncedBase = null;
      host.finishGenerationRecovery(doneDoc, doneBase);
      return;
    }
    if (syncType === syncProtocol.messageYjsUpdate) {
      const update = decoding.readVarUint8Array(decoder);
      if (update.byteLength > 0) {
        Y.applyUpdate(recoveryDoc, update, REMOTE_ORIGIN);
        Y.applyUpdate(recoverySyncedBase, update, REMOTE_ORIGIN);
      }
    }
  };

  const handleNormalSync = (syncType: number, decoder: decoding.Decoder) => {
    const activeDoc = host.getActiveDoc();
    const syncedBaseDoc = host.getSyncedBaseDoc();
    if (syncType === syncProtocol.messageYjsSyncStep1) {
      const remoteSV = decoding.readVarUint8Array(decoder);
      const diffToServer = Y.encodeStateAsUpdate(activeDoc, remoteSV);
      const snapshotSV = Y.encodeStateVector(activeDoc);
      if (diffToServer.byteLength <= 2) {
        serverHasAllLocal = true;
        sentToServerSV = snapshotSV;
        return;
      }
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      encoding.writeVarUint(encoder, syncProtocol.messageYjsSyncStep2);
      encoding.writeVarUint8Array(encoder, diffToServer);
      if (host.sendPayload(encoding.toUint8Array(encoder))) {
        serverHasAllLocal = true;
        sentToServerSV = snapshotSV;
      } else {
        syncSendFailed = true;
      }
      return;
    }
    if (syncType === syncProtocol.messageYjsSyncStep2) {
      // Flush any local edits created between replying to SyncStep1 and receiving SyncStep2.
      // Because live update forwarding is gated on `isSynced()`, dropping those edits would leave
      // a permanent Yjs clock gap on the server and stall every collaborator in pendingStructs.
      if (serverHasAllLocal && sentToServerSV) {
        const gapDiff = Y.encodeStateAsUpdate(activeDoc, sentToServerSV);
        if (gapDiff.byteLength > 2) {
          const encoder = encoding.createEncoder();
          encoding.writeVarUint(encoder, MESSAGE_SYNC);
          syncProtocol.writeUpdate(encoder, gapDiff);
          if (host.sendPayload(encoding.toUint8Array(encoder))) {
            sentToServerSV = Y.encodeStateVector(activeDoc);
          } else {
            syncSendFailed = true;
            serverHasAllLocal = false;
          }
        }
      }
      const update = decoding.readVarUint8Array(decoder);
      if (update.byteLength > 0) {
        Y.applyUpdate(activeDoc, update, REMOTE_ORIGIN);
        Y.applyUpdate(syncedBaseDoc, update, REMOTE_ORIGIN);
      }
      if (serverHasAllLocal && !syncSendFailed) {
        const currentBytes = Y.encodeStateAsUpdate(activeDoc);
        if (currentBytes.byteLength > 2) {
          Y.applyUpdate(syncedBaseDoc, currentBytes, REMOTE_ORIGIN);
        }
      }
      host.schedulePersist();
      if (!syncSendFailed) {
        host.markSynced();
      }
      return;
    }
    if (syncType === syncProtocol.messageYjsUpdate) {
      const update = decoding.readVarUint8Array(decoder);
      if (update.byteLength > 0) {
        Y.applyUpdate(activeDoc, update, REMOTE_ORIGIN);
        Y.applyUpdate(syncedBaseDoc, update, REMOTE_ORIGIN);
        host.schedulePersist();
      }
    }
  };

  return {
    handleMessage(data) {
      if (typeof data === "string") {
        if (data.startsWith(YPS_CUSTOM_PREFIX)) {
          host.handleServerWireMessage(data.slice(YPS_CUSTOM_PREFIX.length));
        }
        return;
      }
      const bytes = messageToBytes(data);
      if (!bytes || bytes.byteLength === 0) return;

      const decoder = decoding.createDecoder(bytes);
      const msgType = decoding.readVarUint(decoder);
      if (msgType === MESSAGE_SYNC) {
        const syncType = decoding.readVarUint(decoder);
        if (recoveryDoc && recoverySyncedBase && host.isRecovering()) {
          handleRecoverySync(syncType, decoder);
          return;
        }
        if (host.isRecovering()) return;
        handleNormalSync(syncType, decoder);
      } else if (msgType === MESSAGE_AWARENESS && !host.isRecovering()) {
        const payload = decoding.readVarUint8Array(decoder);
        awarenessProtocol.applyAwarenessUpdate(host.getActiveAwareness(), payload, REMOTE_ORIGIN);
      }
    },

    getInitialSyncDoc() {
      return recoveryDoc ?? host.getActiveDoc();
    },

    cleanup() {
      if (recoveryDoc) {
        recoveryDoc.destroy();
        recoveryDoc = null;
      }
      if (recoverySyncedBase) {
        recoverySyncedBase.destroy();
        recoverySyncedBase = null;
      }
    },
  };
}
