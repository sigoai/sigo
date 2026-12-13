import type { AnyExtension, JSONContent } from "@tiptap/core";
import { Collaboration } from "@tiptap/extension-collaboration";
import {
  CollaborationCaret,
  type CollaborationCaretOptions,
} from "@tiptap/extension-collaboration-caret";
import type { DecorationAttrs } from "@tiptap/pm/view";
import {
  prosemirrorJSONToYXmlFragment,
  ySyncPluginKey,
  yXmlFragmentToProsemirrorJSON,
} from "@tiptap/y-tiptap";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import { z } from "zod";

import {
  clearWorkspaceCollabStorage,
  deleteCollabDocumentStorage,
  getDefaultCollabPersistence,
  hasLocalCollabDocument,
  type CollabPersistencePort,
} from "./client-persistence.ts";
import {
  COLLAB_ROOM_PROTOCOL,
  COLLAB_XML_FRAGMENT_NAME,
  collabRevisionDetailSchema,
  collabRevisionSummarySchema,
  collabRoomPath,
  collabWireMessageSchema,
  getCollabProseMirrorSchema,
  markdownToProseMirrorJson,
  markdownToYjsState,
  proseMirrorJsonToMarkdown,
  type CollabErrorCode,
  type CollabRevisionDetail,
  type CollabRevisionSummary,
} from "./schema.ts";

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

const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;
const YPS_CUSTOM_PREFIX = "__YPS:";
const LOCAL_ORIGIN = "sigo-collab-local";
const REMOTE_ORIGIN = "sigo-collab-remote";
const IDB_ORIGIN = "sigo-collab-idb";

export type CollabConnectionStatus =
  | "connecting"
  | "connected"
  | "synced"
  | "offline"
  | "disconnected"
  | "revoked"
  | "closed";

export interface CollabAwarenessUser {
  readonly name: string;
  readonly color?: string | undefined;
  readonly accountId?: string | undefined;
}

export interface CollabCursorSelection {
  readonly anchor: number;
  readonly head: number;
}

export interface CollabRemotePresence {
  readonly clientId: number;
  readonly user: CollabAwarenessUser | null;
  readonly cursor: CollabCursorSelection | null;
  readonly raw: Readonly<Record<string, unknown>>;
}

export interface CollabSessionError {
  readonly code: CollabErrorCode;
  readonly message: string;
  readonly maxBytes?: number | undefined;
  readonly actualBytes?: number | undefined;
}

