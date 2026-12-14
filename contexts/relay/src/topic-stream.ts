import { z } from "zod";

import { applyTopicPatch } from "./topic-patch.ts";
import {
  topicCursorSchema,
  type ChannelTopic,
  type TopicCursor,
  type TopicState,
} from "./topic.ts";

const MAX_FRAME_BYTES = 4 * 1024 * 1024;

const topicFrame = z.discriminatedUnion("kind", [
  z.looseObject({ kind: z.literal("snapshot"), cursor: topicCursorSchema }),
  z.object({
    kind: z.literal("changes"),
    from: topicCursorSchema,
    cursor: topicCursorSchema,
    changes: z.unknown(),
  }),
  z.object({ kind: z.literal("caught-up"), cursor: topicCursorSchema }),
]);

type TopicFrame =
  | ({ kind: "snapshot"; cursor: TopicCursor } & Record<string, unknown>)
  | { kind: "changes"; from: TopicCursor; cursor: TopicCursor; changes: unknown }
  | { kind: "caught-up"; cursor: TopicCursor };

export function parseTopicFrame(input: unknown): TopicFrame {
  return topicFrame.parse(input);
}

export function sameTopicCursor(a: TopicCursor | undefined, b: TopicCursor): boolean {
  return a?.generation === b.generation && a.seq === b.seq;
}

export async function* readTopicFrames(
  chunks: AsyncIterable<Uint8Array>,
  maxFrameBytes: number = MAX_FRAME_BYTES,
): AsyncGenerator<TopicFrame> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "";
  let bytes = 0;
  for await (const chunk of chunks) {
    for (let start = 0; start < chunk.length;) {
      const newline = chunk.indexOf(10, start);
      const end = newline === -1 ? chunk.length : newline;
      bytes += end - start;
      if (bytes > maxFrameBytes) throw new Error("Topic publication exceeds the frame limit.");
      pending += decoder.decode(chunk.subarray(start, end), { stream: newline === -1 });
      if (newline === -1) break;
      yield topicFrame.parse(JSON.parse(pending));
      pending = "";
      bytes = 0;
      start = end + 1;
    }
  }
  if (bytes || decoder.decode()) throw new Error("Incomplete topic publication.");
}

export class TopicUnavailable extends Error {}

/** Owns the value and matching cursor of one subscription across transport attempts. */
export class TopicReader<Value> {
  #current?: { cursor: TopicCursor; value: Value };
  #seed?: { cursor: TopicCursor; value: unknown };
  #attempt = 0;

  get cursor(): TopicCursor | undefined {
    return this.#current?.cursor;
  }

  /** A manager reconnect must start from the same wire value that its patches address. */
  get seed(): { cursor: TopicCursor; value: unknown } | undefined {
    return this.#seed;
  }

  async *readStates(
    states: AsyncIterable<TopicState<unknown>>,
    decode: (value: unknown) => Value,
    signal: AbortSignal,
    endOnInterruption = false,
  ): AsyncGenerator<Value> {
    const attempt = ++this.#attempt;
    let live = false;
    for await (const state of states) {
      if (signal.aborted || attempt !== this.#attempt) return;
      if (!state.live || !state.cursor || state.value === undefined) {
        if (endOnInterruption && state.unavailable) throw new TopicUnavailable();
        if (live && endOnInterruption) throw new Error("Topic subscription disconnected.");
        continue;
      }
      live = true;
      const value = decode(state.value);
      this.#current = { cursor: state.cursor, value };
      this.#seed = { cursor: state.cursor, value: state.value };
      yield value;
    }
  }

  async *read(
    open: (request: { subscription: true; cursor?: TopicCursor }) => AsyncIterable<Uint8Array>,
    decode: {
      snapshot(frame: Record<string, unknown>): Value;
      changes(before: Value, changes: unknown): Value;
    },
    signal: AbortSignal,
    seed?: { cursor: TopicCursor; value: unknown },
  ): AsyncGenerator<Value> {
    const attempt = ++this.#attempt;
    let opening = true;
    let staged =
      this.#current ??
      (seed && {
        cursor: seed.cursor,
        value: decode.snapshot({ value: seed.value }),
      });
    const cursor = staged?.cursor;
    const request = { subscription: true as const, ...(cursor && { cursor }) };
    for await (const frame of readTopicFrames(open(request))) {
      if (signal.aborted || attempt !== this.#attempt) return;
      switch (frame.kind) {
        case "snapshot": {
          if (
            staged?.cursor.generation === frame.cursor.generation &&
            staged.cursor.seq >= frame.cursor.seq
          )
            continue;
          staged = { cursor: frame.cursor, value: decode.snapshot(frame) };
          break;
        }
        case "changes": {
          if (
            staged?.cursor.generation === frame.cursor.generation &&
            staged.cursor.seq >= frame.cursor.seq
          )
            continue;
          if (
            !staged ||
            !sameTopicCursor(staged.cursor, frame.from) ||
            frame.from.generation !== frame.cursor.generation
          )
            throw new Error("Topic changes do not match the applied cursor.");
          staged = { cursor: frame.cursor, value: decode.changes(staged.value, frame.changes) };
          break;
        }
        case "caught-up":
          if (!staged || !sameTopicCursor(staged.cursor, frame.cursor))
            throw new Error("Topic catch-up does not match the applied cursor.");
          opening = false;
          break;
      }
      if (!opening && staged) {
        this.#current = staged;
        yield staged.value;
      }
    }
  }
}

export async function* topicBody(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) return;
      yield next.value;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** The snapshot/delta feeds share one decoder and key convention over the channel manager. */
export function valueTopic(
  path: string,
  parameters: Readonly<Record<string, unknown>> = {},
): ChannelTopic<unknown> {
  return {
    path,
    key: JSON.stringify([path, parameters]),
    request: (cursor) => ({ ...parameters, subscription: true, cursor }),
    parse(raw) {
      const frame = parseTopicFrame(raw);
      if (frame.kind === "caught-up") return frame;
      if (frame.kind === "snapshot") {
        if (frame.value === undefined) throw new Error("Missing topic snapshot value.");
        return { ...frame, apply: () => frame.value };
      }
      return { ...frame, apply: (before) => applyTopicPatch(before, frame.changes) };
    },
  };
}

/** Expose the latest committed topic state from a push subscriber to an async consumer. */
export async function* topicUpdates(
  follow: (
    push: (state: TopicState<unknown>) => void,
    fail: (error: unknown) => void,
  ) => () => void,
  signal: AbortSignal,
): AsyncGenerator<TopicState<unknown>> {
  let next: TopicState<unknown> | undefined;
  let error: unknown;
  let wake: (() => void) | undefined;
  function notify() {
    wake?.();
  }
  const stop = follow(
    (state) => {
      next = state;
      notify();
    },
    (reason) => {
      error = reason;
      notify();
    },
  );
  signal.addEventListener("abort", notify, { once: true });
  try {
    while (!signal.aborted) {
      if (error) throw error;
      if (!next) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = undefined;
        continue;
      }
      const delivered = next;
      next = undefined;
      yield delivered;
    }
  } finally {
    signal.removeEventListener("abort", notify);
    stop();
  }
}
