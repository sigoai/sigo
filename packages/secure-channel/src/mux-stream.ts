import { inflateSync } from "fflate";

import { type Bytes, type Deferred, deferred, view } from "./bytes.ts";
import { compressMessage } from "./compression.ts";
import { MAX_STREAM_MESSAGE } from "./limits.ts";
import {
  CLOSE,
  CREDIT,
  CREDIT_THRESHOLD,
  CREDIT_WINDOW,
  DATA,
  DATA_COMPRESSED,
  DATA_END,
  DATA_START,
  frame,
  MUX_HEADER,
  RESET,
  type StreamOptions,
  type StreamPriority,
} from "./mux-frames.ts";

export interface Stream {
  readonly id: number;
  readonly options: Readonly<StreamOptions>;
  readonly messages: AsyncIterable<Bytes>;
  /** Settles when both halves finish, or on reset or channel failure. */
  readonly finished: Promise<void>;
  /** Aborted on stream reset or channel failure. */
  readonly signal: AbortSignal;
  /** Wait until all chunks are sent. Keep bytes immutable until this settles. Background terminal output yields to metadata. */
  send(bytes: Bytes, backgroundTerminal?: boolean): Promise<void>;
  /** Finish this sending half after any pending write. */
  close(): void;
  /** Abort both sending and receiving halves. */
  reset(): void;
}

interface StreamScheduler {
  wake(): void;
  enqueue(bytes: Bytes): void;
  remove(stream: MuxStream): void;
  reserve(bytes: number): void;
  release(bytes: number): void;
}

interface Outgoing {
  bytes: Bytes | undefined;
  originalLength: number;
  reserved: number;
  offset: number;
  written: Deferred<void>;
  backgroundTerminal: boolean;
}

interface Incoming {
  wire: Bytes;
  originalLength: number;
  reserved: number;
  offset: number;
  result?: Bytes;
}

interface ScheduledFrame {
  bytes: Bytes;
  sent(): void;
}

export class MuxStream implements Stream {
  readonly id: number;
  readonly options: Readonly<StreamOptions>;
  readonly messages: AsyncIterable<Bytes>;
  readonly #maxIncomingMessageBytes: number;
  readonly #lifetime = new AbortController();
  readonly #finished = deferred<void>();
  readonly finished: Promise<void> = this.#finished.promise;
  readonly signal: AbortSignal = this.#lifetime.signal;
  #scheduler: StreamScheduler;
  #outgoing: Outgoing | undefined;
  #incoming: Incoming | undefined;
  #reader: Deferred<IteratorResult<Bytes>> | undefined;
  #iteratorTaken = false;
  #opened: boolean;
  #closing = false;
  #sentClose = false;
  #receivedClose = false;
  #failure?: Error;
  #outgoingCredit = CREDIT_WINDOW;
  #incomingCredit = CREDIT_WINDOW;
  #awaitingConsumption = false;

