// Shared client collaboration types, websocket token helpers, and awareness schemas.
import * as awarenessProtocol from "y-protocols/awareness";
import * as Y from "yjs";
import { z } from "zod";

import type { CollabPersistencePort } from "./client-persistence.ts";
import {
  collabWireMessageSchema,
  type CollabErrorCode,
  type CollabReadOnlyReason,
  type CollabSizeStatus,
} from "./schema.ts";

export const MESSAGE_SYNC = 0;
export const MESSAGE_AWARENESS = 1;
export const YPS_CUSTOM_PREFIX = "__YPS:";
export const LOCAL_ORIGIN = "sigo-collab-local";
export const REMOTE_ORIGIN = "sigo-collab-remote";
export const IDB_ORIGIN = "sigo-collab-idb";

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
  readonly generation?: number | undefined;
}

export interface CollabPersistenceError {
  readonly code: "quota_exceeded" | "storage_error";
  readonly message: string;
}

export interface CollabSyncError {
  readonly code: "connection_failed" | "send_failed" | "server_error" | "unauthorized";
  readonly message: string;
}

export interface CollabSizeState {
  readonly bytes: number;
  readonly maxBytes: number;
  readonly warningThresholdBytes: number;
  readonly status: CollabSizeStatus;
}

export interface CollabSyncState {
  readonly status: CollabConnectionStatus;
  readonly pendingChangesCount: number;
  readonly syncError: CollabSyncError | null;
  readonly saveError: CollabPersistenceError | null;
  readonly size: CollabSizeState;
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
  signal?: AbortSignal,
) => Promise<CollabWebSocket>;

