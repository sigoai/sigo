import { encodeOpenHeader } from "@sigo/daemon-protocol";
import { LOCAL_CHANNEL_FRAME_BYTES } from "@sigo/relay/contract";
import { openLocalSession, type Carrier, type Stream } from "@sigo/secure-channel";

import { serveRecordPort, type RecordPortEnd } from "./record-port.ts";
import type { DesktopUnixDaemonConnection } from "./unix-daemon-connection.ts";

/** Raw binary revision-7 terminal records method name matching `crates/sigo-protocol/src/lib.rs`. */
export const METHOD_TERMINAL_RECORDS = "/sigo.terminal.v1.TerminalService/Records";

/** Subset of Electron `MessagePortMain` required by the main-process Unix mux bridge. */
export type MuxBridgePort = RecordPortEnd;

function createBridgePortCarrier(port: MuxBridgePort): Carrier {
  const messageListeners = new Set<(bytes: Uint8Array<ArrayBuffer>) => void>();
  const closeListeners = new Set<(reason?: unknown) => void>();
  let closed: Error | undefined;

  function close(reason?: unknown) {
    if (closed) return;
    closed = reason instanceof Error ? reason : new Error("Renderer mux bridge port closed.");
    for (const listener of closeListeners) listener(closed);
    messageListeners.clear();
    closeListeners.clear();
    port.postMessage(null);
    port.close();
  }

  port.on("message", ({ data }: { data: unknown }) => {
    if (closed) return;
    if (data === null) return close();
    if (
      !ArrayBuffer.isView(data) ||
      Object.prototype.toString.call(data) !== "[object Uint8Array]" ||
      data.byteLength === 0 ||
      data.byteLength > LOCAL_CHANNEL_FRAME_BYTES
    ) {
      return close(new Error("Invalid renderer mux bridge frame."));
    }
    const copy = new Uint8Array(new ArrayBuffer(data.byteLength));
    copy.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    for (const listener of messageListeners) listener(copy);
  });
  port.on("close", () => close());

  return {
    maxFrameSize: LOCAL_CHANNEL_FRAME_BYTES,
    async open() {
      if (closed) throw closed;
      port.start();
    },
    async writable() {
      if (closed) throw closed;
    },
    async send(bytes) {
      if (closed) throw closed;
      if (bytes.byteLength === 0 || bytes.byteLength > LOCAL_CHANNEL_FRAME_BYTES) {
        throw new Error("Invalid renderer mux bridge frame length.");
      }
      port.postMessage(bytes);
    },
    close,
    onClose(listener) {
      if (closed) listener(closed);
      else closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
    onMessage(listener) {
      messageListeners.add(listener);
      return () => messageListeners.delete(listener);
    },
  };
}

async function pumpDirection(source: Stream, target: Stream): Promise<void> {
  try {
    for await (const message of source.messages) {
      await target.send(message);
    }
    target.close();
  } catch {
    source.reset();
    target.reset();
  }
}

async function relayStream(
  rendererStream: Stream,
  connection: DesktopUnixDaemonConnection,
  lifetime: AbortSignal,
): Promise<void> {
  let daemonStream: Stream;
  try {
    const active = AbortSignal.any([lifetime, rendererStream.signal]);
    daemonStream = await connection.openStream(rendererStream.options, active);
  } catch {
    rendererStream.reset();
    return;
  }

  const onRendererAbort = () => daemonStream.reset();
  const onDaemonAbort = () => rendererStream.reset();
  rendererStream.signal.addEventListener("abort", onRendererAbort, { once: true });
  daemonStream.signal.addEventListener("abort", onDaemonAbort, { once: true });
  try {
    await Promise.all([
      pumpDirection(rendererStream, daemonStream),
      pumpDirection(daemonStream, rendererStream),
    ]);
  } finally {
    rendererStream.signal.removeEventListener("abort", onRendererAbort);
    daemonStream.signal.removeEventListener("abort", onDaemonAbort);
  }
}

/**
 * Bridges a renderer `MessagePortMain` onto the main process's single shared Unix socket mux
 * (`DesktopUnixDaemonConnection`), replacing in-process `openLocalChannel` / `acceptChannel`.
 *
 * Every stream opened by the renderer on the port is multiplexed onto the single shared Unix
 * socket session without opening additional Unix sockets or exposing the socket to the sandboxed
 * renderer.
 */
export async function bridgeRendererMuxPort(
  port: MuxBridgePort,
  connection: DesktopUnixDaemonConnection,
  lifetime: AbortSignal,
): Promise<void> {
  if (lifetime.aborted) {
    port.close();
    return;
  }
  const carrier = createBridgePortCarrier(port);
  const rendererSession = await openLocalSession(carrier, "responder");
  const sessionLifetime = new AbortController();
  const combined = AbortSignal.any([lifetime, sessionLifetime.signal]);

  const onLifetimeAbort = () => rendererSession.close(new Error("Workbench window closed."));
  lifetime.addEventListener("abort", onLifetimeAbort, { once: true });
  void rendererSession.closed.then(() => {
    lifetime.removeEventListener("abort", onLifetimeAbort);
    sessionLifetime.abort();
  });

  rendererSession.onStream((rendererStream) => {
    void relayStream(rendererStream, connection, combined);
  });
}

/**
 * Bridges a renderer terminal-records `MessagePortMain` directly onto a dedicated raw rev-7
 * terminal records stream on the shared Unix socket mux, replacing in-process `openLocalRecords`.
 */
export async function bridgeRendererRecordsPort(
  port: MuxBridgePort,
  connection: DesktopUnixDaemonConnection,
  lifetime: AbortSignal,
): Promise<boolean> {
  if (lifetime.aborted) {
    port.close();
    return false;
  }
  let daemonStream: Stream;
  try {
    daemonStream = await connection.openStream(
      {
        priority: "interactive-terminal",
        compressible: false,
        metadata: encodeOpenHeader({
          method: METHOD_TERMINAL_RECORDS,
          deadlineMs: 0,
          traceId: "",
        }),
      },
      lifetime,
    );
  } catch {
    port.close();
    return false;
  }

  let sendChain: Promise<void> = Promise.resolve();
  const opened = serveRecordPort(port, (transport) => {
    const onLifetimeAbort = () => {
      daemonStream.reset();
      transport.close("shutdown");
    };
    lifetime.addEventListener("abort", onLifetimeAbort, { once: true });

    void (async () => {
      try {
        for await (const frame of daemonStream.messages) {
          transport.send(frame);
        }
        transport.close("session_ended");
      } catch {
        transport.close("session_ended");
      } finally {
        lifetime.removeEventListener("abort", onLifetimeAbort);
      }
    })();

    return {
      receive(bytes) {
        const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
        copy.set(bytes);
        sendChain = sendChain
          .then(() => daemonStream.send(copy))
          .catch(() => {
            daemonStream.reset();
            transport.close("session_ended");
          });
      },
      close() {
        lifetime.removeEventListener("abort", onLifetimeAbort);
        daemonStream.reset();
      },
    };
  });

  if (!opened) {
    daemonStream.reset();
    return false;
  }
  return true;
}
