import type { Message } from "@bufbuild/protobuf";
import type { Session, Stream, StreamPriority } from "@sigo/secure-channel";

import { encodeProto } from "./codec.ts";
import { DaemonRpcError } from "./errors.ts";
import { decodeOpenHeader, decodeResponseFrame, encodeOpenHeader } from "./framing.ts";
import { StatusCode, type OpenHeader } from "./gen/index.ts";
import type { MessageInit, ProtoMethodSpec } from "./schema-types.ts";

export interface RpcCallOptions {
  readonly signal?: AbortSignal;
  readonly deadlineMs?: number;
  readonly traceId?: string;
  readonly priority?: StreamPriority;
  readonly compressible?: boolean;
}

export interface ServerStreamContext {
  readonly streamId: number;
  readonly header: OpenHeader;
  readonly signal: AbortSignal;
}

export type ServerStreamHandler<O extends Message> = (
  messages: AsyncIterable<O>,
  context: ServerStreamContext,
) => void | Promise<void>;

export interface DaemonRpcClient {
  unary<I extends Message, O extends Message>(
    method: ProtoMethodSpec<I, O, "unary">,
    input: MessageInit<I> | I,
    options?: RpcCallOptions,
  ): Promise<O>;
  serverStream<I extends Message, O extends Message>(
    method: ProtoMethodSpec<I, O, "server_streaming">,
    input: MessageInit<I> | I,
    options?: RpcCallOptions,
  ): AsyncIterable<O>;
  clientStream<I extends Message, O extends Message>(
    method: ProtoMethodSpec<I, O, "client_streaming">,
    inputs: AsyncIterable<MessageInit<I> | I> | Iterable<MessageInit<I> | I>,
    options?: RpcCallOptions,
  ): Promise<O>;
  bidiStream<I extends Message, O extends Message>(
    method: ProtoMethodSpec<I, O, "bidi_streaming">,
    inputs: AsyncIterable<MessageInit<I> | I> | Iterable<MessageInit<I> | I>,
    options?: RpcCallOptions,
  ): AsyncIterable<O>;
  onServerStream<I extends Message, O extends Message>(
    method: ProtoMethodSpec<I, O, "server_streaming">,
    handler: ServerStreamHandler<O>,
  ): () => void;
  dispose(): void;
}

export interface DaemonRpcClientOptions {
  readonly defaultPriority?: StreamPriority;
  readonly acceptServerStreams?: boolean;
}

function attachAbortReset(
  stream: Stream,
  signal: AbortSignal | undefined,
  deadlineMs: number | undefined,
): { readonly active: AbortSignal | undefined; readonly cleanup: () => void } {
  const signals: AbortSignal[] = [];
  if (signal) signals.push(signal);
  if (deadlineMs !== undefined && deadlineMs > 0) {
    signals.push(AbortSignal.timeout(deadlineMs));
  }
  if (signals.length === 0) return { active: undefined, cleanup: () => {} };
  const active = signals.length === 1 ? signals[0]! : AbortSignal.any(signals);
  const onAbort = () => stream.reset();
  if (active.aborted) {
    stream.reset();
    return { active, cleanup: () => {} };
  }
  active.addEventListener("abort", onAbort, { once: true });
  return {
    active,
    cleanup: () => {
      active.removeEventListener("abort", onAbort);
    },
  };
}

async function* readResponseStream<O extends Message>(
  stream: Stream,
  method: ProtoMethodSpec<Message, O>,
  active: AbortSignal | undefined,
): AsyncGenerator<O, void, undefined> {
  let sawTrailer = false;
  try {
    for await (const raw of stream.messages) {
      const frame = decodeResponseFrame(method.output, raw);
      if (frame.kind === "message") {
        if (sawTrailer) {
          throw new DaemonRpcError(
            StatusCode.INTERNAL,
            "",
            "Received message frame after RPC trailer.",
          );
        }
        yield frame.value;
      } else {
        sawTrailer = true;
        if (frame.trailer.status !== StatusCode.OK) {
          throw DaemonRpcError.fromTrailer(frame.trailer);
        }
      }
    }
  } catch (error) {
    if (active?.aborted) throw active.reason;
    throw error;
  }
  if (active?.aborted) throw active.reason;
  if (!sawTrailer) {
    throw new DaemonRpcError(StatusCode.INTERNAL, "", "RPC stream closed without a trailer.");
  }
}

async function readSingleResponse<O extends Message>(
  stream: Stream,
  method: ProtoMethodSpec<Message, O>,
  active: AbortSignal | undefined,
): Promise<O> {
  let result: O | undefined;
  for await (const item of readResponseStream(stream, method, active)) {
    if (result !== undefined) {
      stream.reset();
      throw new DaemonRpcError(
        StatusCode.INTERNAL,
        "",
        `Expected a single response message for ${method.path}.`,
      );
    }
    result = item;
  }
  if (result === undefined) {
    throw new DaemonRpcError(
      StatusCode.INTERNAL,
      "",
      `RPC ${method.path} completed without a response message.`,
    );
  }
  return result;
}

