import type { Message } from "@bufbuild/protobuf";
import type { Session, Stream, StreamPriority } from "@sigo/secure-channel";

import { openCallScope, raceAbort } from "./call-scope.ts";
import { decodeProto } from "./codec.ts";
import { DaemonRpcError, isDaemonRpcError } from "./errors.ts";
import {
  decodeOpenHeader,
  encodeMessageFrame,
  encodeOpenHeader,
  encodeTrailerFrame,
} from "./framing.ts";
import { StatusCode, type OpenHeader } from "./gen/index.ts";
import type { MessageInit, ProtoMessageSchema, ProtoMethodSpec } from "./schema-types.ts";

export interface RpcHandlerContext {
  readonly streamId: number;
  readonly method: string;
  readonly deadlineMs: number;
  readonly traceId: string;
  /** Aborts when the call is reset, the session closes, or the deadline expires. */
  readonly signal: AbortSignal;
}

export interface ServerPushStream<O extends Message> {
  readonly streamId: number;
  readonly signal: AbortSignal;
  send(message: MessageInit<O> | O): Promise<void>;
  close(error?: DaemonRpcError): Promise<void>;
  reset(): void;
}

export interface ServerPushOptions {
  readonly traceId?: string;
  readonly priority?: StreamPriority;
  readonly compressible?: boolean;
}

interface ReplyWriter {
  /** Send one message frame; rejects without sending once the call is cancelled or expired. */
  send(frame: Uint8Array<ArrayBuffer>): Promise<void>;
  /** Settles when no message frame is in flight, so the trailer can follow. */
  idle(): Promise<void>;
}

type RegisteredHandler = {
  readonly kind: "unary" | "server_streaming" | "client_streaming" | "bidi_streaming";
  readonly run: (stream: Stream, ctx: RpcHandlerContext, replies: ReplyWriter) => Promise<void>;
};

export interface DaemonRpcServer {
  handleUnary<I extends Message, O extends Message>(
    method: ProtoMethodSpec<I, O, "unary">,
    handler: (
      request: I,
      context: RpcHandlerContext,
    ) => Promise<MessageInit<O> | O> | MessageInit<O> | O,
  ): void;
  handleServerStream<I extends Message, O extends Message>(
    method: ProtoMethodSpec<I, O, "server_streaming">,
    handler: (
      request: I,
      context: RpcHandlerContext,
    ) => AsyncIterable<MessageInit<O> | O> | Iterable<MessageInit<O> | O>,
  ): void;
  handleClientStream<I extends Message, O extends Message>(
    method: ProtoMethodSpec<I, O, "client_streaming">,
    handler: (
      requests: AsyncIterable<I>,
      context: RpcHandlerContext,
    ) => Promise<MessageInit<O> | O> | MessageInit<O> | O,
  ): void;
  handleBidiStream<I extends Message, O extends Message>(
    method: ProtoMethodSpec<I, O, "bidi_streaming">,
    handler: (
      requests: AsyncIterable<I>,
      context: RpcHandlerContext,
    ) => AsyncIterable<MessageInit<O> | O>,
  ): void;
  openServerStream<I extends Message, O extends Message>(
    method: ProtoMethodSpec<I, O, "server_streaming">,
    options?: ServerPushOptions,
  ): ServerPushStream<O>;
  dispose(): void;
}

async function sendTrailerAndClose(
  stream: Stream,
  status: StatusCode,
  domainCode = "",
  message = "",
  details: Readonly<Record<string, string>> = {},
): Promise<void> {
  if (stream.signal.aborted) return;
  try {
    await stream.send(
      encodeTrailerFrame({
        status,
        domainCode,
        message,
        details: { ...details },
      }),
    );
    stream.close();
  } catch {
    // Peer already reset or closed the channel while writing the final trailer.
  }
}

function createReplyWriter(stream: Stream, signal: AbortSignal): ReplyWriter {
  let inFlight: Promise<void> = Promise.resolve();
  return {
    async send(frame) {
      signal.throwIfAborted();
      inFlight = stream.send(frame);
      await inFlight;
    },
    async idle() {
      await inFlight.catch(() => undefined);
    },
  };
}

async function sendErrorTrailer(stream: Stream, error: unknown): Promise<void> {
  if (stream.signal.aborted) return;
  if (isDaemonRpcError(error)) {
    await sendTrailerAndClose(
      stream,
      error.status,
      error.domainCode,
      error.rpcMessage,
      error.details,
    );
    return;
  }
  const message = error instanceof Error ? error.message : "Internal daemon RPC error.";
  await sendTrailerAndClose(stream, StatusCode.INTERNAL, "", message);
}

