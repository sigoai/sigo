import type { ConversationsClient } from "./client.ts";
import type { ConversationsStoreOptions } from "./client/conversations-client-types.ts";
import { createConversationsStore } from "./client/conversations-client.ts";
import { decodeConversationsResponse } from "./contract.ts";

// Test-only: runs the Chat client against the JSON channel session that `./server` still exports.

export interface JsonChannelEvents {
  open(): void;
  message(data: string | Uint8Array): void;
  close(): void;
}

interface JsonChannel {
  send(bytes: Uint8Array<ArrayBuffer>): void;
  close(): void;
}

export interface JsonClientOptions extends ConversationsStoreOptions {
  readonly connect: (events: JsonChannelEvents) => JsonChannel;
}

export function createJsonConversationsClient({
  connect,
  ...options
}: JsonClientOptions): ConversationsClient {
  return createConversationsStore((events) => {
    const waiting: Uint8Array<ArrayBuffer>[] = [];
    let channel: JsonChannel | undefined;
    let open = false;
    const flush = () => {
      if (!open || !channel) return;
      for (const bytes of waiting.splice(0)) channel.send(bytes);
    };
    queueMicrotask(() => {
      try {
        channel = connect({
          open() {
            open = true;
            flush();
          },
          message(data) {
            let validJson = true;
            try {
              JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data));
            } catch {
              validJson = false;
            }
            const response = validJson ? decodeConversationsResponse(data) : undefined;
            if (response) events.message(response);
            else if (!validJson) events.message({ id: 0, op: "end", reason: "protocol_error" });
          },
          close: () => events.close(),
        });
        flush();
      } catch {
        events.close();
      }
    });
    return {
      send(request) {
        const frame =
          request.op === "image"
            ? { ...request, data: Buffer.from(request.data).toString("base64") }
            : request;
        waiting.push(new TextEncoder().encode(JSON.stringify(frame)));
        flush();
      },
      close: () => channel?.close(),
    };
  }, options);
}
