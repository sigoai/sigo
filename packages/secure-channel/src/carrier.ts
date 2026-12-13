import { type Bytes, deferred, type Deferred } from "./bytes.ts";
import { MAX_SECURE_CHANNEL_FRAME } from "./limits.ts";

export interface Carrier {
  /** Maximum bytes in each frame, inclusive. */
  readonly maxFrameSize: number;
  /** Open listeners are attached first. Peer closure rejects pending carrier operations. */
  open(): Promise<void>;
  /** Resolves when a frame can be admitted. Carries no reservation across senders. */
  writable(): Promise<void>;
  /** Resolves after admitting a complete frame. The caller owns its send buffer until then. */
  send(bytes: Bytes): Promise<void>;
  /** Supply immutable, owned bytes. Listeners may retain the frame after returning. */
  onMessage(listener: (bytes: Bytes) => void): () => void;
  onClose(listener: (reason?: unknown) => void): () => void;
  close(reason?: unknown): void;
}

export interface MemoryCarrierOptions {
  maxFrameSize?: number;
}

export function createMemoryCarrierPair(options: MemoryCarrierOptions = {}): [Carrier, Carrier] {
  const maxFrameSize = options.maxFrameSize ?? MAX_SECURE_CHANNEL_FRAME;
  const ready = deferred<void>();
  let openCount = 0;
  let closed: Error | undefined;
  type Endpoint = {
    open: boolean;
    message?: (bytes: Bytes) => void;
    close?: (reason?: unknown) => void;
  };
  const first: Endpoint = { open: false };
  const second: Endpoint = { open: false };
  return [endpoint(first, second), endpoint(second, first)];

  function endpoint(local: Endpoint, remote: Endpoint): Carrier {
    const open = async () => {
      if (closed) throw closed;
      if (!local.open) {
        local.open = true;
        openCount += 1;
        if (openCount === 2) ready.resolve(undefined);
      }
      await ready.promise;
      if (closed) throw closed;
    };
    return {
      maxFrameSize,
      open,
      writable: open,
      async send(bytes) {
        if (closed) throw closed;
        if (openCount !== 2 || bytes.length > maxFrameSize || !remote.message) {
          throw new Error("Unable to send carrier frame.");
        }
        remote.message(bytes.slice());
      },
      onMessage(listener) {
        local.message = listener;
        return () => {
          delete local.message;
        };
      },
      onClose(listener) {
        local.close = listener;
        if (closed) listener(closed);
        return () => {
          delete local.close;
        };
      },
      close(reason) {
        if (closed) return;
        closed = reason instanceof Error ? reason : new Error("Carrier closed.");
        ready.resolve(undefined);
        first.close?.(closed);
        second.close?.(closed);
      },
    };
  }
}

const MAX_QUEUED_FRAMES = 256;
const MAX_QUEUED_FRAME_BYTES = 1024 * 1024;

export class CarrierInbox {
  readonly limit: number;
  readonly closed: Promise<Error>;
  #carrier: Carrier;
  #frames: Bytes[] = [];
  #queuedBytes = 0;
  #read: Deferred<Bytes> | undefined;
  #failure?: Error;
  #finish = deferred<Error>();
  #unsubscribeMessage = () => {};
  #unsubscribeClose = () => {};

  constructor(carrier: Carrier) {
    if (!Number.isSafeInteger(carrier.maxFrameSize) || carrier.maxFrameSize < 64) {
      throw new Error("Invalid carrier frame size.");
    }
    this.#carrier = carrier;
    this.limit = Math.min(MAX_SECURE_CHANNEL_FRAME, carrier.maxFrameSize);
    this.closed = this.#finish.promise;
    this.#unsubscribeMessage = carrier.onMessage((bytes) => this.#receive(bytes));
    this.#unsubscribeClose = carrier.onClose((reason) => this.#finishClose(reason));
    if (this.#failure) {
      this.#unsubscribeMessage();
      this.#unsubscribeClose();
    }
  }

  open(): Promise<void> {
    return this.#carrier.open();
  }
  writable(): Promise<void> {
    return this.#carrier.writable();
  }

  async send(bytes: Bytes): Promise<void> {
    if (this.#failure) throw this.#failure;
    if (bytes.length === 0 || bytes.length > this.limit)
      throw new Error("Invalid carrier frame length.");
    await this.#carrier.send(bytes);
  }

  async next(): Promise<Bytes> {
    if (this.#failure) throw this.#failure;
    const bytes = this.#frames.shift();
    if (bytes) {
      this.#queuedBytes -= bytes.length;
      return bytes;
    }
    if (this.#read) throw new Error("Concurrent carrier readers.");
    this.#read = deferred<Bytes>();
    return this.#read.promise;
  }

  close(reason?: unknown): void {
    if (this.#failure) return;
    this.#finishClose(reason);
    this.#carrier.close(this.#failure);
  }

  #receive(bytes: Bytes) {
    if (this.#failure) return;
    if (
      bytes.length === 0 ||
      bytes.length > this.limit ||
      this.#frames.length >= MAX_QUEUED_FRAMES ||
      this.#queuedBytes + bytes.length > MAX_QUEUED_FRAME_BYTES
    ) {
      this.close(new Error("Invalid or excessive carrier frames."));
      return;
    }
    if (this.#read) {
      const reader = this.#read;
      this.#read = undefined;
      reader.resolve(bytes);
      return;
    }
    this.#frames.push(bytes);
    this.#queuedBytes += bytes.length;
  }

  #finishClose(reason?: unknown) {
    if (this.#failure) return;
    this.#failure = reason instanceof Error ? reason : new Error("Carrier closed.");
    this.#unsubscribeMessage();
    // A carrier may invoke onClose synchronously while the listener is being attached.
    this.#unsubscribeClose();
    this.#frames = [];
    this.#read?.reject(this.#failure);
    this.#read = undefined;
    this.#finish.resolve(this.#failure);
  }
}
