import type { TopicCursor, TopicState } from "./topic.ts";

export function sameTopicCursor(a: TopicCursor | undefined, b: TopicCursor): boolean {
  return a?.generation === b.generation && a.seq === b.seq;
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
