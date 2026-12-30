import type { SyncWebSocket } from "./sync-client-types.ts";
import type { SyncSessionRuntime } from "./sync-session-runtime.ts";

export const DEFAULT_RECONNECT_BASE_MS = 500;
export const DEFAULT_RECONNECT_MAX_MS = 15_000;

export function isBrowserOffline(): boolean {
  const nav = (globalThis as { readonly navigator?: { readonly onLine?: unknown } }).navigator;
  return nav?.onLine === false;
}

/** Settles like `work`, or rejects once the network is lost: a dead socket may never answer or close. */
export function untilLost<T>(work: PromiseLike<T>, lost: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abandon = () => reject(new Error("The network dropped before the Service answered."));
    if (lost.aborted) abandon();
    else lost.addEventListener("abort", abandon, { once: true });
    void Promise.resolve(work)
      .then(resolve, reject)
      .finally(() => lost.removeEventListener("abort", abandon));
  });
}

export function closeSocket(socket: SyncWebSocket | null, reason: string): void {
  try {
    socket?.close(1000, reason);
  } catch {
    // The transport may already have closed the socket.
  }
}

export function disconnect(runtime: SyncSessionRuntime, reason: string): void {
  const connection = runtime.connection;
  if (!connection) return;
  runtime.connection = null;
  connection.controller.abort();
  closeSocket(connection.socket, reason);
}
