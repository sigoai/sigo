import { BotsService, type DaemonRpcClient } from "@sigo/daemon-protocol";

import {
  BOT_CONVERSATION_PROTOCOL_VERSION,
  type BotStreamEvent,
  type LocalTaskInboxEntry,
} from "../contract.ts";
import { BotConversationError } from "./bot-conversation-protocol.ts";
import { decodeBotInboxChange } from "./bot-inbox-rpc.ts";
import { decodeStreamBotsEvent } from "./bots-codec.ts";
import { botConversationReadError } from "./bots-errors.ts";

/** `inbox` is every Local Task that waits. It is set when the subscription asked for it and it changed. */
export type BotEventHandler = (
  event: BotStreamEvent,
  inbox?: readonly LocalTaskInboxEntry[],
) => void;

/**
 * Consume one `StreamBots` subscription until the Runtime ends it or the caller aborts. The first
 * event must be a snapshot; an unreadable event fails the stream instead of being skipped.
 */
export async function streamBots(
  rpc: DaemonRpcClient,
  options: {
    readonly botId?: string | undefined;
    readonly includeInbox?: boolean | undefined;
    readonly signal?: AbortSignal | undefined;
    readonly onEvent: BotEventHandler;
  },
): Promise<void> {
  const { botId, includeInbox = false, signal, onEvent } = options;
  const frames = rpc.serverStream(
    BotsService.method.streamBots,
    { botId: botId ?? "", protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION, includeInbox },
    signal && { signal },
  );
  let opening = true;
  try {
    for await (const frame of frames) {
      if (signal?.aborted) return;
      const event = decodeStreamBotsEvent(frame);
      const inbox = frame.inbox && decodeBotInboxChange(frame.inbox);
      if (opening && event.kind !== "snapshot") throw new BotConversationError("invalid_response");
      opening = false;
      onEvent(event, inbox);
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

/** The next try can repair one unreadable event, so the first one is not reported. */
const UNREADABLE_REPORTED = 2;

/** Keep a Bot subscription open with exponential reconnects; only a missing Bot ends it. */
export async function runBotStream(
  rpc: DaemonRpcClient,
  options: {
    readonly botId?: string | undefined;
    readonly includeInbox?: boolean | undefined;
    readonly signal: AbortSignal;
    readonly onEvent: BotEventHandler;
    /**
     * The subscription works. After an unreadable event a snapshot alone does not prove that, because
     * the same event can follow it again.
     */
    readonly onWorking?: (() => void) | undefined;
    /** Every failed attempt, before `onDisconnect`. */
    readonly onFailure?: ((error: unknown) => void) | undefined;
    /** `error` is set when the user has to know the reason. */
    readonly onDisconnect: (error?: BotConversationError) => void;
  },
): Promise<void> {
  const { signal, botId, includeInbox, onEvent, onWorking, onFailure, onDisconnect } = options;
  let attempt = 0;
  let unreadable = 0;
  while (!signal.aborted) {
    let reported: BotConversationError | undefined;
    try {
      await streamBots(rpc, {
        botId,
        includeInbox,
        signal,
        onEvent(event, inbox) {
          if (signal.aborted) return;
          if (unreadable === 0 || event.kind !== "snapshot") {
            attempt = 0;
            unreadable = 0;
            onWorking?.();
          }
          onEvent(event, inbox);
        },
      });
    } catch (error) {
      if (signal.aborted) return;
      onFailure?.(error);
      if (error instanceof BotConversationError) {
        if (error.kind === "invalid_response") unreadable++;
        if (error.kind !== "invalid_response" || unreadable >= UNREADABLE_REPORTED)
          reported = error;
      }
    }
    if (signal.aborted) return;
    onDisconnect(reported);
    if (reported?.kind === "not_found") return;
    await waitForReconnect(Math.min(15_000, 1_000 * 2 ** attempt), signal);
    attempt = Math.min(attempt + 1, 4);
  }
}
