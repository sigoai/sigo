// Session construction, local hydration, and stale-generation swap helpers for openCollabDocument.
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";

import type { CollabDocumentSync } from "./client-document-sync.ts";
import { replayGenerationDiff } from "./client-generation-replay.ts";
import type { CollabPersistedDocument, CollabPersistencePort } from "./client-persistence.ts";
import {
  IDB_ORIGIN,
  LOCAL_ORIGIN,
  MESSAGE_SYNC,
  applyServerWireMessage,
  type CollabSessionError,
  type CollabWebSocket,
} from "./client-support.ts";
import type { CollabSyncStateTracker } from "./client-sync-state.ts";
import { COLLAB_INITIAL_GENERATION } from "./schema.ts";

export function dispatchServerWireMessage(
  rawJson: string,
  options: {
    readonly syncState: CollabSyncStateTracker;
    readonly onError?: ((error: CollabSessionError) => void) | undefined;
    readonly onReadOnlyChange?: ((readOnly: boolean) => void) | undefined;
    readonly onGeneration: (generation: number) => void;
    readonly onStaleGeneration: (generation: number | undefined) => void;
  },
): boolean | undefined {
  return applyServerWireMessage(rawJson, {
    onError: (error) => {
      if (error.code === "size_limit_exceeded") {
        options.syncState.recordServerSizeLimitExceeded(error.actualBytes);
      } else if (error.code !== "stale_generation" && error.code !== "read_only") {
        options.syncState.recordSyncFailure({
          code: error.code === "unauthorized" ? "unauthorized" : "server_error",
          message: error.message,
        });
      }
      options.onError?.(error);
    },
    ...(options.onReadOnlyChange && { onReadOnlyChange: options.onReadOnlyChange }),
    onGeneration: options.onGeneration,
    onStaleGeneration: options.onStaleGeneration,
  });
}

export function createClientAwareness(doc: Y.Doc): awarenessProtocol.Awareness {
  const awareness = new awarenessProtocol.Awareness(doc);
  clearInterval(
    (awareness as unknown as { _checkInterval?: ReturnType<typeof setInterval> })._checkInterval,
  );
  return awareness;
}

export function createClientUndoManager(
  doc: Y.Doc,
  field: string,
  extraUndoFields?: readonly string[],
): Y.UndoManager {
  const scopes = [
    doc.getXmlFragment(field),
    ...(extraUndoFields ?? []).filter((f) => f !== field).map((f) => doc.getXmlFragment(f)),
  ];
  return new Y.UndoManager(scopes, {
    trackedOrigins: new Set([LOCAL_ORIGIN, ySyncPluginKey, null]),
  });
}

export function encodeSyncUpdateFrame(update: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_SYNC);
  syncProtocol.writeUpdate(encoder, update);
  return encoding.toUint8Array(encoder);
}

export async function hydrateLocalCollabDoc(options: {
  readonly persistence: CollabPersistencePort;
  readonly workspaceId: string;
  readonly roomId: string;
  readonly activeDoc: Y.Doc;
  readonly syncedBaseDoc: Y.Doc;
  readonly syncState: CollabSyncStateTracker;
  readonly isDestroyed: () => boolean;
}): Promise<number | null> {
  const { persistence, workspaceId, roomId, activeDoc, syncedBaseDoc, syncState, isDestroyed } =
    options;
  try {
    const record: CollabPersistedDocument | null = persistence.loadRecord
      ? await persistence.loadRecord(workspaceId, roomId)
      : await persistence.load(workspaceId, roomId).then((state) => (state ? { state } : null));
    if (!record || record.state.byteLength === 0 || isDestroyed()) {
      return null;
    }
    Y.applyUpdate(activeDoc, record.state, IDB_ORIGIN);
    const generation = record.generation ?? COLLAB_INITIAL_GENERATION;
    syncState.updateStateBytes(Y.encodeStateAsUpdate(activeDoc).byteLength);
    if (record.syncedBase && record.syncedBase.byteLength > 0) {
      Y.applyUpdate(syncedBaseDoc, record.syncedBase, IDB_ORIGIN);
    }
    const unsyncedDiff = Y.encodeStateAsUpdate(activeDoc, Y.encodeStateVector(syncedBaseDoc));
    if (unsyncedDiff.byteLength > 2) {
      syncState.recordUnsyncedDiffOnLoad();
    }
    return generation;
  } catch (error: unknown) {
    if (!isDestroyed()) {
      syncState.recordPersistFailure(error);
    }
    return null;
  }
}

export function replayAndBuildRecoveryHandles(options: {
  readonly ws: CollabWebSocket;
  readonly activeDoc: Y.Doc;
  readonly activeAwareness: awarenessProtocol.Awareness;
  readonly recoveryDoc: Y.Doc;
  readonly baseState: Uint8Array;
  readonly field: string;
  readonly extraUndoFields?: readonly string[] | undefined;
  readonly sync: CollabDocumentSync;
}): {
  readonly awareness: awarenessProtocol.Awareness;
  readonly fragment: Y.XmlFragment;
  readonly undoManager: Y.UndoManager;
} {
  const { ws, activeDoc, activeAwareness, recoveryDoc, baseState, field, extraUndoFields, sync } =
    options;
  const latestLocalState = Y.encodeStateAsUpdate(activeDoc);
  const beforeReplayVector = Y.encodeStateVector(recoveryDoc);
  const replay = replayGenerationDiff({
    baseState: baseState.byteLength > 2 ? baseState : null,
    localState: latestLocalState,
    targetDoc: recoveryDoc,
    field,
    origin: LOCAL_ORIGIN,
  });
  if (replay.applied) {
    const replayDelta = Y.encodeStateAsUpdate(recoveryDoc, beforeReplayVector);
    if (replayDelta.byteLength > 2 && ws.readyState === 1) {
      sync.sendPayload(encodeSyncUpdateFrame(replayDelta));
    }
  }

  const prevLocalAwareness = activeAwareness.getLocalState();
  const awareness = createClientAwareness(recoveryDoc);
  if (prevLocalAwareness !== null) {
    awareness.setLocalState({ ...prevLocalAwareness });
  }
  return {
    awareness,
    fragment: recoveryDoc.getXmlFragment(field),
    undoManager: createClientUndoManager(recoveryDoc, field, extraUndoFields),
  };
}
