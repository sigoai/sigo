import { CHANNEL_PING_PATH, LOCAL_CHANNEL_FRAME_BYTES } from "@sigo/relay/contract";
import { openLocalSession, type Carrier, type Stream } from "@sigo/secure-channel";
import { INBOX_SUBSCRIPTION_PATH } from "@sigo/terminals/contract";

import type { OwnerCaller } from "./api-context.ts";
import {
  ChannelRequest,
  ChannelResponse,
  decodeChannelJson,
  channelRouteSchema,
} from "./channel-io.ts";
import { reject } from "./http-io.ts";
import type { BinaryWebSocket, WebSocketHandlers } from "./websocket-server.ts";

interface LocalChannelOptions {
  readonly signal: AbortSignal;
  dispatch(request: ChannelRequest, response: ChannelResponse, caller: OwnerCaller): Promise<void>;
}

export function createLocalChannelAcceptor(
  options: LocalChannelOptions,
): (carrier: Carrier, caller: OwnerCaller) => Promise<void> {
  const channels = new Set<Carrier>();
  return async (carrier, caller) => {
    if (channels.size >= 32 || !caller.active() || options.signal.aborted) {
      carrier.close(new Error("Local owner channel unavailable."));
      return;
    }
    channels.add(carrier);
    const stop = () => carrier.close(options.signal.reason);
    options.signal.addEventListener("abort", stop, { once: true });
    try {
      const session = await openLocalSession(carrier, "responder");
      session.onStream((stream) => {
        void receive(stream, options, caller).catch(() => stream.reset());
      });
      await session.closed;
    } finally {
      options.signal.removeEventListener("abort", stop);
      carrier.close();
      channels.delete(carrier);
    }
  };
}

async function receive(stream: Stream, options: LocalChannelOptions, caller: OwnerCaller) {
  const route = channelRouteSchema.safeParse(decodeChannelJson(stream.options.metadata));
  const response = new ChannelResponse(stream, stream.signal);
  if (!route.success || route.data.method === "UPGRADE") return stream.reset();
  const { path } = route.data;
  if (!caller.active()) {
    reject(response, 401, "session_required");
    return response.finished();
  }
  if (path !== CHANNEL_PING_PATH && path !== INBOX_SUBSCRIPTION_PATH) {
    reject(response, 404, "not_found");
    return response.finished();
  }
  const timer = setTimeout(() => stream.reset(), 10_000).unref();
  try {
    const body = stream.messages[Symbol.asyncIterator]();
    const first = await body.next();
    if (first.done || first.value.length > 256 || !(await body.next()).done) return stream.reset();
    clearTimeout(timer);
    if (path === CHANNEL_PING_PATH) response.writeHead(204).end();
    else
      await options.dispatch(
        new ChannelRequest(path, first.value, stream.signal),
        response,
        caller,
      );
    await response.finished();
  } finally {
    clearTimeout(timer);
  }
}

export function loopbackCarrier(socket: BinaryWebSocket): {
  carrier: Carrier;
  handlers: WebSocketHandlers;
} {
  type Bytes = Parameters<Carrier["send"]>[0];
  let onMessage: ((bytes: Bytes) => void) | undefined;
  let onClose: ((reason?: unknown) => void) | undefined;
  return {
    carrier: {
      maxFrameSize: LOCAL_CHANNEL_FRAME_BYTES,
      async open() {
        if (socket.closed) throw new Error("Local WebSocket closed.");
      },
      writable: () => socket.drained(),
      async send(bytes) {
        if (socket.closed) throw new Error("Local WebSocket closed.");
        socket.send(bytes);
      },
      close: () => socket.close(1000, ""),
      onClose(listener) {
        onClose = listener;
        return () => {
          onClose = undefined;
        };
      },
      onMessage(listener) {
        onMessage = listener;
        return () => {
          onMessage = undefined;
        };
      },
    },
    handlers: {
      message(bytes) {
        onMessage?.(Uint8Array.from(bytes));
      },
      close() {
        onClose?.();
      },
    },
  };
}
