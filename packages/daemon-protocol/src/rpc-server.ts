import type { Message } from "@bufbuild/protobuf";
import type { Session, Stream, StreamPriority } from "@sigo/secure-channel";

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

type RegisteredHandler = {
  readonly kind: "unary" | "server_streaming" | "client_streaming" | "bidi_streaming";
  readonly run: (stream: Stream, ctx: RpcHandlerContext) => Promise<void>;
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
): AsyncGenerator<I, void, undefined> {
  for await (const bytes of stream.messages) {
    yield decodeProto(schema, bytes);
  }
}

async function readSingleRequest<I extends Message>(
  stream: Stream,
  schema: ProtoMessageSchema<I>,
): Promise<I> {
  let received: I | undefined;
  for await (const item of decodeRequestStream(stream, schema)) {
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

    const signal =
      header.deadlineMs > 0
        ? AbortSignal.any([stream.signal, AbortSignal.timeout(header.deadlineMs)])
        : stream.signal;

    const ctx: RpcHandlerContext = {
      streamId: stream.id,
      method: header.method,
      deadlineMs: header.deadlineMs,
      traceId: header.traceId,
      signal,
    };

    try {
      await entry.run(stream, ctx);
      await sendTrailerAndClose(stream, StatusCode.OK);
    } catch (error) {
      await sendErrorTrailer(stream, error);
    }
  }

  const offStream = session.onStream((stream) => {
    void dispatch(stream);
  });

  return {
    handleUnary(method, handler) {
      handlers.set(method.path, {
        kind: "unary",
        async run(stream, ctx) {
          const request = await readSingleRequest(stream, method.input);
          const reply = await handler(request, ctx);
          if (!ctx.signal.aborted) {
            await stream.send(encodeMessageFrame(method.output, reply));
          }
        },
      });
    },

    handleServerStream(method, handler) {
      handlers.set(method.path, {
        kind: "server_streaming",
        async run(stream, ctx) {
          const request = await readSingleRequest(stream, method.input);
          for await (const item of handler(request, ctx)) {
            if (ctx.signal.aborted) return;
            await stream.send(encodeMessageFrame(method.output, item));
          }
        },
      });
    },

    handleClientStream(method, handler) {
      handlers.set(method.path, {
        kind: "client_streaming",
        async run(stream, ctx) {
          const reply = await handler(decodeRequestStream(stream, method.input), ctx);
          if (!ctx.signal.aborted) {
            await stream.send(encodeMessageFrame(method.output, reply));
          }
        },
      });
    },

    handleBidiStream(method, handler) {
      handlers.set(method.path, {
        kind: "bidi_streaming",
        async run(stream, ctx) {
          for await (const item of handler(decodeRequestStream(stream, method.input), ctx)) {
            if (ctx.signal.aborted) return;
            await stream.send(encodeMessageFrame(method.output, item));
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
