import { SyncRowError } from "./sync-row-error.ts";
import type { SyncSessionRuntime } from "./sync-session-runtime.ts";
import { closeSocket, disconnect, isBrowserOffline, untilLost } from "./sync-transport.ts";
import { SyncUpgradeRequiredError } from "./sync-upgrade.ts";

const FIRST_SYNC_TIMEOUT_MS = 30_000;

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
  if (runtime.halt !== null || runtime.connection || !canConnect(runtime)) return;
  if (runtime.options.transport.recovery?.resetting) return;
  if (isBrowserOffline()) {
    runtime.setStatus("disconnected");
    return;
  }
  const controller = new AbortController();
  const { signal } = controller;
  runtime.connection = { controller, socket: null, client: null };
  // A suspended connection can lose both its first reply and the close event.
  // Bound the handshake and access probe, but allow large snapshots to stream.
  let deadline: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
    if (signal.aborted) return;
    disconnect(runtime, "sync_timeout");
    runtime.setStatus("disconnected");
    runtime.scheduleReconnect();
  }, FIRST_SYNC_TIMEOUT_MS);
  const clearDeadline = () => {
    clearTimeout(deadline);
    deadline = undefined;
    signal.removeEventListener("abort", clearDeadline);
  };
  signal.addEventListener("abort", clearDeadline, { once: true });

  let stream: AsyncIterable<unknown>;
  try {
    runtime.setStatus("connecting");
    signal.throwIfAborted();
    const { socket, client } = await runtime.options.transport.connect(signal);
    if (signal.aborted) {
      closeSocket(socket, "closed");
      return;
    }
    runtime.connection = { controller, socket, client };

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
      const current = !signal.aborted;
      if (current) {
        runtime.connection = null;
        controller.abort();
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
      if (!current) return;
      runtime.setStatus("disconnected");
      runtime.scheduleReconnect();
    });

    stream = await untilLost(
      client.sync({ sinceSeq: runtime.needsCollectionSnapshot ? 0 : runtime.seq }),
      signal,
    );
  } catch {
    if (signal.aborted) return;
    const wasRevoked = await runtime.probeAccessRevocation();
    if (!signal.aborted && !wasRevoked) {
      disconnect(runtime, "sync_failed");
      runtime.setStatus("disconnected");
      runtime.scheduleReconnect();
    }
    return;
  }

  try {
    for await (const rawEvent of stream) {
      if (signal.aborted) break;
      if (deadline !== undefined) clearDeadline();
      const event = runtime.options.transport.decodeEvent(rawEvent);
      if (event) runtime.applyEvent(event);
      // A snapshot goes to the device as fast as the device takes it, not into memory.
      if (event?.type === "snapshot_chunk") await runtime.storageQueue;
    }
  } catch (error) {
    if (signal.aborted) return;
    if (error instanceof SyncRowError) runtime.failProtocol(error);
    if (error instanceof SyncUpgradeRequiredError) runtime.requireUpgrade(error);
  }

  // A stream can finish or fail without a socket close. The socket can still
  // accept mutations, but this replica will no longer receive anyone's changes.
  if (signal.aborted || runtime.halt !== null) return;
  disconnect(runtime, "sync_ended");
  runtime.setStatus("disconnected");
  runtime.scheduleReconnect();
}
