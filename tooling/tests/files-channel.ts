import { MessageChannel } from "node:worker_threads";

import { openStreamThroughRelay } from "#test-fixtures/relay-client";
import type { TerminalReference } from "#test-fixtures/terminals-contract";

import { serveRecordPort, type RecordPortEnd } from "../../apps/desktop/src/record-port.ts";
import type { HostDaemon } from "../../apps/host-daemon/src/daemon.ts";
import {
  createFilesChannelClient,
  type FilesChannelClient,
  type FilesClientTransport,
  type FilesClientTransportEvents,
} from "../../contexts/files/src/client.ts";
import {
  FILES_CHANNEL_PATH,
  FILES_CHANNEL_PROTOCOL,
  MAX_FILES_FRAME_BYTES,
  type FilesChannelEndReason,
} from "../../contexts/files/src/contract.ts";
import { proveDevice, type EnvironmentTarget, type TestDevice } from "./environment-client.ts";

// Node-side Files channel test helpers across all three transports (ADR-0038, SIGO-420):
// loopback WebSocket, Desktop MessagePort (`openLocalFiles` + `serveRecordPort`), and Relay streaming tunnel.

export interface TestFilesChannel {
  readonly client: FilesChannelClient;
  readonly ended: Promise<FilesChannelEndReason | "closed">;
  close(): void;
}

/**
 * Buffers early downstream frames (such as server `hello`) that arrive as soon as a transport opens,
 * before `FilesChannelClient` lazily invokes `connect(events)` on the first request.
 */
function createBufferedBridge(
  send: (bytes: Uint8Array<ArrayBuffer>) => void,
  closeRaw: () => void,
) {
  const buffered: Uint8Array[] = [];
  let events: FilesClientTransportEvents | undefined;
  let closed = false;
  let endReason: FilesChannelEndReason | undefined;
  let resolveEnded!: (reason: FilesChannelEndReason | "closed") => void;
  const ended = new Promise<FilesChannelEndReason | "closed">((resolve) => {
    resolveEnded = resolve;
  });

  function push(bytes: Uint8Array): void {
    if (closed) return;
    if (events) events.message(bytes);
    else buffered.push(bytes);
  }

  function markClosed(): void {
    if (closed) return;
    closed = true;
    events?.close();
    resolveEnded(endReason ?? "closed");
  }

  const client = createFilesChannelClient({
    onEnd(reason) {
      endReason = reason;
    },
    connect(nextEvents): FilesClientTransport {
      events = nextEvents;
      queueMicrotask(() => {
        if (closed) {
          nextEvents.close();
          return;
        }
        nextEvents.open();
        while (buffered.length > 0) {
          if (closed) break;
          const next = buffered.shift();
          if (next) nextEvents.message(next);
        }
      });
      return {
        send(bytes) {
          if (!closed) send(bytes);
        },
        close() {
          closeRaw();
          markClosed();
        },
      };
    },
  });

  return {
    push,
    markClosed,
    channel: {
      client,
      ended,
      close() {
        client.dispose();
        closeRaw();
        markClosed();
      },
    } satisfies TestFilesChannel,
  };
}

/** Open a Files channel over Host daemon's loopback WebSocket listener. */
export async function openLoopbackFilesChannel(
  origin: string,
  cookie: string | undefined,
  options?: { readonly originHeader?: string; readonly protocol?: string },
): Promise<{ status: number; channel?: TestFilesChannel }> {
  const url = new URL(FILES_CHANNEL_PATH, origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const headers: Record<string, string> = {
    Origin: options?.originHeader ?? origin,
    ...(cookie ? { Cookie: cookie } : {}),
  };

  const socket = new WebSocket(url, {
    protocols: [options?.protocol ?? FILES_CHANNEL_PROTOCOL],
    headers,
  } as unknown as string[]);
  socket.binaryType = "arraybuffer";

  const bridge = createBufferedBridge(
    (bytes) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(bytes);
    },
    () => socket.close(),
  );
  socket.addEventListener("message", (event) => {
    if (event.data instanceof ArrayBuffer) {
      bridge.push(new Uint8Array(event.data));
    }
  });
  socket.addEventListener("close", () => bridge.markClosed());

  const opened = await new Promise<boolean>((resolve) => {
    socket.addEventListener("open", () => resolve(true), { once: true });
    socket.addEventListener("error", () => resolve(false), { once: true });
    socket.addEventListener("close", () => resolve(false), { once: true });
  });
  if (!opened) {
    bridge.channel.close();
    return { status: 403 };
  }

  return { status: 200, channel: bridge.channel };
}

