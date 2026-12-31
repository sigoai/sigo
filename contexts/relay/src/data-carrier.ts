import type { Carrier } from "@sigo/secure-channel/carrier";

import {
  isRelayId,
  RELAY_DATA_RECEIPT,
  RELAY_DATA_RECEIVED,
  RELAY_PAIRED,
  RELAY_V2_CLOSE,
  RELAY_V2_MAX_FRAME,
  RELAY_V2_WINDOW_BYTES,
  RELAY_V2_WINDOW_FRAMES,
} from "./contract.ts";

type DataListener = Parameters<Carrier["onMessage"]>[0];
type CloseListener = Parameters<Carrier["onClose"]>[0];
type Bytes = Parameters<Carrier["send"]>[0];
const SOCKET_BUFFER_LIMIT = RELAY_V2_WINDOW_BYTES + 4096; // Leave room for receipt markers.

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

export class RelayCloseError extends Error {
  readonly code: number;
  readonly retryable: boolean;

  constructor(code: number, reason: string) {
    super(reason || "Relay data socket closed.");
    this.name = "RelayCloseError";
    this.code = code;
    this.retryable =
      code === RELAY_V2_CLOSE.relay_dial_timeout || code === RELAY_V2_CLOSE.relay_overloaded;
  }
}

export interface RelayDataCarrier {
  carrier: Carrier;
  /** Relay assigned both sockets. The peer can already start sending within the receive bounds. */
  paired: Promise<void>;
}

export function createRelayDataCarrier(
  socket: WebSocket & { readonly bufferedAmount?: number },
  signal: AbortSignal,
): RelayDataCarrier {
  const pairing = deferred();
  void pairing.promise.catch(() => undefined);
  const messages = new Set<DataListener>();
  const closures = new Set<CloseListener>();
  const waiters = new Set<ReturnType<typeof deferred>>();
  const inbox: Bytes[] = [];
  const inflight: number[] = [];
  let inboxBytes = 0;
  let inflightBytes = 0;
  let paired = false;
  let opened = false;
  let awaitingReceipt = false;
  let failure: Error | undefined;

  function close(reason?: unknown) {
    if (failure) return;
    failure = reason instanceof Error ? reason : new Error("Relay data carrier closed.");
    pairing.reject(failure);
    for (const waiter of waiters) waiter.reject(failure);
    waiters.clear();
    inbox.length = 0;
    socket.removeEventListener("message", receive);
    socket.removeEventListener("close", peerClosed);
    signal.removeEventListener("abort", aborted);
    socket.close();
    for (const listener of closures) listener(failure);
    closures.clear();
    messages.clear();
  }

  function aborted() {
    close(signal.reason);
  }

  function peerClosed(event: CloseEvent) {
    close(new RelayCloseError(event.code, event.reason));
  }

  function deliver(bytes: Bytes) {
    for (const listener of messages) listener(bytes);
  }

  function sendToSocket(data: string | Bytes) {
    // Receipt markers contain only ASCII. Browser and Node sockets expose the actual queue size.
    if ((socket.bufferedAmount ?? 0) + data.length > SOCKET_BUFFER_LIMIT)
      throw new RelayCloseError(RELAY_V2_CLOSE.relay_overloaded, "relay_overloaded");
    socket.send(data);
  }

  function receive({ data }: { data: unknown }) {
    try {
      if (!paired && data === RELAY_PAIRED) {
        paired = true;
        pairing.resolve();
        return;
      }
      if (!paired) throw new Error("Relay data arrived before pairing.");
      if (awaitingReceipt) {
        if (
          typeof data !== "string" ||
          !data.startsWith(RELAY_DATA_RECEIPT) ||
          !isRelayId(data.slice(RELAY_DATA_RECEIPT.length))
        )
          throw new Error("Invalid relay receipt marker.");
        awaitingReceipt = false;
        sendToSocket(data);
        return;
      }
      if (data === RELAY_DATA_RECEIVED) {
        const admitted = inflight.shift();
        if (admitted === undefined) throw new Error("Unsolicited relay acknowledgement.");
        inflightBytes -= admitted;
        for (const waiter of waiters) waiter.resolve();
        waiters.clear();
        return;
      }
      if (
        !(data instanceof ArrayBuffer) ||
        !data.byteLength ||
        data.byteLength > RELAY_V2_MAX_FRAME
      )
        throw new Error("Invalid relay data frame.");
      awaitingReceipt = true;
      const bytes = new Uint8Array(data);
      if (opened && messages.size && !inbox.length) {
        deliver(bytes);
        return;
      }
      if (
        inbox.length >= RELAY_V2_WINDOW_FRAMES ||
        inboxBytes + bytes.length > RELAY_V2_WINDOW_BYTES
      )
        throw new Error("Relay receive buffer exhausted.");
      inbox.push(bytes);
      inboxBytes += bytes.length;
    } catch (error) {
      close(error);
    }
  }

  socket.binaryType = "arraybuffer";
  socket.addEventListener("message", receive);
  socket.addEventListener("close", peerClosed);
  signal.addEventListener("abort", aborted, { once: true });
  if (signal.aborted) aborted();

  async function open() {
    await pairing.promise;
    if (failure) throw failure;
    if (!messages.size) throw new Error("Attach a relay data listener before opening.");
    opened = true;
    for (const bytes of inbox) deliver(bytes);
    inbox.length = 0;
    inboxBytes = 0;
  }

  function canWrite(length: number) {
    return (
      inflight.length < RELAY_V2_WINDOW_FRAMES && inflightBytes + length <= RELAY_V2_WINDOW_BYTES
    );
  }

  async function waitForReceipt() {
    if (failure) throw failure;
    if (waiters.size >= RELAY_V2_WINDOW_FRAMES) throw new Error("Relay send queue exhausted.");
    const waiter = deferred();
    waiters.add(waiter);
    await waiter.promise;
    if (failure) throw failure;
  }

  return {
    paired: pairing.promise,
    carrier: {
      maxFrameSize: RELAY_V2_MAX_FRAME,
      open,
      async writable() {
        await open();
        while (!canWrite(RELAY_V2_MAX_FRAME)) await waitForReceipt();
        if (failure) throw failure;
      },
      async send(bytes) {
        if (!bytes.length || bytes.length > RELAY_V2_MAX_FRAME)
          throw new RangeError("Invalid relay send frame size.");
        await open();
        while (!canWrite(bytes.length)) await waitForReceipt();
        if (failure) throw failure;
        try {
          sendToSocket(bytes);
          inflight.push(bytes.length);
          inflightBytes += bytes.length;
        } catch (error) {
          close(error);
          throw error;
        }
      },
      onMessage(listener) {
        messages.add(listener);
        return () => messages.delete(listener);
      },
      onClose(listener) {
        if (failure) listener(failure);
        else closures.add(listener);
        return () => closures.delete(listener);
      },
      close,
    },
  };
}
