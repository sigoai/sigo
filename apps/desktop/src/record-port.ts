import { recordPortUpstreamSchema, type ChannelEndReason } from "@sigo/terminals/contract";

// Data channel port on the managed Host daemon side (ADR-0028, SIGO-289): the main process gives
// one end of a MessagePort to managed Host daemon and the other via preload to the page's data
// channel worker; terminal bytes travel only between these two ends without passing through the
// main process. Adapts Electron's MessagePortMain into a data channel `RecordTransport`. Since the
// port exposes no send buffer size, pending bytes are computed as (sent - client acked), matching
// WebSocket backpressure semantics. Electron-free; unit tests use a stub port.

/**
 * Transport expected by the data channel (structurally identical to Host daemon's `RecordTransport`;
 * the desktop main process does not depend on the Host daemon package except in `host-daemon-process.ts`,
 * which wires the two together).
 */
export interface RecordTransport {
  /** Send a chunk of record bytes and return the current number of pending bytes. */
  send(bytes: Uint8Array): number;
  /** Resolve when pending bytes drain (or the connection closes). */
  drained(): Promise<void>;
  /** End the connection (`end` record already sent); called at most once. */
  close(reason: ChannelEndReason): void;
}

/** Open data channel (structurally identical to Host daemon's `OpenChannel`). */
export interface OpenChannel {
  receive(bytes: Uint8Array): void;
  close(): void;
}

/** Subset of Electron `MessagePortMain` used here. */
export interface RecordPortEnd {
  postMessage(message: unknown): void;
  on(event: "message", listener: (event: { data: unknown }) => void): void;
  on(event: "close", listener: () => void): void;
  start(): void;
  close(): void;
}

/**
 * Open a data channel on the port: if `open` returns undefined (not a Local owner session or
 * Host daemon is stopping), close the port and return false. Thereafter closing either side closes
 * the other: client closes port -> data channel ends; data channel closes (after sending `end`) ->
 * port closes. Malformed messages or acks exceeding sent bytes are treated as protocol errors: end
 * the channel, close the port, and ignore subsequent messages.
 */
export function serveRecordPort(
  port: RecordPortEnd,
  open: (transport: RecordTransport) => OpenChannel | undefined,
): boolean {
  let pending = 0;
  let closed = false;
  const waiting = new Set<() => void>();
  function release() {
    for (const resolve of waiting) resolve();
    waiting.clear();
  }
  function finish() {
    if (closed) return false;
    closed = true;
    release();
    port.close();
    return true;
  }
  const channel = open({
    send(bytes) {
      if (closed) return pending;
      port.postMessage(bytes);
      pending += bytes.byteLength;
      return pending;
    },
    drained() {
      if (closed || pending === 0) return Promise.resolve();
      return new Promise((resolve) => waiting.add(resolve));
    },
    close: () => void finish(),
  });
  if (!channel) {
    finish();
    return false;
  }
  port.on("message", ({ data }) => {
    if (closed) return;
    const message = recordPortUpstreamSchema.safeParse(data);
    if (!message.success || (!(message.data instanceof Uint8Array) && message.data.ack > pending)) {
      if (finish()) channel.close();
      return;
    }
    if (message.data instanceof Uint8Array) {
      channel.receive(message.data);
      return;
    }
    pending -= message.data.ack;
    if (pending === 0) release();
  });
  port.on("close", () => {
    if (finish()) channel.close();
  });
  port.start();
  return true;
}
