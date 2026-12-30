import type { Session, Stream, StreamOptions } from "@sigo/secure-channel";

import type { Entry } from "./channel-manager-state.ts";
import { pingChannelSession } from "./channel-ping.ts";

interface ChannelOperations {
  ping: (environmentId: string, signal?: AbortSignal) => Promise<void>;
  openRawStream: (
    environmentId: string,
    options: StreamOptions,
    signal?: AbortSignal,
  ) => Promise<Stream>;
}

/** A caller can leave a shared attempt, and retiring the attempt releases every caller. */
export async function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort: (() => void) | undefined;
  const canceled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([work, canceled]);
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
  }
}

export function createChannelOperations(
  entry: (environmentId: string) => Entry,
  start: (target: Entry) => Promise<Session>,
  retainOperation: (target: Entry) => () => void,
): ChannelOperations {
  function activeSession(target: Entry, signal?: AbortSignal): Promise<Session> {
    const ready = start(target);
    return signal ? untilAborted(ready, signal) : ready;
  }

  async function ping(environmentId: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const target = entry(environmentId);
    const release = retainOperation(target);
    try {
      const session = await activeSession(target, signal);
      signal?.throwIfAborted();
      await pingChannelSession(session, signal);
    } finally {
      release();
    }
  }

  async function openRawStream(
    environmentId: string,
    options: StreamOptions,
    signal?: AbortSignal,
  ): Promise<Stream> {
    signal?.throwIfAborted();
    const target = entry(environmentId);
    const release = retainOperation(target);
    try {
      const session = await activeSession(target, signal);
      signal?.throwIfAborted();
      const stream = session.openStream(options);
      const cancel = () => stream.reset();
      signal?.addEventListener("abort", cancel, { once: true });
      void stream.finished.then(() => {
        signal?.removeEventListener("abort", cancel);
        release();
      });
      return stream;
    } catch (error) {
      release();
      throw error;
    }
  }

  return { ping, openRawStream };
}
