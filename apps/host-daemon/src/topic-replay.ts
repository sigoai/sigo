import { randomUUID } from "node:crypto";

import type { TopicCursor } from "@sigo/relay/contract";

const HISTORY_COUNT = 64;
const HISTORY_BYTES = 2 * 1024 * 1024;
const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const encoder = new TextEncoder();

interface Checkpoint<Value> {
  readonly cursor: TopicCursor;
  readonly value: Value;
  readonly fingerprint: string;
  readonly bytes: number;
}

/** Bounded snapshots for one projection. Changes are calculated against the exact cursor. */
interface TopicSource<Value> {
  open(signal: AbortSignal): AsyncIterable<Value>;
}

interface Publisher<Value> {
  readonly controller: AbortController;
  latest?: Checkpoint<Value>;
  ended: boolean;
  error?: unknown;
  subscribers: number;
  readonly waiters: Set<() => void>;
}

/** One publisher per topic orders source reads and shares bounded history between subscribers. */
export class TopicReplay<Value> {
  readonly #generation = randomUUID();
  readonly #history: Checkpoint<Value>[] = [];
  #seq = 0;
  #bytes = 0;
  #current?: Checkpoint<Value>;
  #publisher: Publisher<Value> | undefined;

  get active(): boolean {
    return this.#publisher !== undefined;
  }

  find(cursor: TopicCursor | undefined): Checkpoint<Value> | undefined {
    return cursor?.generation === this.#generation
      ? this.#history.find((entry) => entry.cursor.seq === cursor.seq)
      : undefined;
  }

