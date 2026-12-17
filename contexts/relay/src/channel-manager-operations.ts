import type { Session, Stream, StreamOptions } from "@sigo/secure-channel";

import type { Entry } from "./channel-manager-state.ts";
import { openChannelStream, readChannelStream } from "./channel-stream.ts";
import { CHANNEL_PING_PATH } from "./contract.ts";

interface ChannelOperations {
  ping: (environmentId: string, signal?: AbortSignal) => Promise<void>;
  openRawStream: (
    environmentId: string,
    options: StreamOptions,
    signal?: AbortSignal,
  ) => Promise<Stream>;
}

export function createChannelOperations(
  entry: (environmentId: string) => Entry,
  start: (target: Entry) => Promise<Session>,
  retainOperation: (target: Entry) => () => void,
): ChannelOperations {
  async function activeSession(target: Entry, signal?: AbortSignal): Promise<Session> {
    signal?.throwIfAborted();
    const ready = start(target);
    if (!signal) return ready;
    let abort: (() => void) | undefined;
    const canceled = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
    });
    try {
      return await Promise.race([ready, canceled]);
    } finally {
      if (abort) signal.removeEventListener("abort", abort);
    }
  }

  async function ping(environmentId: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const target = entry(environmentId);
    const release = retainOperation(target);
    let stream: Stream | undefined;
    try {
      const session = await activeSession(target, signal);
      signal?.throwIfAborted();
      stream = await openChannelStream(
        session,
        CHANNEL_PING_PATH,
        { priority: "control" },
        { method: "POST", body: {} },
        signal,
      );
      const { head } = await readChannelStream(stream);
      if (head.status !== 204) throw new Error("Secure channel ping refused.");
    } finally {
      stream?.reset();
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
