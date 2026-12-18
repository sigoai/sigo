import {
  ConversationsService,
  isDaemonRpcError,
  StatusCode,
  type ChannelRequest,
  type DaemonRpcClient,
} from "@sigo/daemon-protocol";

import type {
  ConversationsChannel,
  ConversationsChannelEvents,
} from "./conversations-client-types.ts";
import {
  decodeProtoConversationResponse,
  encodeProtoConversationRequest,
} from "./conversations-codec.ts";

/** Requests waiting for the RPC to send them. */
class RequestQueue implements AsyncIterableIterator<ChannelRequest> {
  readonly #items: ChannelRequest[] = [];
  #wake: (() => void) | undefined;
  #closed = false;

  push(item: ChannelRequest): void {
    if (this.#closed) return;
    this.#items.push(item);
    this.#wake?.();
  }

  close(): void {
    this.#closed = true;
    this.#wake?.();
  }

  async next(): Promise<IteratorResult<ChannelRequest>> {
    for (;;) {
      const value = this.#items.shift();
      if (value) return { value, done: false };
      if (this.#closed) return { value: undefined, done: true };
      await new Promise<void>((resolve) => {
        this.#wake = resolve;
      });
    }
  }

  return(): Promise<IteratorResult<ChannelRequest>> {
    this.close();
    return Promise.resolve({ value: undefined, done: true });
  }

  [Symbol.asyncIterator](): this {
    return this;
  }
}

function accessLost(error: unknown): boolean {
  return (
    isDaemonRpcError(error) &&
    (error.status === StatusCode.UNAUTHENTICATED || error.status === StatusCode.PERMISSION_DENIED)
  );
}

/**
 * Open `ConversationsService/Channel`. Requests sent before the stream is up wait in order. The channel
 * closes once, after its last response; a refused device reads as an `access_revoked` end.
 */
export function openConversationsChannel(
  rpc: DaemonRpcClient,
  events: ConversationsChannelEvents,
): ConversationsChannel {
  const controller = new AbortController();
  const { signal } = controller;
  const requests = new RequestQueue();
  let ended = false;

  const finish = (): void => {
    if (signal.aborted) return;
    requests.close();
    controller.abort();
    events.close();
  };

  void (async () => {
    try {
      const responses = rpc.bidiStream(ConversationsService.method.channel, requests, {
        signal,
        priority: "metadata",
      });
      for await (const message of responses) {
        // A newer Host daemon's message this client does not know is skipped.
        const response = decodeProtoConversationResponse(message);
        if (!response) continue;
        if (response.op === "end") ended = true;
        events.message(response);
        if (signal.aborted) return;
      }
    } catch (error) {
      if (!signal.aborted && !ended && accessLost(error))
        events.message({ id: 0, op: "end", reason: "access_revoked" });
    } finally {
      finish();
    }
  })();

  return {
    send: (request) => requests.push(encodeProtoConversationRequest(request)),
    close: finish,
  };
}
