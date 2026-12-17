import { BotsService, type DaemonRpcClient } from "@sigo/daemon-protocol";

import { BOT_CONVERSATION_PROTOCOL_VERSION, type BotStreamEvent } from "../contract.ts";
import { BotConversationError } from "./bot-conversation-protocol.ts";
import { decodeStreamBotsEvent } from "./bots-codec.ts";
import { botConversationReadError } from "./bots-errors.ts";

/**
 * Consume one `StreamBots` subscription until the Runtime ends it or the caller aborts. The first
 * event must be a snapshot; an unreadable event fails the stream instead of being skipped.
 */
export async function streamBots(
  rpc: DaemonRpcClient,
  options: {
    readonly botId?: string | undefined;
    readonly signal?: AbortSignal | undefined;
    readonly onEvent: (event: BotStreamEvent) => void;
  },
): Promise<void> {
  const { botId, signal, onEvent } = options;
  const frames = rpc.serverStream(
    BotsService.method.streamBots,
    { botId: botId ?? "", protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION },
    signal && { signal },
  );
  let opening = true;
  try {
    for await (const frame of frames) {
      if (signal?.aborted) return;
      const event = decodeStreamBotsEvent(frame);
      if (opening && event.kind !== "snapshot") throw new BotConversationError("invalid_response");
      opening = false;
      onEvent(event);
    }
  } catch (error) {
    if (signal?.aborted) return;
    throw botConversationReadError(error);
  }
}

function waitForReconnect(delay: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(finish, delay);
    signal.addEventListener("abort", finish, { once: true });
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
  });
}

/** Keep a Bot subscription open with exponential reconnects; a conversation error ends it. */
export async function runBotStream(
  rpc: DaemonRpcClient,
  options: {
    readonly botId?: string | undefined;
    readonly signal: AbortSignal;
    readonly onEvent: (event: BotStreamEvent) => void;
    readonly onDisconnect: (error?: BotConversationError) => void;
  },
): Promise<void> {
  const { signal, botId, onEvent, onDisconnect } = options;
  let attempt = 0;
  while (!signal.aborted) {
    try {
      await streamBots(rpc, {
        botId,
        signal,
        onEvent(event) {
          if (signal.aborted) return;
          attempt = 0;
          onEvent(event);
        },
      });
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof BotConversationError) {
        onDisconnect(error);
        return;
      }
    }
    if (signal.aborted) return;
    onDisconnect();
    await waitForReconnect(Math.min(15_000, 1_000 * 2 ** attempt), signal);
    attempt = Math.min(attempt + 1, 4);
  }
}