/** Open a Files channel over Desktop's hosted-Host daemon MessagePort bridge (`openLocalFiles` + `serveRecordPort`). */
export function openPortFilesChannel(
  hostDaemon: HostDaemon,
  cookie: string,
): { status: number; channel?: TestFilesChannel } {
  const { port1, port2 } = new MessageChannel();
  const bridge = createBufferedBridge(
    (bytes) => port2.postMessage(bytes),
    () => {
      port2.close();
      port1.close();
    },
  );

  // Attach client port listeners BEFORE serveRecordPort triggers Host daemon's initial `hello` frame.
  port2.on("message", (data: unknown) => {
    if (!(data instanceof Uint8Array)) return;
    bridge.push(data);
    port2.postMessage({ ack: data.byteLength });
  });
  port2.on("close", () => bridge.markClosed());

  const serverPort: RecordPortEnd = {
    postMessage: (message) => port1.postMessage(message),
    on: (event, listener) => {
      if (event === "message") {
        port1.on("message", (data: unknown) => listener({ data }));
      } else {
        port1.on("close", listener as () => void);
      }
    },
    start: () => port1.start(),
    close: () => port1.close(),
  };

  const accepted = serveRecordPort(serverPort, (transport) =>
    hostDaemon.openLocalFiles(cookie, transport),
  );
  if (!accepted) {
    bridge.channel.close();
    return { status: 403 };
  }

  return { status: 200, channel: bridge.channel };
}

/** Open a Files channel over the Relay end-to-end encrypted streaming tunnel as a Trusted device. */
export async function openRelayFilesChannel(
  target: EnvironmentTarget,
  device: TestDevice | null,
  session: string | null,
  proof?: unknown,
): Promise<{ status: number; channel?: TestFilesChannel }> {
  if (proof === undefined) {
    if (!device) throw new Error("Provide either a device or an explicit proof.");
    proof = await proveDevice(target, device, "observe", session);
  }
  const controller = new AbortController();
  const tunnel = await openStreamThroughRelay(
    {
      relay: target.relay,
      environmentId: target.environmentId,
      pin: target.pin,
      credential: target.accountToken,
      openSocket: (url, protocols) =>
        new WebSocket(url, {
          protocols,
          headers: { Origin: target.webOrigin },
        } as unknown as string[]),
    },
    {
      path: FILES_CHANNEL_PATH,
      body: JSON.stringify(proof),
      session,
      maxMessageBytes: MAX_FILES_FRAME_BYTES,
      downstreamFraming: "message",
    },
    controller.signal,
  );

  if (tunnel.head.status !== 200) {
    tunnel.close();
    return { status: tunnel.head.status };
  }

  let sendChain = Promise.resolve();
  const bridge = createBufferedBridge(
    (bytes) => {
      sendChain = sendChain.then(() => tunnel.send(bytes)).catch(() => bridge.markClosed());
    },
    () => {
      controller.abort();
      tunnel.close();
    },
  );

  void (async () => {
    try {
      for await (const chunk of tunnel.body) {
        bridge.push(chunk);
      }
    } catch {
      // Tunnel closed or interrupted.
    } finally {
      bridge.markClosed();
    }
  })();

  return { status: 200, channel: bridge.channel };
}

/** Verify standard Files channel assertions against a fixture repo terminal reference. */
export async function verifyFilesChannelBasics(
  channel: TestFilesChannel,
  reference: TerminalReference,
): Promise<{
  readonly rootHandle: string;
  readonly rootName: string;
  readonly branch: string | null;
}> {
  const root = await channel.client.openRoot(reference);
  return { rootHandle: root.handle, rootName: root.name, branch: root.branch };
}
