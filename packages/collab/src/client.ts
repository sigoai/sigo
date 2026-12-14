import * as awarenessProtocol from "y-protocols/awareness";
import * as Y from "yjs";

import { createCollabConnectionManager } from "./client-connection.ts";
import { createCollabDocBundle, destroyCollabDocBundle } from "./client-doc-state.ts";
import { createCollabDocumentSync } from "./client-document-sync.ts";
import { createCollabEditingApi } from "./client-edits.ts";
import { getDefaultCollabPersistence, type CollabPersistencePort } from "./client-persistence.ts";
import {
  dispatchServerWireMessage,
  hydrateLocalCollabDoc,
  replayAndBuildRecoveryHandles,
} from "./client-session-helpers.ts";
import {
  LOCAL_ORIGIN,
  REMOTE_ORIGIN,
  defaultConnectWebSocket,
  readRemotePresences,
  type CollabConnectionStatus,
  type CollabDocumentSession,
  type CollabWebSocket,
  type OpenCollabDocumentOptions,
} from "./client-support.ts";
import { createCollabSyncStateTracker } from "./client-sync-state.ts";
import {
  COLLAB_INITIAL_GENERATION,
  COLLAB_XML_FRAGMENT_NAME,
  type CollabReadOnlyReason,
} from "./schema.ts";

export type {
  CollabAwarenessUser,
  CollabCaretProvider,
  CollabConnectWebSocket,
  CollabConnectionStatus,
  CollabCursorSelection,
  CollabDocumentSession,
  CollabPersistenceError,
  CollabRemotePresence,
  CollabSessionError,
  CollabSizeState,
  CollabSyncError,
  CollabSyncState,
  CollabWebSocket,
  OpenCollabDocumentOptions,
} from "./client-support.ts";

// React-free client collaboration engine (ADR-0060/0069):
// The sole client module allowed to touch Yjs directly. Opens a rich-text body against `CollabRoom`
// on the API origin (`/v1/workspaces/:id/rooms/:roomId`), persists Yjs state + room generation +
// last-synced base in IndexedDB for offline editing and safe 3-way replay after room compaction,
// manages awareness presence, and isolates local-only undo.

export {
  COLLAB_IDB_NAME,
  COLLAB_IDB_VERSION,
  clearAllCollabStorage,
  clearWorkspaceCollabStorage,
  createIndexedDbCollabPersistence,
  deleteCollabDocumentStorage,
  hasLocalCollabDocument,
  type CollabPersistedDocument,
  type CollabPersistencePort,
} from "./client-persistence.ts";

/**
 * Opens a collaborative rich-text body (`CollabRoom`) with IndexedDB offline persistence,
 * room generation tracking + 3-way block replay on `stale_generation`, live Yjs sync + awareness,
 * and a local-only UndoManager (ADR-0060/0069).
 */
