// Yjs sync and update handling for an authenticated collab room connection (room.ts).
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import type { Connection, WSMessage } from "partyserver";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";

import { MESSAGE_SYNC, readConnectionState, sendFrame, toUint8Array } from "./room-support.ts";
import {
  COLLAB_SCHEMA_VERSION,
  COLLAB_STALE_GENERATION_CLOSE_CODE,
  type CollabWireMessage,
} from "./schema.ts";
import { checkAndNormalizeIncomingUpdate, type CollabRoomStorage } from "./server.ts";

export interface RoomMessageHost {
  getDocument(): Y.Doc;
  readonly collabStorage: CollabRoomStorage;
  currentGeneration(): number;
  isReadOnly(connection: Connection): boolean;
  sendWireMessage(connection: Connection, message: CollabWireMessage): void;
  maxStateBytes(): number;
  now(): number;
  scheduleAlarm(now: number): Promise<void>;
  reserveWrite?: ((accountId: string) => Promise<boolean>) | undefined;
  onSizeLimitExceeded?: ((actualBytes: number, maxBytes: number) => void) | undefined;
}

export function handleRoomMessage(
  host: RoomMessageHost,
  connection: Connection,
  message: WSMessage,
  superHandleMessage: (connection: Connection, message: WSMessage) => void,
): void | Promise<void> {
  const connState = readConnectionState(connection);
  const currentGeneration = host.currentGeneration();
  if (
    connState?.staleGeneration === true ||
    (connState?.generation !== undefined && connState.generation !== currentGeneration)
  ) {
    host.sendWireMessage(connection, {
      type: "error",
      code: "stale_generation",
      message: "Room generation changed; reconnect required.",
      generation: currentGeneration,
    });
    try {
      connection.close(COLLAB_STALE_GENERATION_CLOSE_CODE, "stale_generation");
    } catch {
      // Ignore close errors on already-closing sockets.
    }
    return;
  }

  if (typeof message === "string") {
    superHandleMessage(connection, message);
    return;
  }

  const bytes = toUint8Array(message);
  const peekDecoder = decoding.createDecoder(bytes);
  const outerType = decoding.readVarUint(peekDecoder);
  if (outerType !== MESSAGE_SYNC) {
    superHandleMessage(connection, message);
    return;
  }

  const doc = host.getDocument();
  const syncType = decoding.readVarUint(peekDecoder);
  if (syncType === syncProtocol.messageYjsSyncStep1) {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.readSyncStep1(peekDecoder, encoder, doc);
    if (encoding.length(encoder) > 1) {
      sendFrame(connection, encoding.toUint8Array(encoder));
    }
    return;
  }

  if (syncType !== syncProtocol.messageYjsSyncStep2 && syncType !== syncProtocol.messageYjsUpdate) {
    return;
  }

  const update = decoding.readVarUint8Array(peekDecoder);
  if (update.byteLength === 0 || (update.byteLength === 2 && update[0] === 0 && update[1] === 0)) {
    return;
  }

  if (host.isReadOnly(connection)) {
    host.sendWireMessage(connection, {
      type: "error",
      code: "read_only",
      message:
        connState?.entityDeleted === true
          ? "This Document was deleted."
          : "Guests have read-only access.",
    });
    return;
  }

  const maxBytes = host.maxStateBytes();
  const sizeCheck = checkAndNormalizeIncomingUpdate(doc, update, maxBytes);
  if (sizeCheck.invalidUpdate) {
    host.sendWireMessage(connection, {
      type: "error",
      code: "invalid_update",
      message: "This edit could not be synced.",
    });
    return;
  }
  if (!sizeCheck.allowed) {
    host.onSizeLimitExceeded?.(sizeCheck.mergedBytes, maxBytes);
    host.sendWireMessage(connection, {
      type: "error",
      code: "size_limit_exceeded",
      message: `Description exceeds the ${String(Math.floor(maxBytes / 1024))} KB limit.`,
      maxBytes,
      actualBytes: sizeCheck.mergedBytes,
    });
    return;
  }

  if (!sizeCheck.changed) return;

  const commit = () => {
    const now = host.now();
    // Persist to SQLite before applying and broadcasting to the connected editors.
    host.collabStorage.appendUpdate({
      update: sizeCheck.normalizedUpdate,
      actorAccountId: connState?.accountId ?? null,
      actorName: connState?.displayName ?? null,
      now,
      schemaVersion: COLLAB_SCHEMA_VERSION,
    });
    void host.scheduleAlarm(now);
    Y.applyUpdate(doc, sizeCheck.normalizedUpdate, connection);
  };
  if (!host.reserveWrite) {
    commit();
    return;
  }
  if (!connState) return;
  return host.reserveWrite(connState.accountId).then((reserved) => {
    if (reserved) commit();
    else connection.close(1013, "room_write_unavailable");
  });
}
