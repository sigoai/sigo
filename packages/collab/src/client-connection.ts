// WebSocket lifecycle, reconnect backoff, and stale-generation reconnect coordinator for openCollabDocument.
import type * as awarenessProtocol from "y-protocols/awareness";
import type * as Y from "yjs";

import type { CollabDocumentSync } from "./client-document-sync.ts";
import {
  clearWorkspaceCollabStorage,
  deleteCollabDocumentStorage,
  type CollabPersistencePort,
} from "./client-persistence.ts";
import {
  encodeWebSocketSubprotocolToken,
  toWebSocketOrigin,
  type CollabConnectWebSocket,
  type CollabConnectionStatus,
  type CollabSyncError,
  type CollabWebSocket,
} from "./client-support.ts";
import { createSocketMessageDispatcher } from "./client-sync-handler.ts";
import {
  COLLAB_CONTRACT_VERSION,
  COLLAB_ROOM_PROTOCOL,
  COLLAB_STALE_GENERATION_CLOSE_CODE,
  collabRoomPath,
} from "./schema.ts";

export interface CollabConnectionManagerOptions {
  readonly recoveryGeneration: number;
  readonly accountId?: string;
  readonly workspaceId: string;
  readonly roomId: string;
  readonly serviceOrigin: string;
  readonly clientSessionId: string;
  readonly getToken: () => string | null | Promise<string | null>;
  readonly connectWebSocket: CollabConnectWebSocket;
  readonly persistence: CollabPersistencePort | null;
  readonly reconnectConfig: {
    readonly initialDelayMs: number;
    readonly maxDelayMs: number;
  } | null;
  readonly sync: CollabDocumentSync;
  readonly isDestroyed: () => boolean;
  readonly isDesiredOnline: () => boolean;
  readonly setDesiredOnline: (online: boolean) => void;
  readonly getStatus: () => CollabConnectionStatus;
  readonly setStatus: (next: CollabConnectionStatus) => void;
  readonly markSynced: () => void;
  readonly failSynced: (message: string) => void;
  readonly getConnectGeneration: () => number | null;
  readonly isRecovering: () => boolean;
  readonly beginStaleGenerationRecovery: (generation: number | undefined) => void;
  readonly finishGenerationRecovery: (
    ws: CollabWebSocket,
    recoveryDoc: Y.Doc,
    recoverySyncedBase: Y.Doc,
  ) => void;
  readonly handleServerWireMessage: (rawJson: string) => void;
  readonly getActiveDoc: () => Y.Doc;
  readonly getSyncedBaseDoc: () => Y.Doc;
  readonly getActiveAwareness: () => awarenessProtocol.Awareness;
  readonly onSyncError?: ((error: CollabSyncError) => void) | undefined;
  readonly onRevoked?: ((reason: string) => void) | undefined;
}

export interface CollabConnectionManager {
  getActiveSocket(): CollabWebSocket | null;
  openSocket(): Promise<void>;
  retrySocket(): Promise<void>;
  disconnectSocket(): void;
  resetStaleRetries(): void;
}

