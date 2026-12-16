import type { Session, Stream, StreamOptions } from "@sigo/secure-channel";

import type {
  ChannelManagerOptions,
  ChannelRequestOptions,
  Entry,
  ProtoStreamOpen,
} from "./channel-manager-state.ts";
import { openChannelStream, readChannelStream, type ChannelRead } from "./channel-stream.ts";

interface ChannelOperations {
  openOperation: (
    environmentId: string,
    path: string,
    options: Omit<StreamOptions, "metadata">,
    input: Parameters<typeof openChannelStream>[3],
    signal?: AbortSignal,
    beforeSend?: () => void,
  ) => Promise<Stream>;
  openRequest: (
    environmentId: string,
    path: string,
    body: unknown,
    options?: ChannelRequestOptions,
  ) => Promise<ChannelRead>;
  openUpgrade: (
    environmentId: string,
    path: string,
    options: Omit<StreamOptions, "metadata">,
    signal?: AbortSignal,
  ) => Promise<ProtoStreamOpen>;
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
  openProtoRequest?: ChannelManagerOptions["openProtoRequest"],
  openProtoStream?: ChannelManagerOptions["openProtoStream"],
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

  async function openOperation(
    environmentId: string,
    path: string,
    options: Omit<StreamOptions, "metadata">,
    input: Parameters<typeof openChannelStream>[3],
    signal?: AbortSignal,
    beforeSend?: () => void,
  ) {
    signal?.throwIfAborted();
    const target = entry(environmentId);
    const release = retainOperation(target);
    try {
      const session = await activeSession(target, signal);
      signal?.throwIfAborted();
      beforeSend?.();
      const stream = await openChannelStream(session, path, options, input, signal);
      void stream.finished.then(release);
      return stream;
    } catch (error) {
      release();
      throw error;
    }
  }

  async function openRequest(
    environmentId: string,
    path: string,
    body: unknown,
    options: ChannelRequestOptions = {},
  ): Promise<ChannelRead> {
    if (openProtoRequest) {
      options.signal?.throwIfAborted();
      const target = entry(environmentId);
      const release = retainOperation(target);
      let protoPromise: Promise<ChannelRead> | undefined;
      try {
        const session = await activeSession(target, options.signal);
        options.signal?.throwIfAborted();
        protoPromise = openProtoRequest(session, path, body, options);
        if (protoPromise) {
          options.beforeSend?.();
          const response = await protoPromise;
          return {
            head: response.head,
            body: {
              async *[Symbol.asyncIterator]() {
                try {
                  yield* response.body;
                } finally {
                  release();
                }
              },
            },
          };
        }
      } catch (error) {
        release();
        throw error;
      }
      // Route was not handled by proto interceptor (for example `/api/channel/ping`): release
      // this outer retain and fall through to standard channel stream dispatch.
      release();
    }
    const stream = await openOperation(
      environmentId,
      path,
      {
        priority: options.priority ?? "control",
        ...(options.compressible !== undefined && { compressible: options.compressible }),
      },
      { method: "POST", body },
      options.signal,
      () => options.beforeSend?.(),
    );
    try {
      const response = await readChannelStream(stream);
      return {
        head: response.head,
        body: {
          async *[Symbol.asyncIterator]() {
            try {
              yield* response.body;
            } finally {
              stream.reset();
            }
          },
        },
      };
    } catch (error) {
      stream.reset();
      throw error;
    }
  }

  async function openUpgrade(
    environmentId: string,
    path: string,
    options: Omit<StreamOptions, "metadata">,
    signal?: AbortSignal,
  ): Promise<ProtoStreamOpen> {
    if (openProtoStream) {
      signal?.throwIfAborted();
      const target = entry(environmentId);
      const release = retainOperation(target);
      try {
        const session = await activeSession(target, signal);
        signal?.throwIfAborted();
        const protoPromise = openProtoStream(session, path, options, signal);
        if (protoPromise) {
          const result = await protoPromise;
          void result.stream.finished.then(release);
          return result;
        }
      } catch (error) {
        release();
        throw error;
      }
      release();
    }
    const stream = await openOperation(environmentId, path, options, { method: "UPGRADE" }, signal);
    try {
      const opened = await readChannelStream(stream);
      return { stream, opened };
    } catch (error) {
      stream.reset();
      throw error;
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

  return { openOperation, openRequest, openUpgrade, openRawStream };
}