export function openCollabDocument(options: OpenCollabDocumentOptions): CollabDocumentSession {
  const field = options.field ?? COLLAB_XML_FRAGMENT_NAME;
  const persistence: CollabPersistencePort | null =
    options.persistence === false ? null : (options.persistence ?? getDefaultCollabPersistence());
  const connectWebSocket = options.connectWebSocket ?? defaultConnectWebSocket;
  const reconnectConfig =
    options.reconnect === false
      ? null
      : {
          initialDelayMs: options.reconnect?.initialDelayMs ?? 250,
          maxDelayMs: options.reconnect?.maxDelayMs ?? 10_000,
        };

  let bundle = createCollabDocBundle(new Y.Doc(), field, options.extraUndoFields);
  let syncedBaseDoc = new Y.Doc();
  const clientSessionId =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : String(bundle.doc.clientID);

  if (options.user) {
    bundle.awareness.setLocalStateField("user", options.user);
  }

  let status: CollabConnectionStatus = options.online === false ? "offline" : "connecting";
  let readOnly = false;
  let readOnlyReason: CollabReadOnlyReason | null = null;
  let hadReadOnlyRejection = false;
  let currentGeneration: number | null = null;
  let pendingRecovery: { targetGeneration: number; baseState: Uint8Array } | null = null;
  let desiredOnline = options.online !== false;
  let destroyed = false;
  let resolveSynced!: () => void;
  let rejectSynced!: (err: Error) => void;
  let syncedSettled = false;

  const synced = new Promise<void>((resolve, reject) => {
    resolveSynced = resolve;
    rejectSynced = reject;
  });
  synced.catch(() => {});

  const listeners = new Set<() => void>();
  const awarenessListeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };

  const notifyAwareness = () => {
    for (const listener of awarenessListeners) listener();
  };

  let connectionManager: ReturnType<typeof createCollabConnectionManager> | null = null;

  const syncState = createCollabSyncStateTracker({
    notify,
    ...(options.onSaveError && { onSaveError: options.onSaveError }),
    ...(options.onSyncError && { onSyncError: options.onSyncError }),
    ...(options.onPendingChangesChange && {
      onPendingChangesChange: options.onPendingChangesChange,
    }),
  });

  const sync = createCollabDocumentSync({
    doc: bundle.doc,
    awareness: bundle.awareness,
    persistence,
    workspaceId: options.workspaceId,
    roomId: options.roomId,
    getGeneration: () => currentGeneration,
    getSyncedBase: () => {
      const bytes = Y.encodeStateAsUpdate(syncedBaseDoc);
      return bytes.byteLength > 2 ? bytes : null;
    },
    getLocalEditSeq: () => syncState.getLocalEditSeq(),
    isSynced: () => status === "synced",
    isRecovering: () => pendingRecovery !== null,
    isDestroyed: () => destroyed,
    socket: () => connectionManager?.getActiveSocket() ?? null,
    notify,
    notifyAwareness,
    onLocalEdit: (sent) => {
      syncState.recordLocalEdit(sent);
    },
    onStateBytesChange: (bytes) => {
      syncState.updateStateBytes(bytes);
    },
    onPersistSuccess: (seq) => {
      syncState.recordPersistSuccess(seq);
    },
    onPersistError: (err) => {
      syncState.recordPersistFailure(err);
    },
    onSendError: (err) => {
      syncState.recordSyncFailure(err);
    },
  });

  const setStatus = (next: CollabConnectionStatus) => {
    if (status === next) return;
    status = next;
    options.onStatusChange?.(next);
    notify();
  };

  const markSynced = () => {
    if (!syncedSettled) {
      syncedSettled = true;
      resolveSynced();
    }
    syncState.recordSynced();
    setStatus("synced");
  };

  const failSynced = (message: string) => {
    if (syncedSettled) return;
    syncedSettled = true;
    rejectSynced(new Error(message));
  };

  const beginStaleGenerationRecovery = (serverGeneration: number | undefined) => {
    const fallbackNext = (currentGeneration ?? COLLAB_INITIAL_GENERATION) + 1;
    if (!pendingRecovery) {
      pendingRecovery = {
        targetGeneration: serverGeneration ?? fallbackNext,
        baseState: Y.encodeStateAsUpdate(syncedBaseDoc),
      };
      return;
    }
    if (serverGeneration !== undefined) {
      pendingRecovery.targetGeneration = serverGeneration;
    }
  };

  const swapActiveDoc = (nextDoc: Y.Doc) => {
    const oldBundle = bundle;
    bundle = createCollabDocBundle(nextDoc, field, options.extraUndoFields, oldBundle.awareness);
    sync.rebind(bundle.doc, bundle.awareness);
    destroyCollabDocBundle(oldBundle);
    if (bundle.awareness.getLocalState() !== null) {
      sync.sendAwarenessState([bundle.doc.clientID]);
    }
  };

  const resetDocAfterReadOnlyRejection = () => {
    const nextDoc = new Y.Doc();
    const baseBytes = Y.encodeStateAsUpdate(syncedBaseDoc);
    if (baseBytes.byteLength > 2) {
      Y.applyUpdate(nextDoc, baseBytes, REMOTE_ORIGIN);
    }
    swapActiveDoc(nextDoc);
    sync.sendSyncStep1(bundle.doc);
    sync.schedulePersist();
    options.onGenerationChange?.(currentGeneration ?? COLLAB_INITIAL_GENERATION);
  };

  const handleServerWireMessage = (rawJson: string) => {
    const next = dispatchServerWireMessage(rawJson, {
      syncState,
      onError: (error) => {
        if (error.code === "read_only") {
          hadReadOnlyRejection = true;
        }
        options.onError?.(error);
      },
      ...(options.onReadOnlyChange && { onReadOnlyChange: options.onReadOnlyChange }),
      onGeneration: (generation) => {
        if (pendingRecovery) {
          pendingRecovery.targetGeneration = generation;
          return;
        }
        if (currentGeneration !== generation) {
          currentGeneration = generation;
          sync.schedulePersist();
        }
      },
      onStaleGeneration: beginStaleGenerationRecovery,
    });
    if (next !== undefined) {
      readOnly = next.readOnly;
      readOnlyReason = next.readOnly ? next.reason : null;
      if (!next.readOnly && hadReadOnlyRejection) {
        hadReadOnlyRejection = false;
        resetDocAfterReadOnlyRejection();
      }
      notify();
    }
  };

  const finishGenerationRecovery = (
    ws: CollabWebSocket,
    recoveryDoc: Y.Doc,
    recoverySyncedBase: Y.Doc,
  ) => {
    if (!pendingRecovery) return;
    const { targetGeneration, baseState } = pendingRecovery;
    const handles = replayAndBuildRecoveryHandles({
      ws,
      activeDoc: bundle.doc,
      activeAwareness: bundle.awareness,
      recoveryDoc,
      baseState,
      field,
      ...(options.extraUndoFields && { extraUndoFields: options.extraUndoFields }),
      sync,
    });

    const oldBundle = bundle;
    const oldSyncedBase = syncedBaseDoc;

    bundle = {
      doc: recoveryDoc,
      fragment: handles.fragment,
      awareness: handles.awareness,
      undoManager: handles.undoManager,
    };
    syncedBaseDoc = recoverySyncedBase;
    currentGeneration = targetGeneration;
    pendingRecovery = null;
    connectionManager?.resetStaleRetries();

    sync.rebind(bundle.doc, bundle.awareness);
    syncState.updateStateBytes(Y.encodeStateAsUpdate(bundle.doc).byteLength);
    destroyCollabDocBundle(oldBundle);
    if (bundle.awareness.getLocalState() !== null) {
      sync.sendAwarenessState([bundle.doc.clientID]);
    }
    oldSyncedBase.destroy();
    sync.schedulePersist();
    options.onGenerationChange?.(targetGeneration);
    markSynced();
    notify();
  };

  connectionManager = createCollabConnectionManager({
    workspaceId: options.workspaceId,
    roomId: options.roomId,
    serviceOrigin: options.serviceOrigin,
    clientSessionId,
    getToken: options.getToken,
    connectWebSocket,
    persistence,
    reconnectConfig,
    sync,
    isDestroyed: () => destroyed,
    isDesiredOnline: () => desiredOnline,
    setDesiredOnline: (next) => {
      desiredOnline = next;
    },
    getStatus: () => status,
    setStatus,
    markSynced,
    failSynced,
    getConnectGeneration: () =>
      pendingRecovery ? pendingRecovery.targetGeneration : currentGeneration,
    isRecovering: () => pendingRecovery !== null,
    beginStaleGenerationRecovery,
    finishGenerationRecovery,
    handleServerWireMessage,
    getActiveDoc: () => bundle.doc,
    getSyncedBaseDoc: () => syncedBaseDoc,
    getActiveAwareness: () => bundle.awareness,
    onSyncError: (error) => {
      syncState.recordSyncFailure(error);
    },
    ...(options.onRevoked && { onRevoked: options.onRevoked }),
  });

  const localReady = (async () => {
    if (persistence) {
      const hydratedGeneration = await hydrateLocalCollabDoc({
        persistence,
        workspaceId: options.workspaceId,
        roomId: options.roomId,
        activeDoc: bundle.doc,
        syncedBaseDoc,
        syncState,
        isDestroyed: () => destroyed,
      });
      if (hydratedGeneration !== null) {
        currentGeneration = hydratedGeneration;
      }
    }
    if (desiredOnline && !destroyed) {
      void connectionManager.openSocket();
    }
  })();

  return {
    ...createCollabEditingApi(
      () => bundle.doc,
      () => bundle.fragment,
      () => bundle.undoManager,
      field,
    ),
    workspaceId: options.workspaceId,
    roomId: options.roomId,
    get document() {
      return bundle.doc;
    },
    get undoManager() {
      return bundle.undoManager;
    },
    get awareness() {
      return bundle.awareness;
    },
    caretProvider: {
      get awareness() {
        return bundle.awareness;
      },
    },
    localReady,
    synced,
    getStatus: () => status,
    getSyncState: () => syncState.getSnapshot(status),
    getPendingChangesCount: () => syncState.getPendingChangesCount(),
    getSaveError: () => syncState.getSaveError(),
    getSyncError: () => syncState.getSyncError(),
    getGeneration: () => currentGeneration,
    isReadOnly: () => readOnly,
    getReadOnlyReason: () => readOnlyReason,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    subscribeAwareness: (listener) => {
      awarenessListeners.add(listener);
      return () => void awarenessListeners.delete(listener);
    },
    setLocalUser: (user) => bundle.awareness.setLocalStateField("user", user),
    setLocalSelection: (selection) => bundle.awareness.setLocalStateField("cursor", selection),
    getRemoteStates: () => readRemotePresences(bundle.awareness, bundle.doc.clientID),
    connect() {
      if (destroyed || status === "revoked") return;
      desiredOnline = true;
      void localReady.then(() => connectionManager.openSocket());
    },
    disconnect() {
      if (destroyed) return;
      desiredOnline = false;
      syncState.clearSyncError();
      connectionManager.disconnectSocket();
      setStatus("offline");
    },
    setOnline(online) {
      if (destroyed || (online && status === "revoked")) return;
      desiredOnline = online;
      if (online) void localReady.then(() => connectionManager.openSocket());
      else {
        syncState.clearSyncError();
        connectionManager.disconnectSocket();
        setStatus("offline");
      }
    },
    async retrySync() {
      if (destroyed || status === "revoked") return;
      desiredOnline = true;
      await localReady;
      if (destroyed) return;
      await connectionManager.retrySocket();
    },
    async retrySave() {
      if (destroyed) return false;
      return sync.persistNow();
    },
    async flushPersistence() {
      await sync.flush();
    },
    async destroy() {
      if (destroyed) return;
      await sync.flush();
      destroyed = true;
      desiredOnline = false;
      connectionManager.disconnectSocket();
      awarenessProtocol.removeAwarenessStates(
        bundle.awareness,
        [bundle.doc.clientID],
        LOCAL_ORIGIN,
      );
      sync.dispose();
      destroyCollabDocBundle(bundle);
      syncedBaseDoc.destroy();
      failSynced("closed");
      setStatus("closed");
      listeners.clear();
      awarenessListeners.clear();
    },
  };
}

export {
  listLocalCollabDocumentBodies,
  type LocalCollabDocumentBody,
} from "./client-local-bodies.ts";
export {
  getCollabRevision,
  listCollabRevisions,
  restoreCollabRevision,
  type CollabRevisionApiOptions,
} from "./client-revisions.ts";
export {
  createCollabBindingExtensions,
  persistLocalCollabMarkdown,
  sanitizeCollabCaretColor,
  type CollabBindingExtensionsOptions,
} from "./client-bindings.ts";
