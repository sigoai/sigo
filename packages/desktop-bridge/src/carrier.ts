import type { WebToNativeInit } from "./codec.ts";
import type { DesktopBridgeCarrierEvent, DesktopBridgeClient } from "./types.ts";

type Bytes = Uint8Array<ArrayBuffer>;

const PRIORITY_TO_WIRE = {
  control: 0,
  "interactive-terminal": 1,
  metadata: 2,
  "background-terminal": 3,
  bulk: 4,
} as const;

export type DesktopCarrierStreamPriority = keyof typeof PRIORITY_TO_WIRE;

export interface DesktopCarrierStreamOptions {
  readonly priority: DesktopCarrierStreamPriority;
  readonly compressible?: boolean;
  readonly metadata?: Bytes;
}

export interface DesktopCarrierStream {
  readonly id: number;
  readonly options: Readonly<DesktopCarrierStreamOptions>;
  readonly messages: AsyncIterable<Bytes>;
  readonly finished: Promise<void>;
  readonly signal: AbortSignal;
  send(bytes: Bytes, backgroundTerminal?: boolean): Promise<void>;
  close(): void;
  reset(): void;
}

/**
 * RPC error produced when the native Environment carrier rejects or resets a stream
 * (e.g. default-deny `PERMISSION_DENIED` / `carrier_service_denied`).
 *
 * Matches `@sigo/daemon-protocol`'s `DaemonRpcError` structural shape (`name`, `status`,
 * `domainCode`, `rpcMessage`, `details`) so `isDaemonRpcError(error)` recognizes it even without
 * a direct package dependency.
 */
export class DesktopCarrierRpcError extends Error {
  readonly status: number;
  readonly domainCode: string;
  readonly rpcMessage: string;
  readonly details: Readonly<Record<string, string>>;

  constructor(
    status: number,
    domainCode: string,
    message: string,
    details: Readonly<Record<string, string>> = {},
  ) {
    const label = domainCode ? `${domainCode}: ${message}` : message || `RPC error (${status})`;
    super(label);
    this.name = "DaemonRpcError";
    this.status = status;
    this.domainCode = domainCode;
    this.rpcMessage = message;
    this.details = { ...details };
  }
}

export interface DesktopCarrierOpenerOptions {
  readonly client: Pick<
    DesktopBridgeClient,
    "sendCarrierFrame" | "onCarrierEvent" | "allocateCarrierStreamId"
  >;
  readonly environmentId: string;
  readonly createError?:
    | ((statusCode: number, domainCode: string, message: string) => Error)
    | undefined;
}

export interface DesktopCarrierOpener {
  open(options: DesktopCarrierStreamOptions, signal: AbortSignal): Promise<DesktopCarrierStream>;
  resetAll(reason?: string): void;
  dispose(): void;
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function copyBytes(bytes: Uint8Array): Bytes {
  const out = new Uint8Array(bytes.byteLength);
  out.set(bytes);
  return out;
}

function asError(reason: unknown, fallback: string): Error {
  return reason instanceof Error ? reason : new Error(fallback, { cause: reason });
}

class CarrierMuxStream implements DesktopCarrierStream {
  readonly id: number;
  readonly options: Readonly<DesktopCarrierStreamOptions>;
  readonly messages: AsyncIterable<Bytes>;
  readonly finished: Promise<void>;
  readonly signal: AbortSignal;

  readonly #environmentId: string;
  readonly #sendWire: (message: WebToNativeInit) => void;
  readonly #onRetire: (id: number) => void;
  readonly #controller = new AbortController();
  readonly #finished = createDeferred<void>();
  readonly #incoming: Bytes[] = [];
  #reader: Deferred<IteratorResult<Bytes>> | undefined;
  #openWaiter: Deferred<void> | undefined;
  #awaitingOpenHeader: boolean;
  #opened = false;
  #localClosed = false;
  #remoteClosed = false;
  #failure: Error | undefined;
  #iteratorTaken = false;

