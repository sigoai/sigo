// Session construction, local hydration, and stale-generation swap helpers for openCollabDocument.
import * as awarenessProtocol from "y-protocols/awareness";
import * as Y from "yjs";

import {
  createClientAwareness,
  createClientUndoManager,
  createCollabDocBundle,
  destroyCollabDocBundle,
  encodeSyncUpdateFrame,
  type CollabDocBundle,
} from "./client-doc-state.ts";
import type { CollabDocumentSync } from "./client-document-sync.ts";
import { replayGenerationDiff } from "./client-generation-replay.ts";
import type { CollabPersistedDocument, CollabPersistencePort } from "./client-persistence.ts";
import {
  IDB_ORIGIN,
  LOCAL_ORIGIN,
  REMOTE_ORIGIN,
  applyServerWireMessage,
  type CollabSessionError,
  type CollabWebSocket,
} from "./client-support.ts";
import type { CollabSyncStateTracker } from "./client-sync-state.ts";
import { COLLAB_INITIAL_GENERATION, type CollabReadOnlyReason } from "./schema.ts";

export function sessionListeners(): {
  subscribe: (listener: () => void) => () => void;
  notify: () => void;
  clear: () => void;
} {
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    notify: () => {
      for (const listener of listeners) listener();
    },
    clear: () => listeners.clear(),
  };
}

export function dispatchServerWireMessage(
  rawJson: string,
  options: {
    readonly syncState: CollabSyncStateTracker;
    readonly onError?: ((error: CollabSessionError) => void) | undefined;
    readonly onReadOnlyChange?:
      | ((readOnly: boolean, reason?: CollabReadOnlyReason) => void)
      | undefined;
    readonly onRevisionsChanged: () => void;
    readonly onGeneration: (generation: number) => void;
    readonly onStaleGeneration: (generation: number | undefined) => void;
  },
): { readonly readOnly: boolean; readonly reason: CollabReadOnlyReason } | undefined {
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
    onRevisionsChanged: options.onRevisionsChanged,
    onGeneration: options.onGeneration,
    onStaleGeneration: options.onStaleGeneration,
  });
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

export function swapCollabBundle(
  oldBundle: CollabDocBundle,
  nextBundle: CollabDocBundle,
  sync: CollabDocumentSync,
  syncState: CollabSyncStateTracker,
): CollabDocBundle {
  sync.rebind(nextBundle.doc, nextBundle.awareness);
  syncState.updateStateBytes(Y.encodeStateAsUpdate(nextBundle.doc).byteLength);
  destroyCollabDocBundle(oldBundle);
  if (nextBundle.awareness.getLocalState() !== null) {
    sync.sendAwarenessState([nextBundle.doc.clientID]);
  }
  return nextBundle;
}

export function buildResetBundleFromBase(options: {
  readonly oldBundle: CollabDocBundle;
  readonly syncedBaseDoc: Y.Doc;
  readonly field: string;
  readonly extraUndoFields?: readonly string[] | undefined;
  readonly sync: CollabDocumentSync;
  readonly syncState: CollabSyncStateTracker;
}): CollabDocBundle {
  const nextDoc = new Y.Doc();
  const baseBytes = Y.encodeStateAsUpdate(options.syncedBaseDoc);
  if (baseBytes.byteLength > 2) {
    Y.applyUpdate(nextDoc, baseBytes, REMOTE_ORIGIN);
  }
  const nextBundle = createCollabDocBundle(
    nextDoc,
    options.field,
    options.extraUndoFields,
    options.oldBundle.awareness,
  );
  return swapCollabBundle(options.oldBundle, nextBundle, options.sync, options.syncState);
}

export function disposeCollabResources(
  bundle: CollabDocBundle,
  syncedBaseDoc: Y.Doc,
  sync: CollabDocumentSync,
): void {
  awarenessProtocol.removeAwarenessStates(bundle.awareness, [bundle.doc.clientID], LOCAL_ORIGIN);
  sync.dispose();
  destroyCollabDocBundle(bundle);
  syncedBaseDoc.destroy();
}

export function resolveClientSessionId(fallbackClientId: number): string {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : String(fallbackClientId);
}
