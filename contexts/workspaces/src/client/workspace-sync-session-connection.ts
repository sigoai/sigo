import { createORPCClient } from "@orpc/client";
import { RPCLink as WebSocketRPCLink } from "@orpc/client/websocket";

import {
  WORKSPACE_SYNC_PROTOCOL,
  workspaceSyncEventSchema,
  workspaceSyncPath,
  type WorkspaceSyncEvent,
} from "../sync-contract.ts";
import type { SyncRpcClient } from "./workspace-sync-client-types.ts";
import type { SyncSessionRuntime } from "./workspace-sync-session-runtime.ts";
import {
  defaultConnectWebSocket,
  encodeWebSocketSubprotocolToken,
  isBrowserOffline,
  isRevokedCloseEvent,
  parseCloseReason,
  toWebSocketUrl,
} from "./workspace-sync-transport.ts";

// Socket lifecycle: reconnect backoff and the leader's one WebSocket stream of `WorkspaceSyncEvent`s.

export function scheduleReconnect(runtime: SyncSessionRuntime): void {
  if (!runtime.autoReconnect || runtime.closed || runtime.revoked || !runtime.leader) return;
  if (runtime.reconnectTimer !== null) return;
  const delay = Math.min(
    runtime.reconnectMaxDelayMs,
    runtime.reconnectBaseDelayMs * 2 ** Math.min(runtime.reconnectAttempt, 6),
  );
  runtime.reconnectAttempt += 1;
  runtime.reconnectTimer = setTimeout(() => {
    runtime.reconnectTimer = null;
    void runtime.connectLeaderSocket();
  }, delay);
}

export async function connectLeaderSocket(runtime: SyncSessionRuntime): Promise<void> {
  if (runtime.closed || runtime.revoked || !runtime.leader || runtime.connecting) return;
  if (isBrowserOffline()) {
    runtime.setStatus("disconnected");
    return;
  }
  runtime.connecting = true;
  let connectedSocket: NonNullable<SyncSessionRuntime["activeSocket"]> | null = null;
  let stream: AsyncIteratorObject<WorkspaceSyncEvent> | null = null;
  try {
    runtime.setStatus("connecting");
    const token = await runtime.getToken();
    if (runtime.closed || runtime.revoked || !runtime.leader) return;

    const wsUrl = toWebSocketUrl(runtime.serviceOrigin, workspaceSyncPath(runtime.workspaceId));
    const connectWebSocket = runtime.options.connectWebSocket ?? defaultConnectWebSocket;
    const socket = await connectWebSocket(
      wsUrl,
      [WORKSPACE_SYNC_PROTOCOL, encodeWebSocketSubprotocolToken(token)],
      {
        Authorization: `Bearer ${token}`,
      },
    );
    if (runtime.closed || runtime.revoked || !runtime.leader) {
      socket.close(1000, "closed");
      return;
    }

    connectedSocket = socket;
    runtime.activeSocket = socket;
    const link = new WebSocketRPCLink({
      websocket: socket,
    });
    const rpcClient: SyncRpcClient = createORPCClient(link);
    runtime.activeRpcClient = rpcClient;

    socket.addEventListener("close", (rawEvent: Event) => {
      if (runtime.activeSocket === socket) {
        runtime.activeSocket = null;
        runtime.activeRpcClient = null;
      }
      if (runtime.closed || runtime.revoked) return;
      if (isRevokedCloseEvent(rawEvent)) {
        void runtime.handleRevoked(parseCloseReason(rawEvent) || "access_revoked");
        return;
      }
      runtime.setStatus("disconnected");
      runtime.scheduleReconnect();
    });

    stream = await rpcClient.sync({ sinceSeq: runtime.needsCollectionSnapshot ? 0 : runtime.seq });
  } catch {
    if (!runtime.closed && !runtime.revoked && runtime.leader) {
      const wasRevoked = await runtime.probeAccessRevocation();
      if (!wasRevoked && !runtime.closed && !runtime.revoked) {
        runtime.setStatus("disconnected");
        runtime.scheduleReconnect();
      }
    }
    return;
  } finally {
    runtime.connecting = false;
  }

  if (!connectedSocket || !stream) return;
  try {
    for await (const rawEvent of stream) {
      if (runtime.closed || runtime.revoked || runtime.activeSocket !== connectedSocket) break;
      const parsed = workspaceSyncEventSchema.safeParse(rawEvent);
      if (parsed.success) runtime.applyEvent(parsed.data);
    }
  } catch {
    // Socket close listener handles disconnect, revocation, and reconnect.
  }
}
