// Yjs sync and update handling for an authenticated collab room connection (room.ts).
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import type { Connection, WSMessage } from "partyserver";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";

import { MESSAGE_SYNC, readConnectionState, sendFrame, toUint8Array } from "./room-support.ts";
import { COLLAB_SCHEMA_VERSION, type CollabWireMessage } from "./schema.ts";
import { checkAndNormalizeIncomingUpdate, type CollabRoomStorage } from "./server.ts";

export interface RoomMessageHost {
  readonly document: Y.Doc;
  readonly collabStorage: CollabRoomStorage;
  isReadOnly(connection: Connection): boolean;
  sendWireMessage(connection: Connection, message: CollabWireMessage): void;
  maxStateBytes(): number;
  now(): number;
  scheduleAlarm(now: number): Promise<void>;
}

export function handleRoomMessage(
  host: RoomMessageHost,
  connection: Connection,
  message: WSMessage,
  superHandleMessage: (connection: Connection, message: WSMessage) => void,
): void {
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

  const syncType = decoding.readVarUint(peekDecoder);
  if (syncType === syncProtocol.messageYjsSyncStep1) {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.readSyncStep1(peekDecoder, encoder, host.document);
    if (encoding.length(encoder) > 1) {
      sendFrame(connection, encoding.toUint8Array(encoder));
    }
    return;
  }

  if (syncType !== syncProtocol.messageYjsSyncStep2 && syncType !== syncProtocol.messageYjsUpdate) {
    return;
  }

  if (host.isReadOnly(connection)) {
    host.sendWireMessage(connection, {
      type: "error",
      code: "read_only",
      message: "Guests have read-only access.",
    });
    return;
  }

  const update = decoding.readVarUint8Array(peekDecoder);
  if (update.byteLength === 0) return;

  const maxBytes = host.maxStateBytes();
  const sizeCheck = checkAndNormalizeIncomingUpdate(host.document, update, maxBytes);
  if (!sizeCheck.allowed) {
    host.sendWireMessage(connection, {
      type: "error",
      code: "size_limit_exceeded",
      message: `Description exceeds the ${String(Math.floor(maxBytes / 1024))} KB limit.`,
      maxBytes,
      actualBytes: sizeCheck.mergedBytes,
    });
    return;
  }

  const state = readConnectionState(connection);
  const now = host.now();

  // Persist to SQLite update log BEFORE applying/broadcasting (ADR-0060).
  host.collabStorage.appendUpdate({
    update: sizeCheck.normalizedUpdate,
    actorAccountId: state?.accountId ?? null,
    actorName: state?.displayName ?? null,
    now,
    schemaVersion: COLLAB_SCHEMA_VERSION,
  });
  void host.scheduleAlarm(now);

  // Applying to `this.document` triggers `YServer`'s broadcast and debounced `onSave()`.
  Y.applyUpdate(host.document, sizeCheck.normalizedUpdate, connection);
}
