import { BOT_API_PATHS, botStreamRequestSchema } from "@sigo/bots/contract";
import {
  callProtoBotRoute,
  mapProtoBotErrorToHttpReply,
  PROTO_BOT_PATHS,
  streamProtoBots,
} from "@sigo/bots/proto";
import { createDaemonRpcClient } from "@sigo/daemon-protocol";
import type { ChannelRead } from "@sigo/relay/channel-client";
import type { Session } from "@sigo/secure-channel";

const encoder = new TextEncoder();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function jsonChannelRead(status: number, body: unknown): ChannelRead {
  const bytes = encoder.encode(JSON.stringify(body ?? {}));
  return {
    head: {
      status,
      headers: { "content-type": "application/json" },
    },
    body: {
      async *[Symbol.asyncIterator]() {
        yield bytes;
      },
    },
  };
}

/**
 * Channel-worker adapter dispatching `BotsService` unary and `/api/bots/stream` server-streaming
 * RPCs over an active mux `Session` (loopback, Desktop Unix port, or Relay Noise NK).
 */
export function openProtoBotChannelRequest(
  session: Session,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<ChannelRead> | undefined {
  if (path !== BOT_API_PATHS.stream && !PROTO_BOT_PATHS.has(path)) {
    return undefined;
  }

  const payload = body === undefined ? {} : body;
  if (!isRecord(payload)) {
    return Promise.resolve(jsonChannelRead(400, { error: "invalid_request" }));
  }

  if (path === BOT_API_PATHS.stream) {
    const parsed = botStreamRequestSchema.safeParse(payload);
    if (!parsed.success) {
      return Promise.resolve(jsonChannelRead(400, { error: "invalid_request" }));
    }
    return (async () => {
      const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
      const controller = new AbortController();
      const active = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      const iterator = streamProtoBots(rpc, payload, active)[Symbol.asyncIterator]();

      let firstChunk: Uint8Array<ArrayBuffer>;
      try {
        const first = await iterator.next();
        if (first.done) {
          rpc.dispose();
          return jsonChannelRead(503, { error: "runtime_unavailable" });
        }
        firstChunk = encoder.encode(`${JSON.stringify(first.value)}\n`);
      } catch (error) {
        rpc.dispose();
        const reply = mapProtoBotErrorToHttpReply(error);
        return jsonChannelRead(reply.status, reply.body);
      }

      return {
        head: {
          status: 200,
          headers: {
            "content-type": "application/x-ndjson",
            "cache-control": "no-store, no-transform",
          },
        },
        body: {
          async *[Symbol.asyncIterator]() {
            try {
              yield firstChunk;
              while (!active.aborted) {
                const next = await iterator.next();
                if (next.done) break;
                yield encoder.encode(`${JSON.stringify(next.value)}\n`);
              }
            } finally {
              controller.abort();
              rpc.dispose();
            }
          },
        },
      };
    })();
  }

  return (async () => {
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      const result = await callProtoBotRoute(rpc, path, payload, signal);
      return jsonChannelRead(200, result);
    } catch (error) {
      const reply = mapProtoBotErrorToHttpReply(error);
      return jsonChannelRead(reply.status, reply.body);
    } finally {
      rpc.dispose();
    }
  })();
}
