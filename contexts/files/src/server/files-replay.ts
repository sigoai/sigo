import { randomUUID } from "node:crypto";

import {
  decodeFilesFrame,
  encodeFilesFrame,
  type FilesChangesWatchRequest,
  type FilesWatchRequest,
  type FilesResponseHeader,
} from "../contract.ts";
import type { FilesChannelSession, FilesChannelTransport } from "./files-channel-session.ts";

const RETAIN_MS = 30_000;
const MAX_STREAMS = 128;
const MAX_EVENTS = 64;
const MAX_BYTES = 256 * 1024;

export type FilesSubscription = FilesWatchRequest | FilesChangesWatchRequest;
type Control =
  | { id: 0; op: "open_files"; root: string; paths: readonly string[] }
  | { id: 0; op: "visibility"; visible: boolean };
type Event = Extract<FilesResponseHeader, { op: "watch.event" | "changes.event" }>;
type Ack = Extract<FilesResponseHeader, { op: "watch.ok" | "changes.watch.ok" | "error" }>;
type Sink = (header: Event | Ack) => number;

export interface FilesReplaySubscription {
  readonly op: FilesSubscription["op"];
  readonly root: string;
  setControl(control: Control): void;
  release(retain: boolean): void;
}

/** Retains the original producer and its existing event sequence across transport reconnects. */
export class FilesReplayStreams {
  readonly #streams = new Map<string, FileWatchReplay>();

  open(
    scope: string,
    request: FilesSubscription,
    sink: Sink,
    open: (transport: FilesChannelTransport) => FilesChannelSession,
  ): FilesReplaySubscription {
    const cursor = request.resume?.cursor;
    const previous =
      cursor && this.#streams.get("generation" in cursor ? cursor.generation : cursor.id);
    if (cursor && previous?.canResume(scope, request, cursor.seq))
      return previous.attach(request.id, cursor.seq, sink, request.resume?.topic === true);
    if (cursor && previous?.detached && previous.matches(scope, request)) previous.close();

    if (this.#streams.size >= MAX_STREAMS) {
      for (const stream of this.#streams.values()) {
        if (stream.detached) {
          stream.close();
          break;
        }
      }
    }
    const stream = new FileWatchReplay(scope, request, (id) => this.#streams.delete(id));
    if (this.#streams.size < MAX_STREAMS) this.#streams.set(stream.id, stream);
    const subscription = stream.attach(request.id, undefined, sink, request.resume?.topic === true);
    stream.start(open);
    return {
      ...subscription,
      release: (retain) => subscription.release(retain && this.#streams.has(stream.id)),
    };
  }

  closeAll(): void {
    for (const stream of this.#streams.values()) stream.close();
  }
}

class FileWatchReplay {
  readonly id = randomUUID();
  readonly #scope: string;
  readonly #request: FilesSubscription;
  readonly #drop: (id: string) => void;
  readonly #events: { event: Event; bytes: number }[] = [];
  #bytes = 0;
  #seq = 0;
  #ack: Ack | undefined;
  #session: FilesChannelSession | undefined;
  #sink: Sink | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(scope: string, request: FilesSubscription, drop: (id: string) => void) {
    this.#scope = scope;
    this.#request = request;
    this.#drop = drop;
  }

  get detached() {
    return !this.#sink;
  }

  matches(scope: string, request: FilesSubscription) {
    return (
      scope === this.#scope &&
      request.root === this.#request.root &&
      request.op === this.#request.op
    );
  }

  canResume(scope: string, request: FilesSubscription, seq: number) {
    return (
      this.detached &&
      this.matches(scope, request) &&
      !!this.#ack &&
      this.#ack.op !== "error" &&
      seq <= this.#seq &&
      seq >= (this.#events[0]?.event.seq ?? this.#seq + 1) - 1
    );
  }

  attach(id: number, seq: number | undefined, sink: Sink, topic: boolean): FilesReplaySubscription {
    clearTimeout(this.#timer);
    const attached: Sink = (header) => {
      if (header.op === "watch.ok" || header.op === "changes.watch.ok")
        return sink({
          ...header,
          id,
          resume: topic
            ? { generation: this.id, through: this.#seq, resumed: seq !== undefined }
            : { id: this.id, resumed: seq !== undefined },
        });
      return sink({ ...header, id });
    };
    this.#sink = attached;
    if (this.#ack) attached(this.#ack);
    if (seq !== undefined)
      for (const { event } of this.#events) if (event.seq > seq) attached(event);
    return {
      op: this.#request.op,
      root: this.#request.root,
      setControl: (control) => this.#session?.receive(encodeFilesFrame(control)),
      release: (retain) => {
        if (this.#sink !== attached) return;
        this.#sink = undefined;
        if (!retain || this.#ack?.op === "error") this.close();
        else this.#timer = setTimeout(() => this.close(), RETAIN_MS).unref();
      },
    };
  }

  start(open: (transport: FilesChannelTransport) => FilesChannelSession) {
    this.#session = open({
      send: (bytes) => {
        const { header } = decodeFilesFrame(bytes, "down");
        if (header.op === "watch.ok" || header.op === "changes.watch.ok" || header.op === "error")
          this.#ack = header;
        else if (header.op === "watch.event" || header.op === "changes.event")
          this.#record(header, bytes.byteLength);
        else return 0;
        this.#sink?.(header);
        // Detached retention is bounded by the journal; the outer connection enforces its own backpressure.
        return 0;
      },
      drained: () => Promise.resolve(),
      close: () => this.close(),
    });
    const { op, root } = this.#request;
    this.#session.receive(encodeFilesFrame({ id: 1, op, root }));
  }

  #record(event: Event, bytes: number) {
    this.#seq = event.seq;
    this.#bytes += bytes;
    this.#events.push({ event, bytes });
    while (this.#bytes > MAX_BYTES || this.#events.length > MAX_EVENTS)
      this.#bytes -= this.#events.shift()?.bytes ?? 0;
  }

  close() {
    clearTimeout(this.#timer);
    this.#drop(this.id);
    this.#session?.close();
    this.#session = undefined;
    this.#sink = undefined;
  }
}