/** Manages the active WebSocket, exponential backoff, and immediate stale-generation reconnects. */
export function createCollabConnectionManager(
  options: CollabConnectionManagerOptions,
): CollabConnectionManager {
  let activeSocket: CollabWebSocket | null = null;
  let opening: AbortController | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectAttempt = 0;
  let staleGenerationRetries = 0;

  const clearReconnectTimer = () => {
    if (reconnectTimer !== undefined) {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
    }
  };

  const scheduleReconnect = (immediate = false) => {
    if (
      options.isDestroyed() ||
      !options.isDesiredOnline() ||
      !options.reconnectConfig ||
      options.getStatus() === "revoked"
    ) {
      return;
    }
    clearReconnectTimer();
    const delay = immediate
      ? 0
      : Math.min(
          options.reconnectConfig.maxDelayMs,
          options.reconnectConfig.initialDelayMs * 2 ** reconnectAttempt,
        );
    if (!immediate) {
      reconnectAttempt += 1;
    }
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      void openSocket();
    }, delay);
  };

  const openSocket = async (): Promise<void> => {
    if (
      options.isDestroyed() ||
      !options.isDesiredOnline() ||
      opening ||
      activeSocket !== null ||
      options.getStatus() === "revoked"
    ) {
      return;
    }
    const attempt = new AbortController();
    opening = attempt;
    options.setStatus("connecting");
    const dispatcher = createSocketMessageDispatcher(
      {
        handleServerWireMessage: options.handleServerWireMessage,
        getActiveDoc: options.getActiveDoc,
        getSyncedBaseDoc: options.getSyncedBaseDoc,
        getActiveAwareness: options.getActiveAwareness,
        isRecovering: options.isRecovering,
        sendPayload: (payload) => options.sync.sendPayload(payload),
        schedulePersist: () => options.sync.schedulePersist(),
        markSynced: options.markSynced,
        finishGenerationRecovery: (doneDoc, doneBase) => {
          if (activeSocket) {
            options.finishGenerationRecovery(activeSocket, doneDoc, doneBase);
          } else {
            doneDoc.destroy();
            doneBase.destroy();
          }
        },
      },
      options.isRecovering(),
    );

    const { signal } = attempt;
    signal.addEventListener("abort", () => dispatcher.cleanup(), { once: true });
    try {
      if (signal.aborted) return;
      const token = await options.getToken();
      if (signal.aborted || options.isDestroyed() || !options.isDesiredOnline()) {
        dispatcher.cleanup();
        return;
      }
      if (!token) {
        dispatcher.cleanup();
        options.onSyncError?.({
          code: "unauthorized",
          message: "Authentication token unavailable.",
        });
        options.setStatus("disconnected");
        scheduleReconnect();
        return;
      }

      const connectGeneration = options.getConnectGeneration();
      const params = new URLSearchParams({
        client: options.clientSessionId,
        ...(options.accountId && { accountId: options.accountId }),
        collabContract: String(COLLAB_CONTRACT_VERSION),
        recoveryGeneration: String(options.recoveryGeneration),
      });
      if (connectGeneration !== null) {
        params.set("generation", String(connectGeneration));
      }
      const wsUrl = `${toWebSocketOrigin(options.serviceOrigin)}${collabRoomPath(options.workspaceId, options.roomId)}?${params.toString()}`;
      const ws = await options.connectWebSocket(
        wsUrl,
        [COLLAB_ROOM_PROTOCOL, encodeWebSocketSubprotocolToken(token)],
        {
          Authorization: `Bearer ${token}`,
        },
        signal,
      );

      if (signal.aborted || options.isDestroyed() || !options.isDesiredOnline()) {
        dispatcher.cleanup();
        ws.close(1000, "client_closed");
        return;
      }

      opening = null;
      activeSocket = ws;
      reconnectAttempt = 0;
      ws.addEventListener("message", (event) => {
        if (activeSocket === ws && !options.isDestroyed()) dispatcher.handleMessage(event.data);
      });

      ws.addEventListener("close", (event) => {
        dispatcher.cleanup();
        if (activeSocket !== ws) return;
        activeSocket = null;
        if (options.isDestroyed()) return;

        const code = event.code ?? 1000;
        const reason = event.reason ?? "";

        if (code === 4403) {
          options.setDesiredOnline(false);
          options.setStatus("revoked");
          options.failSynced(reason || "member_removed");
          if (options.persistence) {
            void clearWorkspaceCollabStorage(options.workspaceId, options.persistence);
          }
          options.onRevoked?.(reason || "member_removed");
          return;
        }
        if (code === 4404) {
          options.setDesiredOnline(false);
          options.setStatus(reason === "room_purged" ? "revoked" : "disconnected");
          options.failSynced(reason || "room_closed");
          if (reason === "room_purged" && options.persistence) {
            void deleteCollabDocumentStorage(
              options.workspaceId,
              options.roomId,
              options.persistence,
            );
          } else {
            options.onSyncError?.({
              code: "server_error",
              message: reason || "Room closed.",
            });
          }
          return;
        }
        if (code === COLLAB_STALE_GENERATION_CLOSE_CODE || options.isRecovering()) {
          options.beginStaleGenerationRecovery(undefined);
          if (options.isDesiredOnline()) {
            options.setStatus("disconnected");
            const immediate = staleGenerationRetries < 5;
            staleGenerationRetries += 1;
            scheduleReconnect(immediate);
          } else {
            options.setStatus("offline");
          }
          return;
        }

        if (options.isDesiredOnline()) {
          options.onSyncError?.({
            code: "connection_failed",
            message: reason || "Connection to sync server was interrupted.",
          });
          options.setStatus("disconnected");
          scheduleReconnect();
        } else {
          options.setStatus("offline");
        }
      });

      options.setStatus("connected");
      if (activeSocket !== ws) return;
      options.sync.sendSyncStep1(dispatcher.getInitialSyncDoc());
      if (!options.isRecovering() && options.getActiveAwareness().getLocalState() !== null) {
        options.sync.sendAwarenessState([options.getActiveDoc().clientID]);
      }
    } catch (error: unknown) {
      dispatcher.cleanup();
      if (signal.aborted || options.isDestroyed()) return;
      if (options.isDesiredOnline()) {
        options.onSyncError?.({
          code: "connection_failed",
          message:
            error instanceof Error && error.message.trim().length > 0
              ? error.message
              : "Could not connect to sync server.",
        });
        options.setStatus("disconnected");
        scheduleReconnect();
      } else {
        options.setStatus("offline");
      }
    } finally {
      if (opening === attempt) opening = null;
    }
  };

  const disconnectSocket = () => {
    clearReconnectTimer();
    opening?.abort();
    opening = null;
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

  const retrySocket = async (): Promise<void> => {
    if (options.isDestroyed() || options.getStatus() === "revoked") return;
    clearReconnectTimer();
    reconnectAttempt = 0;
    if (options.getStatus() !== "synced") {
      disconnectSocket();
    }
    await openSocket();
  };

  return {
    getActiveSocket: () => activeSocket,
    openSocket,
    retrySocket,
    disconnectSocket,
    resetStaleRetries: () => {
      staleGenerationRetries = 0;
    },
  };
}
