import {
  createFilesChannelClient,
  type FilesChannelClient,
  type FilesClientTransport,
  type FilesClientTransportEvents,
} from "@sigo/files/client";
import {
  FILES_CHANNEL_PATH,
  FILES_CHANNEL_PROTOCOL,
  MAX_FILES_FRAME_BYTES,
} from "@sigo/files/contract";
import { openStreamThroughRelay, type RelayStreamTunnel } from "@sigo/relay/client";
import { RECORD_PORT_ACK_BYTES, type RecordPortUpstream } from "@sigo/terminals/contract";

import { pageOrigin } from "../account/page-location.ts";
import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { requestDesktopFilesLink } from "../desktop/files-channel.ts";
import { environmentKey, type EnvironmentClient } from "../environment/environment-api.ts";
import { relayStreamOffer } from "../environment/relay-records.ts";
import { RemoteAccessRefused } from "../environment/remote-access.ts";
import { clearWebEnvironment, webAccess } from "../security/access-scopes.ts";

// One multiplexed Files channel per (client, Environment) across loopback WebSocket,
// Desktop hosted MessagePort, and Relay end-to-end encrypted streaming tunnel (ADR-0038, SIGO-420).

function isBytes(value: unknown): value is Uint8Array {
  return (
    ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === "[object Uint8Array]"
  );
}

function openWebSocketTransport(
  url: string,
  events: FilesClientTransportEvents,
): FilesClientTransport {
  const socket = new WebSocket(url, FILES_CHANNEL_PROTOCOL);
  socket.binaryType = "arraybuffer";
  let closed = false;
  const finish = () => {
    if (closed) return;
    closed = true;
    events.close();
  };
  socket.addEventListener("open", () => {
    if (!closed) events.open();
  });
  socket.addEventListener("message", (event) => {
    if (!closed && event.data instanceof ArrayBuffer) {
      events.message(new Uint8Array(event.data));
    }
  });
  socket.addEventListener("close", finish);
  socket.addEventListener("error", finish);
  return {
    send(bytes) {
      if (!closed && socket.readyState === WebSocket.OPEN) {
        socket.send(bytes);
      }
    },
    close() {
      if (closed) return;
      closed = true;
      socket.close(1000, "client_closed");
      events.close();
    },
  };
}

function openPortTransport(
  port: MessagePort,
  events: FilesClientTransportEvents,
): FilesClientTransport {
  let closed = false;
  let unacked = 0;
  let flushing: ReturnType<typeof setTimeout> | undefined;
  const post = (message: RecordPortUpstream) => port.postMessage(message);

  function flush(): void {
    clearTimeout(flushing);
    flushing = undefined;
    if (closed || unacked === 0) return;
    post({ ack: unacked });
    unacked = 0;
  }

  function finish(): void {
    if (closed) return;
    closed = true;
    clearTimeout(flushing);
    port.close();
    events.close();
  }

  port.addEventListener("message", (event: MessageEvent<unknown>) => {
    if (closed) return;
    if (!isBytes(event.data)) {
      finish();
      return;
    }
    events.message(event.data);
    unacked += event.data.byteLength;
    if (unacked >= RECORD_PORT_ACK_BYTES) flush();
    else flushing ??= setTimeout(flush, 0);
  });
  port.addEventListener("close", finish);
  port.start();
  queueMicrotask(() => {
    if (!closed) events.open();
  });
  return {
    send(bytes) {
      if (!closed) post(bytes);
    },
    close: finish,
  };
}

async function openLocalFilesTransport(
  events: FilesClientTransportEvents,
  desktop?: DesktopWorkbench,
): Promise<FilesClientTransport> {
  const requested = desktop && requestDesktopFilesLink(desktop);
  if (requested) {
    const link = await requested;
    if (link.kind === "port") return openPortTransport(link.port, events);
    if (link.kind === "websocket") return openWebSocketTransport(link.url, events);
    throw new Error("Desktop Files channel unavailable.");
  }
  const url = new URL(FILES_CHANNEL_PATH, pageOrigin());
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return openWebSocketTransport(url.href, events);
}