export interface CollabWebSocket {
  readonly readyState: number;
  send(data: string | ArrayBuffer | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
  addEventListener(
    type: "open" | "message" | "close" | "error",
    listener: (event: { data?: unknown; code?: number; reason?: string }) => void,
  ): void;
}

export type CollabConnectWebSocket = (
  wsUrl: string,
  protocols: readonly string[],
  headers: Readonly<Record<string, string>>,
) => Promise<CollabWebSocket>;

export interface OpenCollabDocumentOptions {
  readonly workspaceId: string;
  readonly roomId: string;
  readonly serviceOrigin: string;
  readonly getToken: () => string | null | Promise<string | null>;
  readonly field?: string | undefined;
  readonly user?: CollabAwarenessUser | undefined;
  readonly online?: boolean | undefined;
  readonly persistence?: CollabPersistencePort | false | undefined;
  readonly connectWebSocket?: CollabConnectWebSocket | undefined;
  readonly reconnect?:
    | {
        readonly initialDelayMs?: number | undefined;
        readonly maxDelayMs?: number | undefined;
      }
    | false
    | undefined;
  readonly onStatusChange?: ((status: CollabConnectionStatus) => void) | undefined;
  readonly onError?: ((error: CollabSessionError) => void) | undefined;
  readonly onReadOnlyChange?: ((readOnly: boolean) => void) | undefined;
  readonly onRevoked?: ((reason: string) => void) | undefined;
}

export interface CollabCaretProvider {
  readonly awareness: awarenessProtocol.Awareness;
}

export interface CollabDocumentSession {
  readonly workspaceId: string;
  readonly roomId: string;
  /** Live Yjs document handle for Tiptap `Collaboration.configure({ document })`. */
  readonly document: Y.Doc;
  /** Live Yjs Awareness handle for cursors, selections, and member names. */
  readonly awareness: awarenessProtocol.Awareness;
  /** Drop-in `provider` object for Tiptap `CollaborationCaret.configure({ provider })`. */
  readonly caretProvider: CollabCaretProvider;
  /** Resolves once locally persisted IndexedDB state has loaded into `document`. */
  readonly localReady: Promise<void>;
  /** Resolves on the first completed server sync exchange (or rejects if closed/revoked first). */
  readonly synced: Promise<void>;
  getStatus(): CollabConnectionStatus;
  isReadOnly(): boolean;
  subscribe(listener: () => void): () => void;
  subscribeAwareness(listener: () => void): () => void;
  getMarkdown(): string;
  /** Applies a full markdown replacement as a local Yjs change (never used for initial server seeding). */
  setMarkdown(markdown: string): void;
  /** Appends a paragraph node as a local Yjs change (preserves concurrent sibling edits). */
  appendParagraph(text: string): void;
  /** Appends text to the end of the last paragraph (or creates a paragraph) as a local Yjs change. */
  insertTextAtEnd(text: string): void;
  getStateByteLength(): number;
  setLocalUser(user: CollabAwarenessUser): void;
  setLocalSelection(selection: CollabCursorSelection | null): void;
  getRemoteStates(): readonly CollabRemotePresence[];
  undo(): boolean;
  redo(): boolean;
  canUndo(): boolean;
  canRedo(): boolean;
  connect(): void;
  disconnect(): void;
  setOnline(online: boolean): void;
  flushPersistence(): Promise<void>;
  destroy(): Promise<void>;
}

const awarenessUserSchema = z.object({
  name: z.string(),
  color: z.string().optional(),
  accountId: z.string().optional(),
});

const awarenessCursorSchema = z.object({
  anchor: z.number(),
  head: z.number(),
});

const SAFE_WS_SUBPROTOCOL_TOKEN = /^[A-Za-z0-9._-]+$/;
const B64U_TOKEN_PREFIX = "b64u.";

function encodeWebSocketSubprotocolToken(token: string): string {
  if (SAFE_WS_SUBPROTOCOL_TOKEN.test(token) && !token.startsWith(B64U_TOKEN_PREFIX)) {
    return token;
  }
  const bytes = new TextEncoder().encode(token);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  const base64url = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  return `${B64U_TOKEN_PREFIX}${base64url}`;
}

function toWebSocketOrigin(serviceOrigin: string): string {
  const url = new URL(serviceOrigin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.origin;
}

function defaultConnectWebSocket(
  wsUrl: string,
  protocols: readonly string[],
): Promise<CollabWebSocket> {
  return new Promise<CollabWebSocket>((resolve, reject) => {
    const ws = new WebSocket(wsUrl, [...protocols]);
    ws.binaryType = "arraybuffer";
    const onOpen = () => {
      cleanup();
      resolve({
        get readyState() {
          return ws.readyState;
        },
        send(data) {
          if (typeof data === "string" || data instanceof ArrayBuffer) {
            ws.send(data);
            return;
          }
          const copy = new Uint8Array(data.byteLength);
          copy.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
          ws.send(copy);
        },
        close(code, reason) {
          ws.close(code, reason);
        },
        addEventListener(type, listener) {
          if (type === "message") {
            ws.addEventListener("message", (event) => listener({ data: event.data }));
          } else if (type === "close") {
            ws.addEventListener("close", (event) =>
              listener({ code: event.code, reason: event.reason }),
            );
          } else if (type === "error") {
            ws.addEventListener("error", () => listener({}));
          } else {
            ws.addEventListener("open", () => listener({}));
          }
        },
      });
    };
    const onError = () => {
      cleanup();
      reject(new Error("CollabRoom WebSocket connection failed."));
    };
    const onClose = (event: CloseEvent) => {
      cleanup();
      reject(new Error(`CollabRoom WebSocket closed during handshake (${String(event.code)}).`));
    };
    const cleanup = () => {
      ws.removeEventListener("open", onOpen);
      ws.removeEventListener("error", onError);
      ws.removeEventListener("close", onClose);
    };
    ws.addEventListener("open", onOpen);
    ws.addEventListener("error", onError);
    ws.addEventListener("close", onClose);
  });
}

function messageToBytes(raw: unknown): Uint8Array | null {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  return null;
}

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

  // Track only local edits (never remote sync updates or IndexedDB hydration).
  const undoManager = new Y.UndoManager(fragment, {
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
  let persistChain: Promise<void> = Promise.resolve();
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
    if (!syncedSettled) {
      syncedSettled = true;
      rejectSynced(new Error(message));
    }
  };

  const schedulePersist = () => {
    if (!persistence || destroyed) return;
    const snapshot = Y.encodeStateAsUpdate(doc);
    persistChain = persistChain
      .then(() => persistence.save(options.workspaceId, options.roomId, snapshot))
      .catch(() => {
        // Persistence errors do not break in-memory editing.
      });
  };

  const sendBinary = (payload: Uint8Array) => {
    if (!activeSocket || activeSocket.readyState !== 1) return;
    try {
      activeSocket.send(payload);
    } catch {
      // Ignore send errors on closing sockets.
    }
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
    if (origin !== IDB_ORIGIN) {
      schedulePersist();
    }
    if (origin !== REMOTE_ORIGIN && origin !== IDB_ORIGIN && activeSocket?.readyState === 1) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.writeUpdate(encoder, update);
      sendBinary(encoding.toUint8Array(encoder));
    }
    notify();
  };

  const onAwarenessUpdate = (
    changes: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ) => {
    if (origin !== REMOTE_ORIGIN && activeSocket?.readyState === 1) {
      const changed = [...changes.added, ...changes.updated, ...changes.removed];
      sendAwarenessState(changed);
    }
    for (const listener of awarenessListeners) listener();
  };

  doc.on("update", onDocUpdate);
  awareness.on("update", onAwarenessUpdate);

  const handleServerWireMessage = (rawJson: string) => {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawJson);
    } catch {
      return;
    }
    const parsed = collabWireMessageSchema.safeParse(parsedJson);
    if (!parsed.success) return;
    if (parsed.data.type === "error") {
      options.onError?.({
        code: parsed.data.code,
        message: parsed.data.message,
        ...(parsed.data.maxBytes !== undefined && { maxBytes: parsed.data.maxBytes }),
        ...(parsed.data.actualBytes !== undefined && { actualBytes: parsed.data.actualBytes }),
      });
    } else {
      readOnly = parsed.data.readOnly;
      options.onReadOnlyChange?.(readOnly);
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
            sendBinary(encoding.toUint8Array(encoder));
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
      sendSyncStep1();
      if (awareness.getLocalState() !== null) {
        sendAwarenessState([doc.clientID]);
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
    workspaceId: options.workspaceId,
    roomId: options.roomId,
    document: doc,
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

    getMarkdown() {
      if (fragment.length === 0) return "";
      const json = yXmlFragmentToProsemirrorJSON(fragment) as JSONContent;
      return proseMirrorJsonToMarkdown(json);
    },

    setMarkdown(markdown) {
      const schema = getCollabProseMirrorSchema();
      doc.transact(() => {
        if (fragment.length > 0) {
          fragment.delete(0, fragment.length);
        }
        if (markdown.trim().length > 0) {
          prosemirrorJSONToYXmlFragment(schema, markdownToProseMirrorJson(markdown), fragment);
        }
      }, LOCAL_ORIGIN);
    },

    appendParagraph(text) {
      doc.transact(() => {
        const paragraph = new Y.XmlElement("paragraph");
        if (text.length > 0) {
          const xmlText = new Y.XmlText();
          xmlText.insert(0, text);
          paragraph.insert(0, [xmlText]);
        }
        fragment.push([paragraph]);
      }, LOCAL_ORIGIN);
    },

    insertTextAtEnd(text) {
      if (text.length === 0) return;
      doc.transact(() => {
        const last = fragment.length > 0 ? fragment.get(fragment.length - 1) : null;
        if (last instanceof Y.XmlElement && last.nodeName === "paragraph") {
          const lastChild = last.length > 0 ? last.get(last.length - 1) : null;
          if (lastChild instanceof Y.XmlText) {
            lastChild.insert(lastChild.length, text);
            return;
          }
          const xmlText = new Y.XmlText();
          xmlText.insert(0, text);
          last.push([xmlText]);
          return;
        }
        const paragraph = new Y.XmlElement("paragraph");
        const xmlText = new Y.XmlText();
        xmlText.insert(0, text);
        paragraph.insert(0, [xmlText]);
        fragment.push([paragraph]);
      }, LOCAL_ORIGIN);
    },

    getStateByteLength() {
      return Y.encodeStateAsUpdate(doc).byteLength;
    },

    setLocalUser(user) {
      awareness.setLocalStateField("user", user);
    },

    setLocalSelection(selection) {
      awareness.setLocalStateField("cursor", selection);
    },

    getRemoteStates() {
      const result: CollabRemotePresence[] = [];
      for (const [clientId, rawState] of awareness.getStates()) {
        if (clientId === doc.clientID) continue;
        if (typeof rawState !== "object" || rawState === null) continue;
        const record = rawState as Record<string, unknown>;
        const parsedUser = awarenessUserSchema.safeParse(record["user"]);
        const parsedCursor = awarenessCursorSchema.safeParse(record["cursor"]);
        result.push({
          clientId,
          user: parsedUser.success ? parsedUser.data : null,
          cursor: parsedCursor.success ? parsedCursor.data : null,
          raw: record,
        });
      }
      return result;
    },

    undo() {
      if (undoManager.undoStack.length === 0) return false;
      undoManager.undo();
      return true;
    },

    redo() {
      if (undoManager.redoStack.length === 0) return false;
      undoManager.redo();
      return true;
    },

    canUndo() {
      return undoManager.undoStack.length > 0;
    },

    canRedo() {
      return undoManager.redoStack.length > 0;
    },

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
      if (online) {
        if (destroyed || status === "revoked") return;
        desiredOnline = true;
        void localReady.then(() => openSocket());
      } else {
        if (destroyed) return;
        desiredOnline = false;
        disconnectSocket();
        setStatus("offline");
      }
    },

    async flushPersistence() {
      schedulePersist();
      await persistChain;
    },

    async destroy() {
      if (destroyed) return;
      await persistChain;
      destroyed = true;
      desiredOnline = false;
      disconnectSocket();
      awarenessProtocol.removeAwarenessStates(awareness, [doc.clientID], LOCAL_ORIGIN);
      doc.off("update", onDocUpdate);
      awareness.off("update", onAwarenessUpdate);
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

export interface CollabRevisionApiOptions {
  readonly serviceOrigin: string;
  readonly workspaceId: string;
  readonly roomId: string;
  readonly getToken: () => string | null | Promise<string | null>;
  readonly fetch?: typeof globalThis.fetch | undefined;
  readonly signal?: AbortSignal | undefined;
}

const revisionsListResponseSchema = z.object({
  revisions: z.array(collabRevisionSummarySchema),
});

const revisionDetailResponseSchema = z.object({
  revision: collabRevisionDetailSchema,
});

const restoreRevisionResponseSchema = z.object({
  revision: collabRevisionSummarySchema,
  markdown: z.string(),
});

/** Lists Description revisions for a room from the API origin. */
export async function listCollabRevisions(
  options: CollabRevisionApiOptions,
): Promise<readonly CollabRevisionSummary[]> {
  const token = await options.getToken();
  const fetcher = options.fetch ?? globalThis.fetch;
  const response = await fetcher(
    `${options.serviceOrigin}${collabRoomPath(options.workspaceId, options.roomId)}/revisions`,
    {
      method: "GET",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      ...(options.signal !== undefined && { signal: options.signal }),
    },
  );
  if (!response.ok) {
    throw new Error(`Failed to list revisions (${String(response.status)}).`);
  }
  return revisionsListResponseSchema.parse(await response.json()).revisions;
}

/** Reads a single Description revision (including its markdown body) from the API origin. */
export async function getCollabRevision(
  options: CollabRevisionApiOptions & { readonly revisionId: string },
): Promise<CollabRevisionDetail> {
  const token = await options.getToken();
  const fetcher = options.fetch ?? globalThis.fetch;
  const response = await fetcher(
    `${options.serviceOrigin}${collabRoomPath(options.workspaceId, options.roomId)}/revisions/${encodeURIComponent(options.revisionId)}`,
    {
      method: "GET",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      ...(options.signal !== undefined && { signal: options.signal }),
    },
  );
  if (!response.ok) {
    throw new Error(`Failed to read revision (${String(response.status)}).`);
  }
  return revisionDetailResponseSchema.parse(await response.json()).revision;
}

/** Restores a Description revision as a new forward Yjs edit without rewriting history. */
export async function restoreCollabRevision(
  options: CollabRevisionApiOptions & { readonly revisionId: string },
): Promise<{ readonly revision: CollabRevisionSummary; readonly markdown: string }> {
  const token = await options.getToken();
  const fetcher = options.fetch ?? globalThis.fetch;
  const response = await fetcher(
    `${options.serviceOrigin}${collabRoomPath(options.workspaceId, options.roomId)}/revisions/${encodeURIComponent(options.revisionId)}/restore`,
    {
      method: "POST",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      ...(options.signal !== undefined && { signal: options.signal }),
    },
  );
  if (!response.ok) {
    throw new Error(`Failed to restore revision (${String(response.status)}).`);
  }
  return restoreRevisionResponseSchema.parse(await response.json());
}

export interface CollabBindingExtensionsOptions {
  readonly session: CollabDocumentSession;
  readonly field?: string | undefined;
  readonly user?: CollabAwarenessUser | undefined;
  readonly renderCaret?: CollaborationCaretOptions["render"] | undefined;
  readonly renderSelection?: ((user: Record<string, unknown>) => DecorationAttrs) | undefined;
}

interface MinimalDomElement {
  className: string;
  textContent: string | null;
  readonly style: { setProperty(name: string, value: string): void };
  setAttribute(name: string, value: string): void;
  appendChild(child: MinimalDomElement): void;
}

interface MinimalDomDocument {
  createElement(tag: string): MinimalDomElement;
}

const DEFAULT_CARET_COLOR = "var(--label-violet)";
const SAFE_HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const SAFE_TOKEN_COLOR_RE =
  /^var\(--(?:accent|label-(?:gray|red|orange|yellow|green|teal|blue|violet))\)$/;

/**
 * Strictly validates an untrusted remote awareness color before placing it into CSS properties or inline style strings.
 * Permits only safe `#rgb`/`#rrggbb` hex values and known design-token variables (`var(--label-*)`, `var(--accent)`),
 * failing closed to `var(--label-violet)` on any other input.
 */
export function sanitizeCollabCaretColor(raw: unknown): string {
  if (typeof raw !== "string") return DEFAULT_CARET_COLOR;
  const trimmed = raw.trim();
  if (SAFE_HEX_COLOR_RE.test(trimmed) || SAFE_TOKEN_COLOR_RE.test(trimmed)) {
    return trimmed;
  }
  return DEFAULT_CARET_COLOR;
}

function defaultRenderCaret(
  user: Record<string, unknown>,
): ReturnType<CollaborationCaretOptions["render"]> {
  const doc = Reflect.get(globalThis, "document") as MinimalDomDocument;
  const name = typeof user["name"] === "string" ? user["name"].trim() : "";
  const color = sanitizeCollabCaretColor(user["color"]);

  const cursor = doc.createElement("span");
  cursor.className = "sigo-collab-caret";
  cursor.style.setProperty("--collab-caret-color", color);
  if (name.length > 0) {
    cursor.setAttribute("role", "img");
    cursor.setAttribute("aria-label", `${name} is editing here`);
    const label = doc.createElement("span");
    label.className = "sigo-collab-caret-label";
    label.setAttribute("aria-hidden", "true");
    label.textContent = name;
    cursor.appendChild(label);
  }
  return cursor as unknown as ReturnType<CollaborationCaretOptions["render"]>;
}

function defaultRenderSelection(user: Record<string, unknown>): DecorationAttrs {
  const color = sanitizeCollabCaretColor(user["color"]);
  return {
    nodeName: "span",
    class: "sigo-collab-selection",
    style: `--collab-caret-color: ${color}`,
  };
}

/**
 * Builds the Tiptap `Collaboration` + `CollaborationCaret` extensions bound to a live
 * `CollabDocumentSession` while keeping all Yjs / `@tiptap/y-tiptap` imports quarantined inside `@sigo/collab`.
 */
export function createCollabBindingExtensions(
  options: CollabBindingExtensionsOptions,
): AnyExtension[] {
  const field = options.field ?? COLLAB_XML_FRAGMENT_NAME;
  const caretUser = options.user
    ? {
        name: options.user.name,
        color: sanitizeCollabCaretColor(options.user.color),
        ...(options.user.accountId !== undefined && { accountId: options.user.accountId }),
      }
    : {};

  return [
    Collaboration.configure({
      document: options.session.document,
      field,
      yUndoOptions: {
        trackedOrigins: [ySyncPluginKey, LOCAL_ORIGIN, null],
      },
    }),
    CollaborationCaret.configure({
      provider: options.session.caretProvider,
      user: caretUser,
      render: options.renderCaret ?? defaultRenderCaret,
      selectionRender: options.renderSelection ?? defaultRenderSelection,
    }),
  ];
}

/**
 * Creates a client-owned Yjs document from markdown and persists it into IndexedDB for a newly
 * created Task (online or offline, ADR-0060). Never used to overwrite existing remote rooms.
 */
export async function persistLocalCollabMarkdown(
  workspaceId: string,
  roomId: string,
  markdown: string,
  persistence: CollabPersistencePort = getDefaultCollabPersistence(),
): Promise<boolean> {
  if (markdown.trim().length === 0) return false;
  const existing = await hasLocalCollabDocument(workspaceId, roomId, persistence);
  if (existing) return true;
  const state = markdownToYjsState(markdown);
  await persistence.save(workspaceId, roomId, state);
  return true;
}
