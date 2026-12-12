import { openStreamThroughRelay, type RelayStreamTunnel } from "@sigo/relay/client";
import { RECORD_PORT_ACK_BYTES, type RecordPortUpstream } from "@sigo/terminals/contract";

import { pageOrigin } from "../account/page-location.ts";
import type { DesktopStreamLink } from "../desktop/stream-channel-link.ts";
import type { EnvironmentClient } from "./environment-api.ts";
import { localEnvironmentProtocol } from "./protocol-session.ts";
import { relayStreamOffer } from "./relay-records.ts";

// Byte transports shared by Host daemon's multiplexed stream channels (Files ADR-0038, Chat ADR-0012): loopback
// WebSocket, the Desktop-hosted MessagePort, and the Relay end-to-end encrypted streaming tunnel. Each channel's
// client speaks its own protocol on top; these only move whole messages and report open and close once.

export interface StreamTransportEvents {
  open(): void;
  message(bytes: Uint8Array): void;
  close(): void;
}

export interface StreamTransport {
  send(bytes: Uint8Array<ArrayBuffer>): void;
  close(): void;
}

/** Where a channel lives on Host daemon and how it is framed. */
export interface StreamChannelRoute {
  readonly path: string;
  readonly protocol: string;
  readonly maxMessageBytes: number;
  /** Channel name used in error messages (`Files`, `Chat`). */
  readonly label: string;
}

function isBytes(value: unknown): value is Uint8Array {
  return (
    ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === "[object Uint8Array]"
  );
}

function openWebSocketTransport(
  url: string,
  protocol: string,
  events: StreamTransportEvents,
): StreamTransport {
  const socket = new WebSocket(url, protocol);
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

function openPortTransport(port: MessagePort, events: StreamTransportEvents): StreamTransport {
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

/**
 * Channel on this computer's Host daemon: through the Desktop main process when the page runs in Desktop (`link`),
 * otherwise straight to the page origin's loopback WebSocket.
 */
export async function openLocalStreamTransport(
  route: StreamChannelRoute,
  events: StreamTransportEvents,
  link: Promise<DesktopStreamLink> | undefined,
): Promise<StreamTransport> {
  if (link) {
    const offer = await link;
    if (offer.kind === "port") return openPortTransport(offer.port, events);
    if (offer.kind === "websocket")
      return openWebSocketTransport(offer.url, route.protocol, events);
    throw new Error(`Desktop ${route.label} channel unavailable.`);
  }
  await localEnvironmentProtocol.ready();
  const url = new URL(route.path, pageOrigin());
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return openWebSocketTransport(url.href, route.protocol, events);
}

/** Channel on another computer's Host daemon through the Relay end-to-end encrypted streaming tunnel. */
export async function openRelayStreamTransport(
  client: EnvironmentClient,
  route: StreamChannelRoute,
  events: StreamTransportEvents,
): Promise<StreamTransport> {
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
      path: route.path,
      body: offer.proof,
      session: offer.session,
      maxMessageBytes: route.maxMessageBytes,
      downstreamFraming: "message",
    },
    signal,
  );
  tunnel = opened;
  if (opened.head.status !== 200) {
    finish();
    throw new Error(`Relay ${route.label} channel rejected (${opened.head.status}).`);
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