async function openRelayFilesTransport(
  client: EnvironmentClient,
  events: FilesClientTransportEvents,
): Promise<FilesClientTransport> {
  const offer = await relayStreamOffer(client);
  const controller = new AbortController();
  let tunnel: RelayStreamTunnel | undefined;
  let closed = false;

  function finish(): void {
    if (closed) return;
    closed = true;
    controller.abort();
    tunnel?.close();
    events.close();
  }

  const signal = client.access
    ? AbortSignal.any([client.access.signal, controller.signal])
    : controller.signal;
  signal.throwIfAborted();
  const opened = await openStreamThroughRelay(
    {
      relay: new URL(offer.relay),
      environmentId: offer.environmentId,
      pin: offer.pin,
      credential: offer.credential,
      openSocket: (url, protocols) => new WebSocket(url, protocols),
    },
    {
      path: FILES_CHANNEL_PATH,
      body: offer.proof,
      session: offer.session,
      maxMessageBytes: MAX_FILES_FRAME_BYTES,
      downstreamFraming: "message",
    },
    signal,
  );
  tunnel = opened;
  if (opened.head.status !== 200) {
    finish();
    throw new Error(`Relay Files channel rejected (${opened.head.status}).`);
  }

  events.open();
  void (async () => {
    try {
      for await (const chunk of opened.body) {
        if (closed) return;
        events.message(chunk);
      }
    } catch {
      // Tunnel closed or interrupted.
    } finally {
      finish();
    }
  })();

  let sendChain = Promise.resolve();
  return {
    send(bytes) {
      if (closed || !tunnel) return;
      sendChain = sendChain
        .then(() => (closed ? undefined : tunnel?.send(bytes)))
        .catch(() => finish());
    },
    close: finish,
  };
}

const clients = new Map<string, FilesChannelClient>();
const visibilityCleanups = new Map<string, () => void>();

function attachDocumentVisibility(key: string, client: FilesChannelClient): void {
  visibilityCleanups.get(key)?.();
  visibilityCleanups.delete(key);
  if (typeof document === "undefined") return;
  const sync = (): void => {
    client.setVisible?.(document.visibilityState === "visible");
  };
  sync();
  document.addEventListener("visibilitychange", sync);
  visibilityCleanups.set(key, () => {
    document.removeEventListener("visibilitychange", sync);
  });
}

/** Shared Files channel client for a target computer (one channel per client x Environment). */
export function getFilesChannelClient(
  envClient: EnvironmentClient,
  desktop?: DesktopWorkbench,
): FilesChannelClient {
  const key = environmentKey(envClient.target);
  const existing = clients.get(key);
  if (existing && (envClient.access?.signal.aborted || existing.getState().status !== "closed")) {
    return existing;
  }
  const created = createFilesChannelClient({
    connect: (events) =>
      envClient.target.via === "local"
        ? openLocalFilesTransport(events, desktop)
        : openRelayFilesTransport(envClient, events),
    onEnd: (reason) => {
      if (reason === "access_revoked" && envClient.access) {
        void clearWebEnvironment(envClient.access, new RemoteAccessRefused("device_revoked"));
      }
      if (reason === "access_revoked" || reason === "protocol_error") {
        visibilityCleanups.get(key)?.();
        visibilityCleanups.delete(key);
      }
    },
  });
  clients.set(key, created);
  if (envClient.access?.signal.aborted) created.dispose();
  else {
    attachDocumentVisibility(key, created);
    if (envClient.access)
      webAccess.track(envClient.access, () => disposeFilesChannelClient(envClient));
  }
  return created;
}

/** Dispose and remove a cached Files channel client (e.g. on sign-out or test teardown). */
export function disposeFilesChannelClient(envClient: EnvironmentClient): void {
  const key = environmentKey(envClient.target);
  visibilityCleanups.get(key)?.();
  visibilityCleanups.delete(key);
  const existing = clients.get(key);
  if (!existing) return;
  clients.delete(key);
  existing.dispose();
}