  constructor(
    id: number,
    options: StreamOptions,
    scheduler: StreamScheduler,
    opened: boolean,
    maxIncomingMessageBytes: number = MAX_STREAM_MESSAGE,
  ) {
    this.id = id;
    this.options = Object.freeze({ ...options });
    this.#scheduler = scheduler;
    this.#opened = opened;
    if (!Number.isSafeInteger(maxIncomingMessageBytes) || maxIncomingMessageBytes < 0)
      throw new Error("Invalid inbound stream size limit.");
    this.#maxIncomingMessageBytes = Math.min(maxIncomingMessageBytes, MAX_STREAM_MESSAGE);
    this.messages = {
      [Symbol.asyncIterator]: () => {
        if (this.#iteratorTaken) throw new Error("A stream allows one message iterator.");
        this.#iteratorTaken = true;
        return {
          next: () => this.#nextMessage(),
          return: async () => {
            if (!this.#receivedClose || this.#incoming) this.reset();
            return { done: true, value: undefined };
          },
        };
      },
    };
  }

  openSent(): void {
    this.#opened = true;
  }

  get priority(): StreamPriority {
    return this.#outgoing?.backgroundTerminal && this.options.priority === "interactive-terminal"
      ? "background-terminal"
      : this.options.priority;
  }

  async send(bytes: Bytes, backgroundTerminal: boolean = false): Promise<void> {
    if (this.#failure) throw this.#failure;
    if (this.#closing || this.#outgoing || bytes.length > MAX_STREAM_MESSAGE) {
      throw new Error("Stream cannot accept this message.");
    }
    const compress = this.options.compressible && bytes.length >= 1024;
    const reserved = compress ? bytes.length * 2 : bytes.length;
    this.#scheduler.reserve(reserved);
    const message: Outgoing = {
      bytes: compress ? undefined : bytes,
      originalLength: bytes.length,
      reserved,
      offset: 0,
      written: deferred<void>(),
      backgroundTerminal,
    };
    this.#outgoing = message;
    if (compress) {
      void compressMessage(bytes, () => this.#outgoing === message).then(
        (encoded) => {
          if (this.#outgoing !== message) return;
          message.bytes = encoded;
          this.#scheduler.wake();
        },
        (error: unknown) => {
          if (this.#outgoing !== message) return;
          this.#outgoing = undefined;
          this.#scheduler.release(reserved);
          message.written.reject(error);
          this.#scheduler.wake();
        },
      );
    } else {
      this.#scheduler.wake();
    }
    return message.written.promise;
  }

  close(): void {
    if (this.#closing || this.#failure) return;
    this.#closing = true;
    this.#scheduler.wake();
  }

  reset(): void {
    if (this.#failure) return;
    if (this.#opened) this.#scheduler.enqueue(frame(RESET, this.id));
    this.abort(new Error("Stream reset."));
  }

  abort(error: Error): void {
    if (this.#failure) return;
    this.#failure = error;
    this.#lifetime.abort(error);
    if (this.#outgoing) {
      this.#outgoing.written.reject(error);
      this.#scheduler.release(this.#outgoing.reserved);
      this.#outgoing = undefined;
    }
    if (this.#incoming) {
      this.#scheduler.release(this.#incoming.reserved);
      this.#incoming = undefined;
    }
    this.#reader?.reject(error);
    this.#reader = undefined;
    this.#scheduler.remove(this);
    this.#finished.resolve(undefined);
  }

  get ready(): boolean {
    if (!this.#opened || this.#failure || this.#sentClose) return false;
    if (!this.#outgoing) return this.#closing;
    const { bytes, offset } = this.#outgoing;
    if (!bytes) return false;
    return offset === 0
      ? !this.#awaitingConsumption && this.#outgoingCredit >= 9
      : this.#outgoingCredit >= 2;
  }

  takeFrame(frameSize: number): ScheduledFrame {
    if (!this.#outgoing) {
      this.#sentClose = true;
      return { bytes: frame(CLOSE, this.id), sent: () => this.#retire() };
    }
    const message = this.#outgoing;
    const encoded = message.bytes;
    if (!encoded) throw new Error("Stream compression is pending.");
    const first = message.offset === 0;
    const headerSize = first ? 9 : 1;
    const size = Math.min(
      encoded.length - message.offset,
      frameSize - MUX_HEADER - headerSize,
      this.#outgoingCredit - headerSize,
    );
    const offset = message.offset;
    message.offset += size;
    const end = message.offset === encoded.length;
    const compressed = first && encoded.length !== message.originalLength;
    const bytes = new Uint8Array(headerSize + size);
    bytes[0] = (first ? DATA_START : 0) | (end ? DATA_END : 0) | (compressed ? DATA_COMPRESSED : 0);
    if (first) {
      view(bytes).setUint32(1, message.originalLength);
      view(bytes).setUint32(5, encoded.length);
    }
    bytes.set(encoded.subarray(offset, offset + size), headerSize);
    this.#outgoingCredit -= bytes.length;
    if (end) this.#awaitingConsumption = true;
    return {
      bytes: frame(DATA, this.id, bytes),
      sent: () => {
        if (!end || this.#outgoing !== message) return;
        this.#scheduler.release(message.reserved);
        this.#outgoing = undefined;
        message.written.resolve(undefined);
      },
    };
  }

  receive(type: number, bytes: Bytes): void {
    if (!this.#opened) throw new Error("Frame references an unopened stream.");
    switch (type) {
      case DATA:
        this.#receiveData(bytes);
        return;
      case CREDIT:
        this.#receiveCredit(bytes);
        return;
      case CLOSE:
        this.#receiveClose(bytes);
        return;
      case RESET:
        if (bytes.length !== 0) throw new Error("Invalid stream RESET.");
        this.abort(new Error("Peer reset stream."));
        return;
      default:
        throw new Error("Unknown stream frame.");
    }
  }

  #receiveCredit(bytes: Bytes) {
    if (bytes.length !== 5 || (bytes[0] !== 0 && bytes[0] !== 1))
      throw new Error("Invalid stream credit.");
    const amount = view(bytes).getUint32(1);
    const credit = this.#outgoingCredit + amount;
    if (
      amount === 0 ||
      credit > CREDIT_WINDOW ||
      (bytes[0] === 1 && (!this.#awaitingConsumption || credit !== CREDIT_WINDOW))
    ) {
      throw new Error("Stream credit exceeds the window or is out of order.");
    }
    this.#outgoingCredit = credit;
    if (bytes[0] === 1) this.#awaitingConsumption = false;
    this.#scheduler.wake();
  }

  #receiveData(bytes: Bytes) {
    const flags = bytes[0] ?? 0;
    const first = (flags & DATA_START) !== 0;
    const end = (flags & DATA_END) !== 0;
    const compressed = (flags & DATA_COMPRESSED) !== 0;
    const headerSize = first ? 9 : 1;
    if (
      this.#receivedClose ||
      bytes.length < headerSize ||
      bytes.length > this.#incomingCredit ||
      (flags & ~(DATA_START | DATA_END | DATA_COMPRESSED)) !== 0 ||
      (!first && (compressed || bytes.length === headerSize)) ||
      first === Boolean(this.#incoming) ||
      this.#incoming?.result
    ) {
      throw new Error("Invalid stream DATA.");
    }
    if (
      first &&
      view(bytes).getUint32(1) > this.#maxIncomingMessageBytes &&
      this.#maxIncomingMessageBytes < MAX_STREAM_MESSAGE
    )
      return this.reset();
    const incoming = first ? this.#beginMessage(bytes, compressed) : this.#incoming!;
    const chunk = bytes.subarray(headerSize);
    const offset = incoming.offset + chunk.length;
    if (offset > incoming.wire.length || end !== (offset === incoming.wire.length)) {
      throw new Error("Stream message length mismatch.");
    }
    this.#incomingCredit -= bytes.length;
    incoming.wire.set(chunk, incoming.offset);
    incoming.offset = offset;
    if (end) this.#completeMessage(incoming);
    else if (this.#incomingCredit <= CREDIT_THRESHOLD) this.#grantCredit(false);
  }

  #beginMessage(bytes: Bytes, compressed: boolean) {
    const fields = view(bytes);
    const originalLength = fields.getUint32(1);
    const wireLength = fields.getUint32(5);
    if (
      originalLength > MAX_STREAM_MESSAGE ||
      (compressed
        ? !this.options.compressible || originalLength < 1024 || wireLength >= originalLength
        : wireLength !== originalLength)
    ) {
      throw new Error("Invalid stream message lengths.");
    }
    const reserved = compressed ? wireLength + originalLength + 1 : originalLength;
    this.#scheduler.reserve(reserved);
    this.#incoming = { wire: new Uint8Array(wireLength), offset: 0, originalLength, reserved };
    return this.#incoming;
  }

  #completeMessage(message: Incoming) {
    const result =
      message.wire.length === message.originalLength
        ? message.wire
        : inflateSync(message.wire, { out: new Uint8Array(message.originalLength + 1) });
    if (result.length !== message.originalLength)
      throw new Error("Invalid decompressed message size.");
    message.result = result;
    if (this.#reader) {
      const reader = this.#reader;
      this.#reader = undefined;
      reader.resolve(this.#consume(result));
    }
  }

  async #nextMessage(): Promise<IteratorResult<Bytes>> {
    if (this.#failure) throw this.#failure;
    if (this.#reader) throw new Error("Concurrent stream message readers.");
    if (this.#incoming?.result) return this.#consume(this.#incoming.result);
    if (this.#receivedClose) return { done: true, value: undefined };
    this.#reader = deferred<IteratorResult<Bytes>>();
    return this.#reader.promise;
  }

  #consume(bytes: Bytes): IteratorResult<Bytes> {
    this.#scheduler.release(this.#incoming!.reserved);
    this.#incoming = undefined;
    this.#grantCredit(true);
    this.#retire();
    return { done: false, value: bytes };
  }

  #grantCredit(complete: boolean) {
    const payload = new Uint8Array(5);
    payload[0] = Number(complete);
    view(payload).setUint32(1, CREDIT_WINDOW - this.#incomingCredit);
    this.#incomingCredit = CREDIT_WINDOW;
    this.#scheduler.enqueue(frame(CREDIT, this.id, payload));
  }

  #receiveClose(bytes: Bytes) {
    if (bytes.length !== 0 || this.#receivedClose || (this.#incoming && !this.#incoming.result)) {
      throw new Error("Invalid stream CLOSE.");
    }
    this.#receivedClose = true;
    this.#reader?.resolve({ done: true, value: undefined });
    this.#reader = undefined;
    this.#retire();
  }

  #retire() {
    if (!this.#receivedClose || !this.#sentClose || this.#incoming) return;
    this.#scheduler.remove(this);
    this.#finished.resolve(undefined);
  }
}
