import { ySyncPluginKey } from "@tiptap/y-tiptap";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";

import { createCollabDocumentSync } from "./client-document-sync.ts";
import { createCollabEditingApi } from "./client-edits.ts";
import {
  clearWorkspaceCollabStorage,
  deleteCollabDocumentStorage,
  getDefaultCollabPersistence,
  type CollabPersistencePort,
} from "./client-persistence.ts";
import {
  IDB_ORIGIN,
  LOCAL_ORIGIN,
  MESSAGE_AWARENESS,
  MESSAGE_SYNC,
  REMOTE_ORIGIN,
  YPS_CUSTOM_PREFIX,
  encodeWebSocketSubprotocolToken,
  defaultConnectWebSocket,
  messageToBytes,
  toWebSocketOrigin,
  readRemotePresences,
  applyServerWireMessage,
  type CollabConnectionStatus,
  type CollabDocumentSession,
  type CollabWebSocket,
  type OpenCollabDocumentOptions,
} from "./client-support.ts";

export type {
  CollabAwarenessUser,
  CollabCaretProvider,
  CollabConnectWebSocket,
  CollabConnectionStatus,
  CollabCursorSelection,
  CollabDocumentSession,
  CollabRemotePresence,
  CollabSessionError,
  CollabWebSocket,
  OpenCollabDocumentOptions,
} from "./client-support.ts";
import { COLLAB_ROOM_PROTOCOL, COLLAB_XML_FRAGMENT_NAME, collabRoomPath } from "./schema.ts";

// React-free client collaboration engine (ADR-0060):
// The sole client module allowed to touch Yjs directly. Opens a rich-text body against `CollabRoom`
// on the API origin (`/v1/workspaces/:id/rooms/:roomId`), persists Yjs state in IndexedDB for offline
// editing and automatic merge on reconnect, manages awareness presence, and isolates local-only undo.

export {
  COLLAB_IDB_NAME,
  COLLAB_IDB_VERSION,
  clearAllCollabStorage,
  clearWorkspaceCollabStorage,
  createIndexedDbCollabPersistence,
  deleteCollabDocumentStorage,
  hasLocalCollabDocument,
  type CollabPersistencePort,
} from "./client-persistence.ts";