  constructor(
    id: number,
    environmentId: string,
    options: DesktopCarrierStreamOptions,
    awaitingOpenHeader: boolean,
    sendWire: (message: WebToNativeInit) => void,
    onRetire: (id: number) => void,
  ) {
    this.id = id;
    this.#environmentId = environmentId;
    this.options = Object.freeze({ ...options });
    this.#awaitingOpenHeader = awaitingOpenHeader;
    this.#sendWire = sendWire;
    this.#onRetire = onRetire;
    this.signal = this.#controller.signal;
    this.finished = this.#finished.promise;
    this.messages = {
      [Symbol.asyncIterator]: () => {
        if (this.#iteratorTaken) throw new Error("A carrier stream allows one message iterator.");
        this.#iteratorTaken = true;
        return {
          next: () => this.#nextMessage(),
          return: async () => {
            if (!this.#remoteClosed || this.#incoming.length > 0) this.reset();
            return { done: true, value: undefined };
          },
        };
      },
    };
  }

  sendOpen(openHeader: Uint8Array): Promise<void> {
    if (this.#failure) return Promise.reject(this.#failure);
    const waiter = createDeferred<void>();
    this.#openWaiter = waiter;
    this.#awaitingOpenHeader = false;
    try {
      this.#sendWire({
        requestId: "",
        payload: {
          case: "carrierOpenStream",
          value: {
            streamId: this.id,
            environmentId: this.#environmentId,
            priority: PRIORITY_TO_WIRE[this.options.priority],
            compressible: this.options.compressible === true,
            openHeader: copyBytes(openHeader),
          },
        },
      });
    } catch (error) {
      const err = asError(error, "Failed to open Environment carrier stream.");
      this.failRemote(err);
    }
    return waiter.promise;
  }

  handleOpened(): void {
    if (this.#failure || this.#opened) return;
    this.#opened = true;
    const waiter = this.#openWaiter;
    this.#openWaiter = undefined;
    waiter?.resolve(undefined);
  }

  handleData(data: Uint8Array): void {
    if (this.#failure || this.#remoteClosed) return;
    const copied = copyBytes(data);
    if (this.#reader) {
      const reader = this.#reader;
      this.#reader = undefined;
      reader.resolve({ done: false, value: copied });
      return;
    }
    this.#incoming.push(copied);
  }

  handleClosed(): void {
    if (this.#failure || this.#remoteClosed) return;
    if (this.#openWaiter) {
      this.failRemote(
        new DesktopCarrierRpcError(13, "unavailable", "Carrier closed before opening."),
      );
      return;
    }
    this.#remoteClosed = true;
    if (this.#reader) {
      const reader = this.#reader;
      this.#reader = undefined;
      reader.resolve({ done: true, value: undefined });
    }
    this.#retireIfDone();
  }

  failRemote(error: Error): void {
    if (this.#failure) return;
    this.#failure = error;
    this.#controller.abort(error);
    const waiter = this.#openWaiter;
    this.#openWaiter = undefined;
    waiter?.reject(error);
    const reader = this.#reader;
    this.#reader = undefined;
    reader?.reject(error);
    this.#incoming.length = 0;
    this.#onRetire(this.id);
    this.#finished.resolve(undefined);
  }

  async send(bytes: Bytes): Promise<void> {
    this.#checkWritable();
    if (this.#awaitingOpenHeader) {
      await this.sendOpen(bytes);
      return;
    }
    if (!this.#opened && this.#openWaiter) {
      await this.#openWaiter.promise;
    }
    this.#checkWritable();
    const failed = this.#write({
      requestId: "",
      payload: {
        case: "carrierStreamFrame",
        value: {
          streamId: this.id,
          data: copyBytes(bytes),
          endStream: false,
        },
      },
    });
    if (failed) throw failed;
  }

  #write(message: WebToNativeInit): Error | undefined {
    try {
      this.#sendWire(message);
      return undefined;
    } catch (error) {
      const failure = asError(error, "Failed to write to the Environment carrier.");
      this.reset("write_failed", failure);
      return failure;
    }
  }

  #checkWritable(): void {
    if (this.#failure) throw this.#failure;
    if (this.#localClosed) throw new Error("Carrier stream sending half is closed.");
  }

  close(): void {
    if (this.#localClosed || this.#failure) return;
    this.#localClosed = true;
    if (this.#awaitingOpenHeader) {
      this.failRemote(new DesktopCarrierRpcError(3, "invalid_request", "Missing RPC OpenHeader."));
      return;
    }
    const failed = this.#write({
      requestId: "",
      payload: {
        case: "carrierCloseStream",
        value: { streamId: this.id },
      },
    });
    if (!failed) this.#retireIfDone();
  }

  reset(reason = "reset", failure = new Error(`Stream reset (${reason}).`)): void {
    if (this.#failure) return;
    const wasSentToNative = !this.#awaitingOpenHeader;
    this.failRemote(failure);
    if (wasSentToNative) {
      try {
        this.#sendWire({
          requestId: "",
          payload: {
            case: "carrierResetStream",
            value: { streamId: this.id, reason },
          },
        });
      } catch {
        // Ignore teardown send errors after bridge disposal.
      }
    }
  }

  #nextMessage(): Promise<IteratorResult<Bytes>> {
    const queued = this.#incoming.shift();
    if (queued !== undefined) {
      this.#retireIfDone();
      return Promise.resolve({ done: false, value: queued });
    }
    if (this.#failure) return Promise.reject(this.#failure);
    if (this.#remoteClosed) {
      this.#retireIfDone();
      return Promise.resolve({ done: true, value: undefined });
    }
    if (this.#reader) return Promise.reject(new Error("Concurrent carrier stream readers."));
    const reader = createDeferred<IteratorResult<Bytes>>();
    this.#reader = reader;
    return reader.promise;
  }

  #retireIfDone(): void {
    if (!this.#remoteClosed || !this.#localClosed || this.#incoming.length > 0) return;
    this.#onRetire(this.id);
    this.#finished.resolve(undefined);
  }
}

/**
 * Creates a `createDaemonRpcSession`-compatible stream opener backed by the native Desktop
 * `sigo.desktop_bridge.v1` Environment carrier.
 *
 * - When `options.metadata` contains encoded `OpenHeader` bytes (standard `createDaemonRpcClient`),
 *   sends `CarrierOpenStream` immediately and awaits `CarrierStreamOpened` (or `CarrierStreamReset`).
 * - When `options.metadata` is omitted/empty, buffers the first `stream.send(openHeaderBytes)` into
 *   `CarrierOpenStream` automatically so zero changes are needed in `@sigo/daemon-protocol`.
 */
export function createDesktopCarrierOpener(
  options: DesktopCarrierOpenerOptions,
): DesktopCarrierOpener {
  const { client, environmentId } = options;
  const createError =
    options.createError ??
    ((statusCode: number, domainCode: string, message: string) =>
      new DesktopCarrierRpcError(statusCode, domainCode, message));

  let disposed = false;
  const streams = new Map<number, CarrierMuxStream>();

  let unsubscribe: (() => void) | undefined;
  function receive(event: DesktopBridgeCarrierEvent) {
    if (event.kind === "resetAll") {
      resetAll(event.reason);
      return;
    }
    const stream = streams.get(event.streamId);
    if (!stream) return;
    switch (event.kind) {
      case "opened":
        stream.handleOpened();
        break;
      case "data":
        stream.handleData(event.data);
        break;
      case "closed":
        stream.handleClosed();
        break;
      case "reset":
        stream.failRemote(createError(event.statusCode, event.domainCode, event.message));
        break;
    }
  }

  function retire(id: number): void {
    streams.delete(id);
    if (streams.size === 0) {
      unsubscribe?.();
      unsubscribe = undefined;
    }
  }

  function resetAll(reason = "carrier_reset"): void {
    for (const stream of Array.from(streams.values())) {
      stream.reset(reason);
    }
  }

  return {
    async open(
      streamOptions: DesktopCarrierStreamOptions,
      signal: AbortSignal,
    ): Promise<DesktopCarrierStream> {
      if (disposed) {
        throw createError(13, "unavailable", "Desktop Environment carrier is disposed.");
      }
      signal.throwIfAborted();
      const id = client.allocateCarrierStreamId();
      const hasMetadataHeader =
        streamOptions.metadata !== undefined && streamOptions.metadata.byteLength > 0;
      const stream = new CarrierMuxStream(
        id,
        environmentId,
        streamOptions,
        !hasMetadataHeader,
        (message) => client.sendCarrierFrame(message),
        retire,
      );
      unsubscribe ??= client.onCarrierEvent(receive);
      streams.set(id, stream);

      const onAbort = () => {
        stream.reset("aborted");
      };
      signal.addEventListener("abort", onAbort, { once: true });
      void stream.finished.finally(() => {
        signal.removeEventListener("abort", onAbort);
      });

      if (hasMetadataHeader && streamOptions.metadata) {
        await stream.sendOpen(streamOptions.metadata);
      }
      return stream;
    },
    resetAll,
    dispose() {
      if (disposed) return;
      disposed = true;
      resetAll("disposed");
    },
  };
}