  #checkpoint(value: Value): Checkpoint<Value> {
    const fingerprint = JSON.stringify(value);
    if (this.#current?.fingerprint === fingerprint) return this.#current;

    const cursor = { generation: this.#generation, seq: ++this.#seq };
    const bytes = Buffer.byteLength(fingerprint);
    const entry = { cursor, value, fingerprint, bytes };
    if (bytes <= HISTORY_BYTES) {
      this.#history.push(entry);
      this.#bytes += bytes;
      while (this.#bytes > HISTORY_BYTES || this.#history.length > HISTORY_COUNT)
        this.#bytes -= this.#history.shift()!.bytes;
    }
    return entry;
  }

  async #publish(publisher: Publisher<Value>, source: TopicSource<Value>): Promise<void> {
    const signal = publisher.controller.signal;
    try {
      for await (const value of source.open(signal)) {
        if (signal.aborted) return;
        this.#current = this.#checkpoint(value);
        publisher.latest = this.#current;
        for (const wake of publisher.waiters) wake();
      }
    } catch (error) {
      publisher.error = error;
    } finally {
      publisher.ended = true;
      if (this.#publisher === publisher) this.#publisher = undefined;
      for (const wake of publisher.waiters) wake();
    }
  }

  async *subscribe(
    source: TopicSource<Value>,
    signal: AbortSignal,
  ): AsyncGenerator<Checkpoint<Value>> {
    if (signal.aborted) return;
    let publisher = this.#publisher;
    if (!publisher) {
      publisher = {
        controller: new AbortController(),
        ended: false,
        subscribers: 0,
        waiters: new Set(),
      };
      this.#publisher = publisher;
      void this.#publish(publisher, source);
    }
    publisher.subscribers++;
    let seen: Checkpoint<Value> | undefined;
    try {
      while (!signal.aborted) {
        if (publisher.error !== undefined) throw publisher.error;
        if (publisher.latest && publisher.latest !== seen) {
          seen = publisher.latest;
          yield seen;
          continue;
        }
        if (publisher.ended) return;
        const attached = publisher;
        await new Promise<void>((resolve) => {
          function wake() {
            attached.waiters.delete(wake);
            signal.removeEventListener("abort", wake);
            resolve();
          }
          attached.waiters.add(wake);
          signal.addEventListener("abort", wake, { once: true });
        });
      }
    } finally {
      if (--publisher.subscribers === 0 && this.#publisher === publisher) {
        this.#publisher = undefined;
        publisher.controller.abort();
      }
    }
  }
}

/** Bound replay across request-parameterized topics as well as within a topic. */
export class TopicReplays<Value> {
  readonly #topics = new Map<string, TopicReplay<Value>>();

  for(key: string): TopicReplay<Value> | undefined {
    let history = this.#topics.get(key);
    if (history) this.#topics.delete(key);
    else {
      if (this.#topics.size >= 32) {
        for (const [inactiveKey, candidate] of this.#topics) {
          if (candidate.active) continue;
          this.#topics.delete(inactiveKey);
          break;
        }
      }
      if (this.#topics.size >= 32) return undefined;
      history = new TopicReplay<Value>();
    }
    this.#topics.set(key, history);
    return history;
  }
}

interface TopicAccess {
  active(): boolean;
  watch(controller: AbortController): () => void;
}

/** Stop reading the source at stream backpressure and emit the opening cut before reading ahead. */
export function streamTopic<Value>(options: {
  source: TopicSource<Value>;
  replay: TopicReplay<Value>;
  cursor?: TopicCursor | undefined;
  signal?: AbortSignal | undefined;
  access: TopicAccess;
  snapshot(value: Value): object;
  diff(before: Value, after: Value): object | undefined;
}): Response {
  const lifetime = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([lifetime.signal, options.signal])
    : lifetime.signal;
  const unwatch = options.access.watch(lifetime);
  const values = options.replay.subscribe(options.source, signal);
  let previous = options.replay.find(options.cursor);
  let opening = true;
  let open = true;

  function release() {
    if (!open) return;
    open = false;
    lifetime.abort();
    unwatch();
    signal.removeEventListener("abort", abort);
    void values.return(undefined).catch(() => undefined);
  }

  let controller: ReadableStreamDefaultController<Uint8Array>;
  function abort() {
    if (!open) return;
    release();
    controller.close();
  }

  const body = new ReadableStream<Uint8Array>({
    start(sink) {
      controller = sink;
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
    },
    async pull(sink) {
      try {
        while (true) {
          const item = await values.next();
          if (!open) return;
          if (item.done || !options.access.active()) return abort();
          const next = item.value;
          const write = (frame: object) => {
            const bytes = encoder.encode(JSON.stringify(frame) + "\n");
            if (bytes.length > MAX_FRAME_BYTES)
              throw new Error("Topic publication exceeds the frame limit.");
            sink.enqueue(bytes);
          };
          if (next !== previous) {
            const changes = previous && options.diff(previous.value, next.value);
            if (previous && changes !== undefined)
              write({ kind: "changes", from: previous.cursor, cursor: next.cursor, changes });
            else write({ kind: "snapshot", cursor: next.cursor, ...options.snapshot(next.value) });
          }
          const wrote = opening || next !== previous;
          if (opening) write({ kind: "caught-up", cursor: next.cursor });
          opening = false;
          previous = next;
          if (wrote) return;
        }
      } catch (error) {
        if (!open) return;
        release();
        sink.error(error);
      }
    },
    cancel: release,
  });
  return new Response(body, {
    headers: {
      "Content-Type": "application/x-ndjson",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}

/** Subscribe before the first read and coalesce invalidations that occur while it is pending. */
export async function* readOnChange<Value>(
  signal: AbortSignal,
  read: () => Promise<Value>,
  subscribe: (notify: () => void) => () => void,
): AsyncGenerator<Value> {
  let changed = true;
  let wake: (() => void) | undefined;
  function notify() {
    changed = true;
    wake?.();
  }
  const unsubscribe = subscribe(notify);
  signal.addEventListener("abort", notify);
  try {
    while (!signal.aborted) {
      if (changed) {
        changed = false;
        yield await read();
      } else {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = undefined;
      }
    }
  } finally {
    signal.removeEventListener("abort", notify);
    unsubscribe();
  }
}