async function* decodeRequestStream<I extends Message>(
  stream: Stream,
  schema: ProtoMessageSchema<I>,
  signal: AbortSignal,
): AsyncGenerator<I, void, undefined> {
  const iterator = stream.messages[Symbol.asyncIterator]();
  let ended = false;
  try {
    for (;;) {
      const next = await raceAbort(iterator.next(), signal);
      if (next.done) {
        ended = true;
        return;
      }
      yield decodeProto(schema, next.value);
    }
  } finally {
    // Returning the mux iterator resets the stream, which would discard the deadline trailer.
    if (!ended && !signal.aborted) await iterator.return?.();
  }
}

async function readSingleRequest<I extends Message>(
  stream: Stream,
  schema: ProtoMessageSchema<I>,
  signal: AbortSignal,
): Promise<I> {
  let received: I | undefined;
  for await (const item of decodeRequestStream(stream, schema, signal)) {
    if (received !== undefined) {
      throw new DaemonRpcError(
        StatusCode.INVALID_ARGUMENT,
        "",
        "Expected a single request message.",
      );
    }
    received = item;
  }
  if (received === undefined) {
    throw new DaemonRpcError(StatusCode.INVALID_ARGUMENT, "", "Missing request message.");
  }
  return received;
}

export function createDaemonRpcServer(session: Session): DaemonRpcServer {
  const handlers = new Map<string, RegisteredHandler>();

  async function dispatch(stream: Stream): Promise<void> {
    let header: OpenHeader;
    try {
      header = decodeOpenHeader(stream.options.metadata);
    } catch (error) {
      await sendErrorTrailer(stream, error);
      return;
    }

    const entry = handlers.get(header.method);
    if (!entry) {
      await sendTrailerAndClose(
        stream,
        StatusCode.UNIMPLEMENTED,
        "",
        `Unimplemented RPC method: ${header.method}`,
      );
      return;
    }

    const scope = openCallScope(header.method, stream.signal, header.deadlineMs);
    const replies = createReplyWriter(stream, scope.signal);
    const ctx: RpcHandlerContext = {
      streamId: stream.id,
      method: header.method,
      deadlineMs: header.deadlineMs,
      traceId: header.traceId,
      signal: scope.signal,
    };

    let failure: { readonly error: unknown } | undefined;
    try {
      await raceAbort(entry.run(stream, ctx, replies), scope.signal);
    } catch (error) {
      failure = { error };
    }
    // A handler reacting to the abort may settle first; expiry still decides the outcome.
    if (scope.expired) failure = { error: scope.signal.reason };
    scope.dispose();
    await replies.idle();
    if (failure) await sendErrorTrailer(stream, failure.error);
    else await sendTrailerAndClose(stream, StatusCode.OK);
  }

  const offStream = session.onStream((stream) => {
    void dispatch(stream);
  });

  return {
    handleUnary(method, handler) {
      handlers.set(method.path, {
        kind: "unary",
        async run(stream, ctx, replies) {
          const request = await readSingleRequest(stream, method.input, ctx.signal);
          const reply = await handler(request, ctx);
          await replies.send(encodeMessageFrame(method.output, reply));
        },
      });
    },

    handleServerStream(method, handler) {
      handlers.set(method.path, {
        kind: "server_streaming",
        async run(stream, ctx, replies) {
          const request = await readSingleRequest(stream, method.input, ctx.signal);
          for await (const item of handler(request, ctx)) {
            await replies.send(encodeMessageFrame(method.output, item));
          }
        },
      });
    },

    handleClientStream(method, handler) {
      handlers.set(method.path, {
        kind: "client_streaming",
        async run(stream, ctx, replies) {
          const reply = await handler(decodeRequestStream(stream, method.input, ctx.signal), ctx);
          await replies.send(encodeMessageFrame(method.output, reply));
        },
      });
    },

    handleBidiStream(method, handler) {
      handlers.set(method.path, {
        kind: "bidi_streaming",
        async run(stream, ctx, replies) {
          for await (const item of handler(
            decodeRequestStream(stream, method.input, ctx.signal),
            ctx,
          )) {
            await replies.send(encodeMessageFrame(method.output, item));
          }
        },
      });
    },

    openServerStream(method, options) {
      const metadata = encodeOpenHeader({
        method: method.path,
        deadlineMs: 0,
        traceId: options?.traceId ?? "",
      });
      const stream = session.openStream({
        priority: options?.priority ?? "metadata",
        ...(options?.compressible !== undefined && { compressible: options.compressible }),
        metadata,
      });
      return {
        streamId: stream.id,
        signal: stream.signal,
        async send(message) {
          await stream.send(encodeMessageFrame(method.output, message));
        },
        async close(error) {
          if (error) {
            await sendErrorTrailer(stream, error);
          } else {
            await sendTrailerAndClose(stream, StatusCode.OK);
          }
        },
        reset() {
          stream.reset();
        },
      };
    },

    dispose() {
      offStream();
      handlers.clear();
    },
  };
}
