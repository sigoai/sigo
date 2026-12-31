import { type Bytes, deferred, view } from "./bytes.ts";
import { type Carrier, CarrierInbox } from "./carrier.ts";
import {
  type DeviceAdmission,
  type InitiatorOptions,
  negotiateInitiator,
  negotiateResponder,
  type ResponderOptions,
} from "./handshake.ts";
import { AUTHENTICATION_TIMEOUT_MS, MAX_BUFFERED_BYTES, MAX_STREAMS } from "./limits.ts";
import {
  CLOSE,
  CREDIT,
  DATA,
  decodeOpen,
  encodeOpen,
  frame,
  MUX_HEADER,
  OPEN,
  prioritize,
  RESET,
  SCHEDULING_QUANTUM,
  type StreamOptions,
} from "./mux-frames.ts";
import { MuxStream, type Stream } from "./mux-stream.ts";
import { AUTH_ACK, type Transport } from "./transport.ts";

export interface PeerDevice {
  readonly publicKey: Bytes;
  readonly admission: Exclude<DeviceAdmission, "reject">;
}

export interface Session {
  /** Resolves when this peer can act on the handshake. For the responder, only after transport authentication. */
  readonly authenticated: Promise<void>;
  readonly closed: Promise<Error>;
  /** Optional handshake reply bytes. */
  readonly reply: Bytes;
  readonly peerDevice: PeerDevice | undefined;
  openStream(options: StreamOptions): Stream;
  onStream(listener: (stream: Stream) => void): () => void;
  close(reason?: Error): void;
}

type SessionRole = "initiator" | "responder";

export async function openInitiator(carrier: Carrier, options: InitiatorOptions): Promise<Session> {
  const negotiated = await negotiateInitiator(carrier, options);
  const session = new MuxSession(
    negotiated.inbox,
    negotiated.transport,
    "initiator",
    "noise",
    negotiated.reply,
  );
  await session.authenticated;
  return session;
}

export async function acceptResponder(
  carrier: Carrier,
  options: ResponderOptions,
): Promise<Session> {
  const negotiated = await negotiateResponder(carrier, options);
  return new MuxSession(
    negotiated.inbox,
    negotiated.transport,
    "responder",
    "noise",
    negotiated.reply,
    negotiated.peerDevice,
    options.maxIncomingMessageBytes,
  );
}

/** Use only with a carrier that already authenticates the Local owner. */
export async function openLocalSession(
  carrier: Carrier,
  role: SessionRole,
  maxIncomingMessageBytes?: ResponderOptions["maxIncomingMessageBytes"],
): Promise<Session> {
  const inbox = new CarrierInbox(carrier);
  try {
    await inbox.open();
  } catch (error) {
    inbox.close(error);
    throw error;
  }
  const transport: Transport = {
    frameSize: inbox.limit,
    send: (bytes) => inbox.send(bytes),
    next: () => inbox.next(),
  };
  return new MuxSession(
    inbox,
    transport,
    role,
    "local",
    new Uint8Array(),
    undefined,
    maxIncomingMessageBytes,
  );
}

interface Opening {
  stream: MuxStream;
  bytes: Bytes;
}

class MuxSession implements Session {
  readonly authenticated: Promise<void>;
  readonly closed: Promise<Error>;
  readonly reply: Bytes;
  readonly peerDevice: PeerDevice | undefined;
  #inbox: CarrierInbox;
  #transport: Transport;
  #ack = deferred<void>();
  #pendingAuth = false;
  #authTimer?: ReturnType<typeof setTimeout>;
  #sendAck: boolean;
  #nextId: number;
  #remoteParity: number;
  #latestRemoteId = 0;
  #streams = new Map<number, MuxStream>();
  #openings = new Map<number, Opening>();
  #control: Bytes[] = [];
  #unclaimed = new Set<MuxStream>();
  #onStream: ((stream: Stream) => void) | undefined;
  #failure?: Error;
  #pumping = false;
  #bufferedBytes = 0;
  #maxIncomingMessageBytes: ResponderOptions["maxIncomingMessageBytes"];

  constructor(
    inbox: CarrierInbox,
    transport: Transport,
    role: SessionRole,
    security: "noise" | "local",
    reply: Bytes,
    peerDevice?: PeerDevice,
    maxIncomingMessageBytes?: ResponderOptions["maxIncomingMessageBytes"],
  ) {
    this.#inbox = inbox;
    this.#transport = transport;
    this.#nextId = role === "initiator" ? 1 : 2;
    this.#remoteParity = 1 - (this.#nextId % 2);
    this.#sendAck = security === "noise" && role === "initiator";
    this.#pendingAuth = security === "noise" && role === "responder";
    this.reply = reply;
    this.peerDevice = peerDevice;
    this.#maxIncomingMessageBytes = maxIncomingMessageBytes;
    this.authenticated = this.#ack.promise;
    // The consumer may attach a listener after a failure or only wait for closed.
    void this.authenticated.catch(() => {});
    // A peer may answer a call and close at once, so its last frames count before the end does.
    this.closed = inbox.drained;
    void this.closed.then((error) => this.#finish(error));
    if (this.#sendAck || this.#pendingAuth) {
      this.#authTimer = setTimeout(
        () => this.close(new Error("Secure channel authentication timed out.")),
        AUTHENTICATION_TIMEOUT_MS,
      );
    } else {
      this.#ack.resolve(undefined);
    }
    void this.#receive().catch((error) => this.#inbox.close(error));
    this.#wake();
  }

