import {
  BOT_CONVERSATION_PROTOCOL_VERSION,
  type BotStreamEvent,
  type GetBotResponse,
} from "@sigo/bots/contract";
import type { BotService } from "@sigo/bots/server";

import { onApiClose, type ApiRequest } from "./http-io.ts";

const STREAM_HEADERS = {
  "Content-Type": "application/x-ndjson",
  "Cache-Control": "no-store, no-transform",
  "X-Accel-Buffering": "no",
} as const;

const HEARTBEAT_MS = 15_000;
const SESSION_CHECK_MS = 1_000;
const HIGH_WATER_BYTES = 16 * 1024;
const encoder = new TextEncoder();

function encodeEvent(event: BotStreamEvent & { readonly protocolVersion?: number }): Uint8Array {
  return encoder.encode(`${JSON.stringify(event)}\n`);
}

export interface BotStreamAccess {
  active(): boolean;
  watch(controller: AbortController): () => void;
}

/**
 * NDJSON Bot event stream: one snapshot, then subscribed Bot events for the requested conversation,
 * heartbeats every 15 s, and a 1 s session check that closes the stream when Access is revoked.
 */
export function streamBotEvents(
  request: ApiRequest,
  bots: BotService,
  botId: string | undefined,
  conversation: GetBotResponse | undefined,
  access: BotStreamAccess,
): Response {
  const controller = new AbortController();
  const { signal } = controller;
  const onClose = () => controller.abort();
  const unwatchRequest = onApiClose(request, onClose);
  const unwatch = access.watch(controller);

  let open = true;
  let unsubscribe: (() => void) | undefined;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  let sessionTimer: ReturnType<typeof setInterval> | undefined;

  function release(): void {
    unsubscribe?.();
    unsubscribe = undefined;
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = undefined;
    }
    if (sessionTimer) {
      clearInterval(sessionTimer);
      sessionTimer = undefined;
    }
    unwatch();
    unwatchRequest();
  }

  const stream = new ReadableStream<Uint8Array>(
    {
      start(sink) {
        function finish(): void {
          if (!open) return;
          open = false;
          release();
          try {
            sink.close();
          } catch {
            // Stream already closed or cancelled.
          }
        }

        function enqueue(event: BotStreamEvent & { readonly protocolVersion?: number }): void {
          if (!open || signal.aborted) return;
          if (!access.active()) {
            controller.abort();
            return;
          }
          sink.enqueue(encodeEvent(event));
        }

        enqueue({
          kind: "snapshot",
          protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
          revision: bots.getRevision(),
          environmentId: bots.environmentId,
          bots: bots.listBots(),
          ...(conversation !== undefined && { conversation }),
        });

        unsubscribe = bots.subscribe((event) => {
          if (botId !== undefined) {
            if (
              (event.kind === "conversation_item" ||
                event.kind === "part_started" ||
                event.kind === "part_delta" ||
                event.kind === "part_reset" ||
                event.kind === "part_completed" ||
                event.kind === "turn_finished" ||
                event.kind === "documents_updated" ||
                event.kind === "task_updated" ||
                event.kind === "decision_card_updated" ||
                event.kind === "delegated_answer_updated" ||
                event.kind === "proof_updated" ||
                event.kind === "model_readiness_updated") &&
              event.botId !== botId
            ) {
              return;
            }
          }
          enqueue(event);
        });

        heartbeatTimer = setInterval(() => {
          if (!open || signal.aborted) return;
          if (!access.active()) {
            controller.abort();
            return;
          }
          enqueue({
            kind: "heartbeat",
            revision: bots.getRevision(),
            at: Date.now(),
          });
        }, HEARTBEAT_MS);

        sessionTimer = setInterval(() => {
          if (!access.active()) controller.abort();
        }, SESSION_CHECK_MS);

        if (signal.aborted) finish();
        else signal.addEventListener("abort", finish, { once: true });
      },
      cancel() {
        if (!open) return;
        open = false;
        release();
        controller.abort();
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: HIGH_WATER_BYTES }),
  );

  return new Response(stream, { status: 200, headers: STREAM_HEADERS });
}
