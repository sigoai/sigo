import { SyncRowError } from "./sync-row-error.ts";
import type { SyncSessionRuntime } from "./sync-session-runtime.ts";
import { isBrowserOffline, untilLost } from "./sync-transport.ts";
import { SyncUpgradeRequiredError } from "./sync-upgrade.ts";

function canConnect(runtime: SyncSessionRuntime): boolean {
  return !runtime.closed && !runtime.revoked && runtime.leader;
}

export function scheduleReconnect(runtime: SyncSessionRuntime): void {
  if (!runtime.autoReconnect || runtime.halt !== null || !canConnect(runtime)) return;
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
  if (runtime.halt !== null || runtime.connecting || !canConnect(runtime)) return;
  if (isBrowserOffline()) {
    runtime.setStatus("disconnected");
    return;
  }
  runtime.connecting = true;
  let connectedSocket: NonNullable<SyncSessionRuntime["activeSocket"]> | null = null;
  let stream: AsyncIterable<unknown> | null = null;
  let lost: AbortSignal | null = null;
  try {
    runtime.setStatus("connecting");
    const { socket, client } = await runtime.options.transport.connect();
    if (runtime.closed || runtime.revoked || !runtime.leader) {
      socket.close(1000, "closed");
      return;
    }

    lost = runtime.networkLoss.signal;
    connectedSocket = socket;
    runtime.activeSocket = socket;
    runtime.activeRpcClient = client;

    // A refusal is the first and only frame, sent outside the RPC stream. The close code that follows
    // it says less, and can arrive after the next connection took over.
    let wasRefused = false;
    socket.addEventListener(
      "message",
      (rawEvent: Event) => {
        const refused = runtime.options.transport.readUpgradeRequired?.(rawEvent);
        if (!refused) return;
        wasRefused = true;
        runtime.requireUpgrade(refused);
      },
      { once: true },
    );
    socket.addEventListener("close", (rawEvent: Event) => {
      if (runtime.activeSocket === socket) {
        runtime.activeSocket = null;
        runtime.activeRpcClient = null;
      }
      if (runtime.closed || runtime.revoked || wasRefused) return;
      const reason = runtime.options.transport.readRevokedCloseReason?.(rawEvent);
      if (reason !== undefined) {
        void runtime.handleRevoked(reason);
        return;
      }
      const refused = runtime.options.transport.readUpgradeRequired?.(rawEvent);
      if (refused) {
        runtime.requireUpgrade(refused);
        return;
      }
      // A socket lost with the network can report its close after a newer connection took over.
      if (lost?.aborted && (runtime.activeSocket !== null || runtime.connecting)) return;
      runtime.setStatus("disconnected");
      runtime.scheduleReconnect();
    });

    stream = await untilLost(
      client.sync({ sinceSeq: runtime.needsCollectionSnapshot ? 0 : runtime.seq }),
      lost,
    );
  } catch {
    if (!lost?.aborted && canConnect(runtime) && runtime.halt === null) {
      const wasRevoked = await runtime.probeAccessRevocation();
      if (!wasRevoked && !runtime.closed && !runtime.revoked) {
        runtime.setStatus("disconnected");
        runtime.scheduleReconnect();
      }
    }
    return;
  } finally {
    if (!lost?.aborted) runtime.connecting = false;
  }

  if (!connectedSocket || !stream) return;
  try {
    for await (const rawEvent of stream) {
      if (runtime.closed || runtime.revoked || runtime.activeSocket !== connectedSocket) break;
      const event = runtime.options.transport.decodeEvent(rawEvent);
      if (event) runtime.applyEvent(event);
      // A snapshot goes to the device as fast as the device takes it, not into memory.
      if (event?.type === "snapshot_chunk") await runtime.storageQueue;
    }
  } catch (error) {
    // Socket close listener handles disconnect, revocation, and reconnect.
    if (error instanceof SyncRowError) runtime.failProtocol(error);
    if (error instanceof SyncUpgradeRequiredError) runtime.requireUpgrade(error);
  }
}