export interface OpenCollabDocumentOptions {
  readonly workspaceId: string;
  readonly roomId: string;
  readonly serviceOrigin: string;
  readonly getToken: () => string | null | Promise<string | null>;
  readonly field?: string | undefined;
  readonly extraUndoFields?: readonly string[] | undefined;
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
  readonly onSaveError?: ((error: CollabPersistenceError | null) => void) | undefined;
  readonly onSyncError?: ((error: CollabSyncError | null) => void) | undefined;
  readonly onPendingChangesChange?: ((count: number) => void) | undefined;
  readonly onReadOnlyChange?:
    | ((readOnly: boolean, reason?: CollabReadOnlyReason) => void)
    | undefined;
  readonly onGenerationChange?: ((generation: number) => void) | undefined;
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
  /** Shared local-only Yjs UndoManager spanning the body (and any extra tracked fragments like `title`). */
  readonly undoManager: Y.UndoManager;
  /** Live Yjs Awareness handle for cursors, selections, and member names. */
  readonly awareness: awarenessProtocol.Awareness;
  /** Drop-in `provider` object for Tiptap `CollaborationCaret.configure({ provider })`. */
  readonly caretProvider: CollabCaretProvider;
  /** Resolves once locally persisted IndexedDB state has loaded into `document`. */
  readonly localReady: Promise<void>;
  /** Resolves on the first completed server sync exchange (or rejects if closed/revoked first). */
  readonly synced: Promise<void>;
  getStatus(): CollabConnectionStatus;
  getSyncState(): CollabSyncState;
  getPendingChangesCount(): number;
  getSaveError(): CollabPersistenceError | null;
  getSyncError(): CollabSyncError | null;
  getGeneration(): number | null;
  isReadOnly(): boolean;
  getReadOnlyReason(): CollabReadOnlyReason | null;
  subscribe(listener: () => void): () => void;
  subscribeRevisions(listener: () => void): () => void;
  subscribeAwareness(listener: () => void): () => void;
  getMarkdown(): string;
  /** Reads the body fragment as plain text without allocating a ProseMirror editor. */
  getPlainText(): string;
  /** Reads the collaborative `title` fragment plain text (empty string when unset). */
  getTitle(): string;
  /** Replaces the collaborative `title` fragment as a local Yjs change. */
  setTitle(title: string): void;
  /** Returns all blockId values in document order across every block in the shared fragment. */
  getBlockIds(): readonly string[];
  /** Applies a full markdown replacement as a local Yjs change (never used for initial server seeding). */
  setMarkdown(markdown: string): void;
  /** Appends a paragraph node as a local Yjs change (preserves concurrent sibling edits). */
  appendParagraph(text: string): void;
  /** Appends text to the end of the last paragraph (or creates a paragraph) as a local Yjs change. */
  insertTextAtEnd(text: string): void;
  /** Replaces the text content of the top-level block matching `blockId` as a local Yjs change. */
  updateBlockText(blockId: string, text: string): boolean;
  /** Deletes the top-level block matching `blockId` as a local Yjs change. */
  deleteBlock(blockId: string): boolean;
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
  retrySync(): Promise<void>;
  retrySave(): Promise<boolean>;
  /** True only when the requested snapshot is durable in the active local store. */
  flushPersistence(): Promise<boolean>;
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

export function encodeWebSocketSubprotocolToken(token: string): string {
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

export function toWebSocketOrigin(serviceOrigin: string): string {
  const url = new URL(serviceOrigin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.origin;
}

export function defaultConnectWebSocket(
  wsUrl: string,
  protocols: readonly string[],
  _headers: Readonly<Record<string, string>>,
  signal?: AbortSignal,
): Promise<CollabWebSocket> {
  return new Promise<CollabWebSocket>((resolve, reject) => {
    signal?.throwIfAborted();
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
    const onAbort = () => {
      cleanup();
      reject(signal?.reason);
      ws.close();
    };
    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
      ws.removeEventListener("open", onOpen);
      ws.removeEventListener("error", onError);
      ws.removeEventListener("close", onClose);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    ws.addEventListener("open", onOpen);
    ws.addEventListener("error", onError);
    ws.addEventListener("close", onClose);
  });
}

export function messageToBytes(raw: unknown): Uint8Array | null {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  return null;
}

/** Read remote awareness states with validated user and cursor fields. */
export function readRemotePresences(
  awareness: awarenessProtocol.Awareness,
  localClientId: number,
): CollabRemotePresence[] {
  const result: CollabRemotePresence[] = [];
  for (const [clientId, rawState] of awareness.getStates()) {
    if (clientId === localClientId) continue;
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
}

/** Apply one `__YPS:` wire message and dispatch typed callbacks for errors, roles, and room generations. */
export function applyServerWireMessage(
  rawJson: string,
  handlers: {
    onError?: (error: CollabSessionError) => void;
    onReadOnlyChange?: (readOnly: boolean, reason?: CollabReadOnlyReason) => void;
    onRevisionsChanged?: () => void;
    onGeneration?: (generation: number) => void;
    onStaleGeneration?: (generation: number | undefined) => void;
  },
): { readonly readOnly: boolean; readonly reason: CollabReadOnlyReason } | undefined {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawJson);
  } catch {
    return undefined;
  }
  const parsed = collabWireMessageSchema.safeParse(parsedJson);
  if (!parsed.success) return undefined;
  if (parsed.data.type === "revisions_changed") {
    handlers.onRevisionsChanged?.();
    return undefined;
  }
  if (parsed.data.type === "error") {
    handlers.onError?.({
      code: parsed.data.code,
      message: parsed.data.message,
      ...(parsed.data.maxBytes !== undefined && { maxBytes: parsed.data.maxBytes }),
      ...(parsed.data.actualBytes !== undefined && { actualBytes: parsed.data.actualBytes }),
      ...(parsed.data.generation !== undefined && { generation: parsed.data.generation }),
    });
    if (parsed.data.code === "stale_generation") {
      handlers.onStaleGeneration?.(parsed.data.generation);
    }
    return undefined;
  }
  if (parsed.data.type === "generation") {
    handlers.onGeneration?.(parsed.data.generation);
    return undefined;
  }
  if (parsed.data.type === "access_changed") {
    handlers.onReadOnlyChange?.(parsed.data.readOnly, parsed.data.reason);
    return { readOnly: parsed.data.readOnly, reason: parsed.data.reason };
  }
  handlers.onReadOnlyChange?.(parsed.data.readOnly, "role_changed");
  return { readOnly: parsed.data.readOnly, reason: "role_changed" };
}