  openStream(options: StreamOptions): Stream {
    const failure = this.#failure ?? this.#inbox.failure;
    if (failure) throw failure;
    if (this.#streams.size >= MAX_STREAMS || this.#nextId > 0xffffffff)
      throw new Error("Session stream limit exceeded.");
    const payload = encodeOpen(options, this.#transport.frameSize);
    const id = this.#nextId;
    this.#nextId += 2;
    const stream = this.#create(id, decodeOpen(payload), false);
    this.#openings.set(id, { stream, bytes: frame(OPEN, id, payload) });
    this.#wake();
    return stream;
  }

  onStream(listener: (stream: Stream) => void): () => void {
    if (this.#onStream) throw new Error("A session allows one stream listener.");
    this.#onStream = listener;
    for (const stream of this.#unclaimed) {
      this.#unclaimed.delete(stream);
      listener(stream);
    }
    return () => {
      if (this.#onStream === listener) this.#onStream = undefined;
    };
  }

  close(reason?: Error): void {
    this.#inbox.close(reason);
  }

  #create(id: number, options: StreamOptions, opened: boolean) {
    const stream = new MuxStream(
      id,
      options,
      {
        wake: () => this.#wake(),
        enqueue: (bytes) => {
          if (this.#control.length >= MAX_STREAMS * 4) {
            this.close(new Error("Excessive stream control frames."));
            return;
          }
          this.#control.push(bytes);
          this.#wake();
        },
        remove: (stream) => {
          this.#streams.delete(id);
          this.#openings.delete(id);
          this.#unclaimed.delete(stream);
        },
        reserve: (bytes) => {
          if (this.#bufferedBytes + bytes > MAX_BUFFERED_BYTES)
            throw new Error("Session message buffer limit exceeded.");
          this.#bufferedBytes += bytes;
        },
        release: (bytes) => {
          this.#bufferedBytes -= bytes;
        },
      },
      opened,
      this.#maxIncomingMessageBytes?.(options),
    );
    this.#streams.set(id, stream);
    return stream;
  }

  #wake() {
    if (this.#pumping || this.#failure || this.#inbox.failure) return;
    this.#pumping = true;
    void this.#pump().catch((error) => {
      // A write that the closed peer refuses must not drop the frames it sent before.
      if (!this.#inbox.failure) this.#inbox.close(error);
    });
  }

  async #pump() {
    try {
      while (this.#hasWork()) {
        await this.#inbox.writable();
        if (this.#failure) return;
        if (this.#transport.rotateIfDue && (await this.#transport.rotateIfDue())) continue;
        await this.#send();
      }
    } finally {
      this.#pumping = false;
    }
  }

  #hasWork() {
    if (this.#failure) return false;
    if (this.#sendAck || this.#control.length || this.#openings.size) return true;
    return this.#selectStream() !== undefined;
  }

  async #send() {
    if (this.#sendAck) {
      this.#sendAck = false;
      await this.#transport.send(Uint8Array.of(AUTH_ACK));
      this.#markAuthenticated();
      return;
    }
    const control = this.#control.shift();
    if (control) {
      await this.#transport.send(control);
      return;
    }
    const opening = this.#openings.values().next().value;
    if (opening) {
      this.#openings.delete(opening.stream.id);
      opening.stream.openSent();
      await this.#transport.send(opening.bytes);
      return;
    }
    const stream = this.#selectStream();
    if (!stream) return;
    // Move it behind peers at the same priority for the next scheduling turn.
    this.#streams.delete(stream.id);
    this.#streams.set(stream.id, stream);
    const item = stream.takeFrame(Math.min(this.#transport.frameSize, SCHEDULING_QUANTUM));
    await this.#transport.send(item.bytes);
    item.sent();
  }

  #selectStream() {
    let chosen: MuxStream | undefined;
    let rank = Infinity;
    for (const stream of this.#streams.values()) {
      const priority = prioritize(stream.priority);
      if (priority < rank && stream.ready) {
        chosen = stream;
        rank = priority;
      }
    }
    return chosen;
  }

  async #receive() {
    for (;;) {
      const bytes = await this.#transport.next();
      if (this.#pendingAuth) {
        if (bytes.length !== 1 || bytes[0] !== AUTH_ACK)
          throw new Error("Expected secure channel authentication acknowledgement.");
        this.#pendingAuth = false;
        this.#markAuthenticated();
        continue;
      }
      this.#dispatch(bytes);
    }
  }

  #markAuthenticated() {
    clearTimeout(this.#authTimer);
    this.#ack.resolve(undefined);
  }

  #dispatch(bytes: Bytes) {
    const type = bytes[0];
    if (
      bytes.length < MUX_HEADER ||
      (type !== OPEN && type !== DATA && type !== CREDIT && type !== CLOSE && type !== RESET)
    ) {
      throw new Error("Invalid mux frame.");
    }
    const id = view(bytes).getUint32(1);
    if (id === 0) throw new Error("Invalid stream ID.");
    const payload = bytes.subarray(MUX_HEADER);
    const fromRemote = id % 2 === this.#remoteParity;
    if (type === OPEN) {
      if (!fromRemote || id <= this.#latestRemoteId || this.#streams.size >= MAX_STREAMS) {
        throw new Error("Invalid or excessive peer stream IDs.");
      }
      this.#latestRemoteId = id;
      const stream = this.#create(id, decodeOpen(payload), true);
      if (this.#onStream) this.#onStream(stream);
      else this.#unclaimed.add(stream);
      return;
    }
    const stream = this.#streams.get(id);
    if (stream) stream.receive(type, payload);
    else if (fromRemote ? id > this.#latestRemoteId : id >= this.#nextId) {
      throw new Error("Frame references an unopened stream.");
    }
    // An in-flight frame may arrive after we reset its stream.
  }

  #finish(error: Error) {
    this.#failure = error;
    clearTimeout(this.#authTimer);
    this.#ack.reject(error);
    for (const stream of this.#streams.values()) stream.abort(error);
    this.#openings.clear();
    this.#control = [];
  }
}
