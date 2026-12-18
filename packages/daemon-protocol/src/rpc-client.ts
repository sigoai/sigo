import type { Message } from "@bufbuild/protobuf";
import type { Session, Stream, StreamPriority } from "@sigo/secure-channel";

import { openCallScope, raceAbort, type CallScope } from "./call-scope.ts";
import { encodeProto } from "./codec.ts";
import { DaemonRpcError } from "./errors.ts";
import { decodeOpenHeader, decodeResponseFrame, encodeOpenHeader } from "./framing.ts";
import { StatusCode, type OpenHeader } from "./gen/index.ts";
import type { MessageInit, ProtoMethodSpec } from "./schema-types.ts";

export interface RpcCallOptions {
  readonly signal?: AbortSignal;
  /** Relative deadline; expiry throws `DaemonRpcError` with `StatusCode.DEADLINE_EXCEEDED`. */
  readonly deadlineMs?: number;
  /** Correlation ID; a random one is generated when omitted or empty. */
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

/** Generate a compact 16-hex correlation ID; `getRandomValues` exists in browsers, Node, and Hermes. */
export function createTraceId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

type CallInputs<I extends Message> =
  | AsyncIterable<MessageInit<I> | I>
  | Iterable<MessageInit<I> | I>;

function iterateInputs<I extends Message>(
  inputs: CallInputs<I>,
): AsyncIterator<MessageInit<I> | I> | Iterator<MessageInit<I> | I> {
  return Symbol.asyncIterator in inputs
    ? inputs[Symbol.asyncIterator]()
    : inputs[Symbol.iterator]();
}

/** Send every input, giving up on a pending one as soon as the call is cancelled or expires. */
async function sendInputs<I extends Message>(
  stream: Stream,
  method: ProtoMethodSpec<I>,
  inputs: CallInputs<I>,
  signal: AbortSignal,
): Promise<void> {
  const iterator = iterateInputs(inputs);
  try {
    for (;;) {
      const next = await raceAbort(Promise.resolve(iterator.next()), signal);
      if (next.done) return;
      await stream.send(encodeProto(method.input, next.value));
    }
  } catch (error) {
    // A pending generator settles `return()` only after its current step, so do not wait for it.
    void Promise.resolve(iterator.return?.()).catch(() => undefined);
    throw error;
  }
}

async function* readResponseStream<O extends Message>(
  stream: Stream,
  method: ProtoMethodSpec<Message, O>,
  active: AbortSignal | undefined,
): AsyncGenerator<O, void, undefined> {
  let sawTrailer = false;
  try {
    for await (const raw of stream.messages) {
      if (sawTrailer) {
        stream.reset();
        throw new DaemonRpcError(
          StatusCode.INTERNAL,
          "",
          "Received a frame after the RPC trailer.",
        );
      }
      const frame = decodeResponseFrame(method.output, raw);
      if (frame.kind === "message") {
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

  function openCall(
    path: string,
    options: RpcCallOptions | undefined,
  ): { readonly stream: Stream; readonly scope: CallScope } {
    options?.signal?.throwIfAborted();
    const metadata = encodeOpenHeader({
      method: path,
      deadlineMs: options?.deadlineMs ?? 0,
      traceId: options?.traceId || createTraceId(),
    });
    const stream = session.openStream({
      priority: options?.priority ?? defaultPriority,
      ...(options?.compressible !== undefined && { compressible: options.compressible }),
      metadata,
    });
    const scope = openCallScope(path, options?.signal, options?.deadlineMs ?? 0);
    scope.signal.addEventListener("abort", () => stream.reset(), { once: true });
    return { stream, scope };
  }

  return {
    async unary(method, input, options) {
      const { stream, scope } = openCall(method.path, options);
      try {
        await stream.send(encodeProto(method.input, input));
        stream.close();
        return await readSingleResponse(stream, method, scope.signal);
      } catch (error) {
        if (scope.signal.aborted) throw scope.signal.reason;
        throw error;
      } finally {
        scope.dispose();
      }
    },

    serverStream(method, input, options) {
      return {
        async *[Symbol.asyncIterator]() {
          const { stream, scope } = openCall(method.path, options);
          try {
            await stream.send(encodeProto(method.input, input));
            stream.close();
            yield* readResponseStream(stream, method, scope.signal);
          } catch (error) {
            if (scope.signal.aborted) throw scope.signal.reason;
            throw error;
          } finally {
            scope.dispose();
          }
        },
      };
    },

    async clientStream(method, inputs, options) {
      const { stream, scope } = openCall(method.path, options);
      try {
        await sendInputs(stream, method, inputs, scope.signal);
        stream.close();
        return await readSingleResponse(stream, method, scope.signal);
      } catch (error) {
        stream.reset();
        if (scope.signal.aborted) throw scope.signal.reason;
        throw error;
      } finally {
        scope.dispose();
      }
    },

    bidiStream(method, inputs, options) {
      return {
        async *[Symbol.asyncIterator]() {
          const { stream, scope } = openCall(method.path, options);
          const iterator = iterateInputs(inputs);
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
                scope.signal.throwIfAborted();
                await stream.send(encodeProto(method.input, next.value));
              }
              if (!responseDone) stream.close();
            } catch {
              // Receiver surfaces cancellation or transport failure; reset closes both halves.
              stream.reset();
            }
          })();
          try {
            yield* readResponseStream(stream, method, scope.signal);
            stopInputs();
            stream.close();
          } catch (error) {
            stopInputs();
            stream.reset();
            if (scope.signal.aborted) throw scope.signal.reason;
            throw error;
          } finally {
            if (!responseDone) {
              stopInputs();
              stream.reset();
            }
            scope.dispose();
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
