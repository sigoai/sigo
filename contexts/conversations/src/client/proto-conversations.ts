import {
  ConversationsService,
  createDaemonRpcClient,
  isDaemonRpcError,
  StatusCode,
  type MessageInit,
  type ProtoConversationsChannelRequest,
} from "@sigo/daemon-protocol";
import { openLocalSession, type Carrier, type Session } from "@sigo/secure-channel";

import {
  type ConversationsTransport,
  type ConversationsTransportEvents,
} from "./conversations-client-types.ts";
import {
  decodeProtoConversationResponse,
  encodeProtoConversationRequest,
} from "./proto-conversations-codec.ts";

export { decodeProtoConversationEntry } from "./proto-conversations-entries.ts";
export {
  decodeProtoConversationResponse,
  encodeProtoConversationRequest,
} from "./proto-conversations-codec.ts";

const decoder = new TextDecoder();
const encoder = new TextEncoder();

class AsyncRequestQueue<T> implements AsyncIterable<T> {
  readonly #items: T[] = [];
  readonly #waiters: ((result: IteratorResult<T>) => void)[] = [];
  #closed = false;

  push(item: T): void {
    if (this.#closed) return;
    const waiter = this.#waiters.shift();
    if (waiter) waiter({ value: item, done: false });
    else this.#items.push(item);
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const waiter of this.#waiters.splice(0)) {
      waiter({ value: undefined, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        if (this.#items.length > 0) {
          return Promise.resolve({ value: this.#items.shift()!, done: false });
        }
        if (this.#closed) {
          return Promise.resolve({ value: undefined, done: true });
        }
        return new Promise<IteratorResult<T>>((resolve) => {
          this.#waiters.push(resolve);
        });
      },
      return: () => {
        this.close();
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }
}

export interface OpenProtoConversationsTransportOptions {
  readonly onClose?: () => void;
  readonly signal?: AbortSignal;
}

/**
 * Opens a `ConversationsService/Channel` bidirectional Protobuf RPC stream over an established
 * `@sigo/secure-channel` `Session` (loopback WebSocket mux, Desktop Unix socket, or Relay Noise NK),
 * adapting it cleanly to `ConversationsTransport` (ADR-0072, SIGO-845).
 */
export function openProtoConversationsTransport(
  session: Session,
  events: ConversationsTransportEvents,
  options: OpenProtoConversationsTransportOptions = {},
): ConversationsTransport {
  const controller = new AbortController();
  const active = options.signal
    ? AbortSignal.any([options.signal, controller.signal])
    : controller.signal;
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  const queue = new AsyncRequestQueue<MessageInit<ProtoConversationsChannelRequest>>();
  let closed = false;
  let sawEnd = false;

  const finish = (): void => {
    if (closed) return;
    closed = true;
    queue.close();
    controller.abort();
    rpc.dispose();
    options.onClose?.();
    events.close();
  };

  void (async () => {
    try {
      const stream = rpc.bidiStream(ConversationsService.method.channel, queue, {
        signal: active,
        priority: "metadata",
      });
      for await (const protoResponse of stream) {
        if (closed) break;
        const decoded = decodeProtoConversationResponse(protoResponse);
        if (!decoded) continue;
        if (decoded.op === "end") {
          sawEnd = true;
          queue.close();
        }
        events.message(encoder.encode(JSON.stringify(decoded)));
      }
    } catch (error) {
      if (
        !closed &&
        !sawEnd &&
        isDaemonRpcError(error) &&
        (error.status === StatusCode.UNAUTHENTICATED ||
          error.status === StatusCode.PERMISSION_DENIED)
      ) {
        events.message(
          encoder.encode(JSON.stringify({ id: 0, op: "end", reason: "access_revoked" })),
        );
      }
    } finally {
      finish();
    }
  })();

  queueMicrotask(() => {
    if (!closed) events.open();
  });

  return {
    send(bytes) {
      if (closed) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(decoder.decode(bytes));
      } catch {
        events.message(
          encoder.encode(JSON.stringify({ id: 0, op: "end", reason: "protocol_error" })),
        );
        finish();
        return;
      }
      const encoded = encodeProtoConversationRequest(parsed);
      if (encoded.kind === "proto") {
        queue.push(encoded.message);
      } else if (encoded.kind === "unsupported") {
        events.message(
          encoder.encode(
            JSON.stringify({
              id: encoded.id,
              op: "unsupported",
              ...(encoded.seq !== undefined && { seq: encoded.seq }),
            }),
          ),
        );
      } else {
        events.message(
          encoder.encode(JSON.stringify({ id: 0, op: "end", reason: "protocol_error" })),
        );
        finish();
      }
    },
    close() {
      finish();
    },
  };
}

/**
 * Opens a Local owner loopback WebSocket mux session and attaches a `ConversationsService/Channel`
 * transport onto it (used by Web/Mobile builds when `DAEMON_PROTOCOL === "proto"`).
 */
export async function openProtoLocalConversationsTransport(
  createCarrier: (signal: AbortSignal) => Carrier,
  events: ConversationsTransportEvents,
): Promise<ConversationsTransport> {
  const sessionController = new AbortController();
  const carrier = createCarrier(sessionController.signal);
  const session = await openLocalSession(carrier, "initiator");
  return openProtoConversationsTransport(session, events, {
    signal: sessionController.signal,
    onClose: () => {
      sessionController.abort();
      session.close();
    },
  });
}