/**
 * Opens a collaborative rich-text body (`CollabRoom`) with IndexedDB offline persistence,
 * live Yjs sync + awareness, and a local-only UndoManager (ADR-0060).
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

  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment(field);
  const clientSessionId =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : String(doc.clientID);
  const awareness = new awarenessProtocol.Awareness(doc);
  clearInterval(
    (awareness as unknown as { _checkInterval?: ReturnType<typeof setInterval> })._checkInterval,
  );

  const undoScopes = [
    fragment,
    ...(options.extraUndoFields ?? []).filter((f) => f !== field).map((f) => doc.getXmlFragment(f)),
  ];
  const undoManager = new Y.UndoManager(undoScopes, {
    trackedOrigins: new Set([LOCAL_ORIGIN, ySyncPluginKey, null]),
  });

  if (options.user) {
    awareness.setLocalStateField("user", options.user);
  }

  let status: CollabConnectionStatus = options.online === false ? "offline" : "connecting";
  let readOnly = false;
  let desiredOnline = options.online !== false;
  let destroyed = false;
  let activeSocket: CollabWebSocket | null = null;
  let connectingSocket = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectAttempt = 0;
  let resolveSynced!: () => void;
  let rejectSynced!: (err: Error) => void;
  let syncedSettled = false;

  const synced = new Promise<void>((resolve, reject) => {
    resolveSynced = resolve;
    rejectSynced = reject;
  });
  // Avoid unhandled rejections when callers only inspect status/callbacks.
  synced.catch(() => {});

  const listeners = new Set<() => void>();
  const awarenessListeners = new Set<() => void>();

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const notifyAwareness = () => {
    for (const listener of awarenessListeners) listener();
  };

  const sync = createCollabDocumentSync({
    doc,
    awareness,
    persistence,
    workspaceId: options.workspaceId,
    roomId: options.roomId,
    isDestroyed: () => destroyed,
    socket: () => activeSocket,
    notify,
    notifyAwareness,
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
    setStatus("synced");
  };

  const failSynced = (message: string) => {
    if (syncedSettled) return;
    syncedSettled = true;
    rejectSynced(new Error(message));
  };

  const handleServerWireMessage = (rawJson: string) => {
    const next = applyServerWireMessage(rawJson, {
      ...(options.onError && { onError: options.onError }),
      ...(options.onReadOnlyChange && { onReadOnlyChange: options.onReadOnlyChange }),
    });
    if (next !== undefined) {
      readOnly = next;
      notify();
    }
  };

  const clearReconnectTimer = () => {
    if (reconnectTimer !== undefined) {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
    }
  };

  const scheduleReconnect = () => {
    if (destroyed || !desiredOnline || !reconnectConfig || status === "revoked") return;
    clearReconnectTimer();
    const delay = Math.min(
      reconnectConfig.maxDelayMs,
      reconnectConfig.initialDelayMs * 2 ** reconnectAttempt,
    );
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      void openSocket();
    }, delay);
  };

  const openSocket = async () => {
    if (
      destroyed ||
      !desiredOnline ||
      connectingSocket ||
      activeSocket !== null ||
      status === "revoked"
    )
      return;
    connectingSocket = true;
    setStatus("connecting");
    try {
      const token = await options.getToken();
      if (destroyed || !desiredOnline) return;
      if (!token) {
        setStatus("disconnected");
        scheduleReconnect();
        return;
      }

      const wsUrl = `${toWebSocketOrigin(options.serviceOrigin)}${collabRoomPath(options.workspaceId, options.roomId)}?client=${encodeURIComponent(clientSessionId)}`;
      const ws = await connectWebSocket(
        wsUrl,
        [COLLAB_ROOM_PROTOCOL, encodeWebSocketSubprotocolToken(token)],
        {
          Authorization: `Bearer ${token}`,
        },
      );

      if (destroyed || !desiredOnline) {
        ws.close(1000, "client_closed");
        return;
      }

      activeSocket = ws;
      reconnectAttempt = 0;
      setStatus("connected");

      ws.addEventListener("message", (event) => {
        if (typeof event.data === "string") {
          if (event.data.startsWith(YPS_CUSTOM_PREFIX)) {
            handleServerWireMessage(event.data.slice(YPS_CUSTOM_PREFIX.length));
          }
          return;
        }
        const bytes = messageToBytes(event.data);
        if (!bytes || bytes.byteLength === 0) return;

        const decoder = decoding.createDecoder(bytes);
        const msgType = decoding.readVarUint(decoder);
        if (msgType === MESSAGE_SYNC) {
          const encoder = encoding.createEncoder();
          encoding.writeVarUint(encoder, MESSAGE_SYNC);
          const syncType = syncProtocol.readSyncMessage(decoder, encoder, doc, REMOTE_ORIGIN);
          if (encoding.length(encoder) > 1) {
            sync.sendPayload(encoding.toUint8Array(encoder));
          }
          if (syncType === syncProtocol.messageYjsSyncStep2) {
            markSynced();
          }
        } else if (msgType === MESSAGE_AWARENESS) {
          const payload = decoding.readVarUint8Array(decoder);
          awarenessProtocol.applyAwarenessUpdate(awareness, payload, REMOTE_ORIGIN);
        }
      });

      ws.addEventListener("close", (event) => {
        if (activeSocket === ws) activeSocket = null;
        if (destroyed) return;

        const code = event.code ?? 1000;
        const reason = event.reason ?? "";

        if (code === 4403) {
          desiredOnline = false;
          setStatus("revoked");
          failSynced(reason || "member_removed");
          if (persistence) {
            void clearWorkspaceCollabStorage(options.workspaceId, persistence);
          }
          options.onRevoked?.(reason || "member_removed");
          return;
        }
        if (code === 4404) {
          desiredOnline = false;
          setStatus(reason === "room_purged" ? "revoked" : "disconnected");
          failSynced(reason || "room_closed");
          if (reason === "room_purged" && persistence) {
            void deleteCollabDocumentStorage(options.workspaceId, options.roomId, persistence);
          }
          return;
        }

        if (desiredOnline) {
          setStatus("disconnected");
          scheduleReconnect();
        } else {
          setStatus("offline");
        }
      });

      // Kick off bidirectional Yjs sync and publish initial local awareness state.
      sync.sendSyncStep1();
      if (awareness.getLocalState() !== null) {
        sync.sendAwarenessState([doc.clientID]);
      }
    } catch {
      if (destroyed) return;
      if (desiredOnline) {
        setStatus("disconnected");
        scheduleReconnect();
      } else {
        setStatus("offline");
      }
    } finally {
      connectingSocket = false;
    }
  };

  const localReady = (async () => {
    if (persistence) {
      const saved = await persistence.load(options.workspaceId, options.roomId);
      if (saved && saved.byteLength > 0 && !destroyed) {
        Y.applyUpdate(doc, saved, IDB_ORIGIN);
      }
    }
    if (desiredOnline && !destroyed) {
      void openSocket();
    }
  })();

  const disconnectSocket = () => {
    clearReconnectTimer();
    if (activeSocket) {
      const ws = activeSocket;
      activeSocket = null;
      try {
        ws.close(1000, "client_offline");
      } catch {
        // Ignore close errors.
      }
    }
  };

  return {
    ...createCollabEditingApi(doc, fragment, undoManager, field),
    workspaceId: options.workspaceId,
    roomId: options.roomId,
    document: doc,
    undoManager,
    awareness,
    caretProvider: { awareness },
    localReady,
    synced,

    getStatus() {
      return status;
    },

    isReadOnly() {
      return readOnly;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    subscribeAwareness(listener) {
      awarenessListeners.add(listener);
      return () => {
        awarenessListeners.delete(listener);
      };
    },

    setLocalUser(user) {
      awareness.setLocalStateField("user", user);
    },

    setLocalSelection(selection) {
      awareness.setLocalStateField("cursor", selection);
    },

    getRemoteStates() {
      return readRemotePresences(awareness, doc.clientID);
    },

    undo() {
      return undoManager.undoStack.length > 0 ? (undoManager.undo(), true) : false;
    },
    redo() {
      return undoManager.redoStack.length > 0 ? (undoManager.redo(), true) : false;
    },
    canUndo: () => undoManager.undoStack.length > 0,
    canRedo: () => undoManager.redoStack.length > 0,
    connect() {
      if (destroyed || status === "revoked") return;
      desiredOnline = true;
      void localReady.then(() => openSocket());
    },
    disconnect() {
      if (destroyed) return;
      desiredOnline = false;
      disconnectSocket();
      setStatus("offline");
    },
    setOnline(online) {
      if (destroyed || (online && status === "revoked")) return;
      desiredOnline = online;
      if (online) void localReady.then(() => openSocket());
      else {
        disconnectSocket();
        setStatus("offline");
      }
    },

    async flushPersistence() {
      sync.schedulePersist();
      await sync.flush();
    },

    async destroy() {
      if (destroyed) return;
      await sync.flush();
      destroyed = true;
      desiredOnline = false;
      disconnectSocket();
      awarenessProtocol.removeAwarenessStates(awareness, [doc.clientID], LOCAL_ORIGIN);
      sync.dispose();
      undoManager.destroy();
      awareness.destroy();
      doc.destroy();
      failSynced("closed");
      setStatus("closed");
      listeners.clear();
      awarenessListeners.clear();
    },
  };
}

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