export function createDaemonRpcClient(
  session: Session,
  clientOptions: DaemonRpcClientOptions = {},
): DaemonRpcClient {
  const defaultPriority = clientOptions.defaultPriority ?? "control";
  const serverHandlers = new Map<
    string,
    {
      method: ProtoMethodSpec;
      handler: ServerStreamHandler<Message>;
    }
  >();
  const pendingServerStreams = new Map<string, { stream: Stream; header: OpenHeader }[]>();

  function dispatchServerStream(stream: Stream, header: OpenHeader): void {
    const entry = serverHandlers.get(header.method);
    if (!entry) {
      const queue = pendingServerStreams.get(header.method) ?? [];
      queue.push({ stream, header });
      pendingServerStreams.set(header.method, queue);
      return;
    }
    const messages = readResponseStream(stream, entry.method, undefined);
    void Promise.resolve(
      entry.handler(messages, {
        streamId: stream.id,
        header,
        signal: stream.signal,
      }),
    ).catch(() => {
      stream.reset();
    });
  }

  let offStream: (() => void) | undefined;
  if (clientOptions.acceptServerStreams !== false) {
    offStream = session.onStream((stream) => {
      if (stream.id % 2 !== 0) {
        stream.reset();
        return;
      }
      let header: OpenHeader;
      try {
        header = decodeOpenHeader(stream.options.metadata);
      } catch {
        stream.reset();
        return;
      }
      dispatchServerStream(stream, header);
    });
  }

  function openCallStream(path: string, options: RpcCallOptions | undefined): Stream {
    options?.signal?.throwIfAborted();
    const metadata = encodeOpenHeader({
      method: path,
      deadlineMs: options?.deadlineMs ?? 0,
      traceId: options?.traceId ?? "",
    });
    return session.openStream({
      priority: options?.priority ?? defaultPriority,
      ...(options?.compressible !== undefined && { compressible: options.compressible }),
      metadata,
    });
  }

  return {
    async unary(method, input, options) {
      const stream = openCallStream(method.path, options);
      const { active, cleanup } = attachAbortReset(stream, options?.signal, options?.deadlineMs);
      try {
        await stream.send(encodeProto(method.input, input));
        stream.close();
        return await readSingleResponse(stream, method, active);
      } catch (error) {
        if (active?.aborted) throw active.reason;
        throw error;
      } finally {
        cleanup();
      }
    },

    serverStream(method, input, options) {
      return {
        async *[Symbol.asyncIterator]() {
          const stream = openCallStream(method.path, options);
          const { active, cleanup } = attachAbortReset(
            stream,
            options?.signal,
            options?.deadlineMs,
          );
          try {
            await stream.send(encodeProto(method.input, input));
            stream.close();
            yield* readResponseStream(stream, method, active);
          } catch (error) {
            if (active?.aborted) throw active.reason;
            throw error;
          } finally {
            cleanup();
          }
        },
      };
    },

    async clientStream(method, inputs, options) {
      const stream = openCallStream(method.path, options);
      const { active, cleanup } = attachAbortReset(stream, options?.signal, options?.deadlineMs);
      try {
        for await (const item of inputs) {
          active?.throwIfAborted();
          await stream.send(encodeProto(method.input, item));
        }
        stream.close();
        return await readSingleResponse(stream, method, active);
      } catch (error) {
        stream.reset();
        if (active?.aborted) throw active.reason;
        throw error;
      } finally {
        cleanup();
      }
    },

    bidiStream(method, inputs, options) {
      return {
        async *[Symbol.asyncIterator]() {
          const stream = openCallStream(method.path, options);
          const { active, cleanup } = attachAbortReset(
            stream,
            options?.signal,
            options?.deadlineMs,
          );
          const iterator =
            Symbol.asyncIterator in inputs
              ? inputs[Symbol.asyncIterator]()
              : inputs[Symbol.iterator]();
          let responseDone = false;
          const stopInputs = () => {
            if (responseDone) return;
            responseDone = true;
            if (typeof iterator.return === "function") {
              void Promise.resolve(iterator.return()).catch(() => undefined);
            }
          };
          void (async () => {
            try {
              for (;;) {
                const next = await iterator.next();
                if (next.done || responseDone) break;
                active?.throwIfAborted();
                await stream.send(encodeProto(method.input, next.value));
              }
              if (!responseDone) stream.close();
            } catch {
              // Receiver surfaces cancellation or transport failure; reset closes both halves.
              stream.reset();
            }
          })();
          try {
            yield* readResponseStream(stream, method, active);
            stopInputs();
            stream.close();
          } catch (error) {
            stopInputs();
            stream.reset();
            if (active?.aborted) throw active.reason;
            throw error;
          } finally {
            if (!responseDone) {
              stopInputs();
              stream.reset();
            }
            cleanup();
          }
        },
      };
    },

    onServerStream(method, handler) {
      serverHandlers.set(method.path, {
        method,
        handler: handler as ServerStreamHandler<Message>,
      });
      const queued = pendingServerStreams.get(method.path);
      if (queued) {
        pendingServerStreams.delete(method.path);
        for (const item of queued) dispatchServerStream(item.stream, item.header);
      }
      return () => {
        const current = serverHandlers.get(method.path);
        if (current?.handler === (handler as ServerStreamHandler<Message>)) {
          serverHandlers.delete(method.path);
        }
      };
    },

    dispose() {
      offStream?.();
      offStream = undefined;
      for (const queued of pendingServerStreams.values()) {
        for (const item of queued) item.stream.reset();
      }
      pendingServerStreams.clear();
      serverHandlers.clear();
    },
  };
}
