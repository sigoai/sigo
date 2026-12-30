import * as Y from "yjs";

import { createCollabConnectionManager } from "./client-connection.ts";
import { createCollabDocBundle } from "./client-doc-state.ts";
import { createCollabDocumentSync } from "./client-document-sync.ts";
import { createCollabEditingApi } from "./client-edits.ts";
import {
  collabBinding,
  getDefaultCollabPersistence,
  type CollabPersistencePort,
} from "./client-persistence.ts";
import {
  buildResetBundleFromBase,
  dispatchServerWireMessage,
  disposeCollabResources,
  hydrateLocalCollabDoc,
  replayAndBuildRecoveryHandles,
  resolveClientSessionId,
  sessionListeners,
  swapCollabBundle,
} from "./client-session-helpers.ts";
import {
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

export * from "./client-exports.ts";
/**
 * Opens a collaborative rich-text body (`CollabRoom`) with IndexedDB offline persistence,
 * room generation tracking + 3-way block replay on `stale_generation`, live Yjs sync + awareness,
 * and a local-only UndoManager (ADR-0060/0069).
 */
export function openCollabDocument(options: OpenCollabDocumentOptions): CollabDocumentSession {
  const binding = collabBinding(options.workspaceId, options.serviceOrigin);
  const field = options.field ?? COLLAB_XML_FRAGMENT_NAME;
  const persistence: CollabPersistencePort | null =
    options.persistence === false
      ? null
      : (options.persistence ?? getDefaultCollabPersistence(options.workspaceId));
  const connectWebSocket = options.connectWebSocket ?? defaultConnectWebSocket;
  const reconnectConfig =
    options.reconnect === false
      ? null
      : {
          initialDelayMs: options.reconnect?.initialDelayMs ?? 250,
          maxDelayMs: options.reconnect?.maxDelayMs ?? 10_000,
        };

  let bundle = createCollabDocBundle(new Y.Doc(), field, options.extraUndoFields);
  // Local edits only change the active document. Re-encode the recovery base
  // after its own transactions, including hydration and remote updates.
  let encodedBase: Uint8Array | undefined;
  const trackSyncedBase = (doc: Y.Doc) => {
    encodedBase = undefined;
    doc.on("afterTransaction", () => {
      encodedBase = undefined;
    });
    return doc;
  };
  let syncedBaseDoc = trackSyncedBase(new Y.Doc());
  const getSyncedBase = () => {
    encodedBase ??= Y.encodeStateAsUpdate(syncedBaseDoc);
    return encodedBase;
  };
  const clientSessionId = resolveClientSessionId(bundle.doc.clientID);
  if (options.user) bundle.awareness.setLocalStateField("user", options.user);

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

  const listeners = sessionListeners();
  const revisionListeners = sessionListeners();
  const awarenessListeners = sessionListeners();
  const { notify } = listeners;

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
      const bytes = getSyncedBase();
      return bytes.byteLength > 2 ? bytes : null;
    },
    getLocalEditSeq: () => syncState.getLocalEditSeq(),
    isSynced: () => status === "synced",
    isRecovering: () => pendingRecovery !== null,
    // A revoked room is being erased, including when the editor next flushes on unmount.
    isDestroyed: () => destroyed || status === "revoked",
    socket: () => connectionManager?.getActiveSocket() ?? null,
    notify,
    notifyAwareness: awarenessListeners.notify,
    onLocalEdit: (sent) => syncState.recordLocalEdit(sent),
    onStateBytesChange: (bytes) => syncState.updateStateBytes(bytes),
    onPersistSuccess: (seq) => syncState.recordPersistSuccess(seq),
    onPersistError: (err) => void syncState.recordPersistFailure(err),
    onSendError: (err) => syncState.recordSyncFailure(err),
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
        baseState: getSyncedBase(),
      };
      return;
    }
    if (serverGeneration !== undefined) {
      pendingRecovery.targetGeneration = serverGeneration;
    }
  };

  const resetDocAfterReadOnlyRejection = () => {
    bundle = buildResetBundleFromBase({
      oldBundle: bundle,
      syncedBaseDoc,
      field,
      ...(options.extraUndoFields && { extraUndoFields: options.extraUndoFields }),
      sync,
      syncState,
    });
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
      onRevisionsChanged: revisionListeners.notify,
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
    const oldSyncedBase = syncedBaseDoc;
    syncedBaseDoc = trackSyncedBase(recoverySyncedBase);
    currentGeneration = targetGeneration;
    pendingRecovery = null;
    connectionManager?.resetStaleRetries();
    bundle = swapCollabBundle(bundle, { doc: recoveryDoc, ...handles }, sync, syncState);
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
    recoveryGeneration: binding?.scope.recoveryGeneration ?? 1,
    ...(binding && { accountId: binding.scope.accountId }),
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
    onSyncError: (error) => syncState.recordSyncFailure(error),
    ...(options.onRevoked && { onRevoked: options.onRevoked }),
  });

  const localReady = (async () => {
    if (persistence) {
      const loaded = await hydrateLocalCollabDoc({
        persistence,
        workspaceId: options.workspaceId,
        roomId: options.roomId,
        activeDoc: bundle.doc,
        syncedBaseDoc,
        syncState,
        isDestroyed: () => destroyed,
      });
      if (loaded) {
        sync.rememberLoaded(loaded);
        currentGeneration = loaded.generation ?? COLLAB_INITIAL_GENERATION;
      }
    }
    if (desiredOnline && !destroyed) {
      void connectionManager.openSocket();
    }
  })();

  const invalidate = () => {
    if (destroyed) return;
    const revoked = binding?.controller.signal.reason === "revoked";
    desiredOnline = false;
    destroyed = true;
    connectionManager?.disconnectSocket();
    disposeCollabResources(bundle, syncedBaseDoc, sync);
    bundle = createCollabDocBundle(new Y.Doc(), field);
    bundle.awareness.destroy();
    failSynced("Workspace access changed. Reopen the editor.");
    setStatus(revoked ? "revoked" : "closed");
  };
  binding?.controller.signal.addEventListener("abort", invalidate, { once: true });

  const goOffline = () => {
    desiredOnline = false;
    syncState.clearSyncError();
    connectionManager?.disconnectSocket();
    setStatus("offline");
  };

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
    subscribe: listeners.subscribe,
    subscribeRevisions: revisionListeners.subscribe,
    subscribeAwareness: awarenessListeners.subscribe,
    setLocalUser: (user) => bundle.awareness.setLocalStateField("user", user),
    setLocalSelection: (selection) => bundle.awareness.setLocalStateField("cursor", selection),
    getRemoteStates: () => readRemotePresences(bundle.awareness, bundle.doc.clientID),
    connect() {
      if (destroyed || status === "revoked") return;
      desiredOnline = true;
      void localReady.then(() => connectionManager.openSocket());
    },
    disconnect() {
      if (!destroyed) goOffline();
    },
    setOnline(online) {
      if (destroyed || (online && status === "revoked")) return;
      if (online) {
        desiredOnline = true;
        void localReady.then(() => connectionManager.openSocket());
      } else {
        goOffline();
      }
    },
    async retrySync() {
      if (destroyed || status === "revoked") return;
      desiredOnline = true;
      await localReady;
      if (!destroyed) await connectionManager.retrySocket();
    },
    retrySave: sync.persistNow,
    flushPersistence: sync.persistNow,
    async destroy() {
      if (destroyed) return;
      desiredOnline = false;
      connectionManager.disconnectSocket();
      await sync.persistBeforeClose();
      binding?.controller.signal.removeEventListener("abort", invalidate);
      if (destroyed) return;
      destroyed = true;
      disposeCollabResources(bundle, syncedBaseDoc, sync);
      failSynced("closed");
      setStatus("closed");
      listeners.clear();
      revisionListeners.clear();
      awarenessListeners.clear();
    },
  };
}
