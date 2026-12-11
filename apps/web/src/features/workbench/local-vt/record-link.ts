// Transport for the data channel worker (ADR-0028, SIGO-289): same record format across different shell transports --
// browser and unmanaged Host daemon desktop use Host daemon loopback WebSocket; Desktop-hosted Host daemon uses a MessagePort passed from the main process
// (port protocol in `@sigo/terminals/contract` record-port); remote environments via Relay use an end-to-end encrypted tunnel (SIGO-293).
// Every transport guarantees `close` fires at most once.
import { openStreamThroughRelay, type RelayStreamTunnel } from "@sigo/relay/client";
import {
  MAX_TERMINAL_RECORDS_MESSAGE_BYTES,
  RECORD_PORT_ACK_BYTES,
  TERMINAL_RECORDS_PATH,
  TERMINAL_RECORDS_PROTOCOL,
  type RecordPortUpstream,
} from "@sigo/terminals/contract";

export interface RecordLink {
  /** Send a chunk of upstream record bytes; dropped if closed. */
  send(bytes: Uint8Array<ArrayBuffer>): void;
  /** End the transport (protocol error or no longer needed); `close` follows (immediately for ports). */
  close(): void;
}

export interface RecordLinkEvents {
  open(): void;
  /** A chunk of downstream bytes (may contain multiple records or a partial record). */
  message(bytes: Uint8Array): void;
  close(): void;
}

/** Host daemon loopback WebSocket (`ws://<host>/api/terminal/records`, with same-origin cookie or Desktop main process injecting it during handshake). */
export function openSocketLink(url: string, events: RecordLinkEvents): RecordLink {
  const socket = new WebSocket(url, TERMINAL_RECORDS_PROTOCOL);
  socket.binaryType = "arraybuffer";
  let open = false;
  socket.addEventListener("open", () => {
    open = true;
    events.open();
  });
  socket.addEventListener("message", (event) => {
    if (event.data instanceof ArrayBuffer) events.message(new Uint8Array(event.data));
  });
  socket.addEventListener("close", () => events.close());
  return {
    send(bytes) {
      if (open && socket.readyState === WebSocket.OPEN) socket.send(bytes);
    },
    close: () => socket.close(1002, "protocol_error"),
  };
}

/** Structured-cloned bytes: check internal tag rather than instanceof across realms (test ports come from Node). */
function isBytes(value: unknown): value is Uint8Array {
  return (
    ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === "[object Uint8Array]"
  );
}

/**
 * MessagePort passed from the main process (peer is hosted Host daemon): opens immediately on connect. Sends ack after processing downstream bytes
 * (immediately once `RECORD_PORT_ACK_BYTES` accumulates, otherwise after the current turn), which Host daemon uses for backpressure.
 */
export function openPortLink(port: MessagePort, events: RecordLinkEvents): RecordLink {
  let closed = false;
  let unacked = 0;
  let flushing: ReturnType<typeof setTimeout> | undefined;
  const post = (message: RecordPortUpstream) => port.postMessage(message);
  function flush() {
    clearTimeout(flushing);
    flushing = undefined;
    if (closed || unacked === 0) return;
    post({ ack: unacked });
    unacked = 0;
  }
  function finish() {
    if (closed) return;
    closed = true;
    clearTimeout(flushing);
    port.close();
    events.close();
  }
  port.addEventListener("message", (event: MessageEvent<unknown>) => {
    if (closed) return;
    const data = event.data;
    if (!isBytes(data)) {
      finish();
      return;
    }
    events.message(data);
    unacked += data.byteLength;
    if (unacked >= RECORD_PORT_ACK_BYTES) flush();
    else flushing ??= setTimeout(flush, 0);
  });
  // Electron's close event on MessagePort: peer closed or its process exited (hosted Host daemon restarted).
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

/** Remote environment via Relay (SIGO-293): opens once tunnel handshake finishes and Host daemon attaches to the local data channel (200 response). */
export interface RelayLinkOffer {
  /** Relay origin from Service discovery (ADR-0040). */
  readonly relay: string;
  readonly environmentId: string;
  readonly pin: string;
  readonly credential: string;
  readonly session: string | null;
  readonly proof: string;
}

export function openRelayLink(
  offer: RelayLinkOffer,
  events: RecordLinkEvents,
  open: typeof openStreamThroughRelay = openStreamThroughRelay,
): RecordLink {
  const controller = new AbortController();
  let tunnel: RelayStreamTunnel | undefined;
  let closed = false;
  function finish() {
    if (closed) return;
    closed = true;
    controller.abort();
    tunnel?.close();
    events.close();
  }
  void (async () => {
    const opened = await open(
      {
        relay: new URL(offer.relay),
        environmentId: offer.environmentId,
        pin: offer.pin,
        credential: offer.credential,
        openSocket: (url, protocols) => new WebSocket(url, protocols),
      },
      {
        path: TERMINAL_RECORDS_PATH,
        body: offer.proof,
        session: offer.session,
        maxMessageBytes: MAX_TERMINAL_RECORDS_MESSAGE_BYTES,
      },
      controller.signal,
    );
    tunnel = opened;
    if (closed || opened.head.status !== 200) return;
    events.open();
    for await (const chunk of opened.body) {
      if (closed) return;
      events.message(chunk);
    }
  })()
    .catch(() => undefined)
    .finally(finish);
  return {
    send(bytes) {
      if (!closed && tunnel) tunnel.send(bytes).catch(finish);
    },
    close: finish,
  };
}
