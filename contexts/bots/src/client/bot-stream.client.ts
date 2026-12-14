import { parseTopicFrame, sameTopicCursor } from "@sigo/relay/channel-client";
import type { TopicCursor } from "@sigo/relay/contract";
import { z } from "zod";

import type { BotApiTransport } from "../client.ts";
import {
  BOT_API_PATHS,
  BOT_CONVERSATION_PROTOCOL_VERSION,
  botStreamEventSchema,
  type BotStreamEvent,
} from "../contract.ts";
import {
  BotConversationError,
  botConversationRejection,
  parseBotConversationData,
  requireBotConversationVersion,
} from "./bot-conversation-protocol.ts";

/** Maximum single NDJSON event line length accepted from `/api/bots/stream` (fail closed on overflow). */
export const MAX_BOT_STREAM_LINE_BYTES: number = 512 * 1024;
const streamEvents = z.array(botStreamEventSchema).max(128);

interface BotResume {
  cursor?: TopicCursor;
  onCaughtUp?: (() => void) | undefined;
}

/**
 * Consume the NDJSON `/api/bots/stream` response line-by-line with strict Zod validation
 * and a hard per-line byte limit (fails closed on overflow or malformed JSON).
 */
export async function streamBots(
  transport: BotApiTransport,
  options: {
    readonly botId?: string | undefined;
    readonly signal?: AbortSignal | undefined;
    readonly onEvent: (event: BotStreamEvent) => void;
    readonly resume?: BotResume;
  },
): Promise<void> {
  const response = await transport.openStream(
    BOT_API_PATHS.stream,
    {
      botId: options.botId,
      protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
      ...(options.resume && { subscription: true, cursor: options.resume.cursor }),
    },
    options.signal,
  );
  if (!response.ok || !response.body) {
    if (response.status === 404 || response.status === 409) {
      const body: unknown = await response.json().catch(() => undefined);
      const code =
        typeof body === "object" && body !== null && "error" in body ? body.error : undefined;
      const rejection = botConversationRejection(BOT_API_PATHS.stream, response.status, code);
      if (rejection) throw rejection;
    }
    throw new Error(`Bot stream rejected with status ${response.status}.`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let line = "";
  let lineBytes = 0;
  let openingFrame = true;
  let staged = options.resume?.cursor;
  const pending: BotStreamEvent[] = [];
  function applyTopic(raw: unknown) {
    const frame = parseTopicFrame(raw);
    if (frame.kind === "caught-up") {
      if (!sameTopicCursor(staged, frame.cursor))
        throw new BotConversationError("invalid_response");
      for (const event of pending.splice(0)) options.onEvent(event);
      if (options.resume) options.resume.cursor = frame.cursor;
      options.resume?.onCaughtUp?.();
      openingFrame = false;
      return;
    }
    if (staged?.generation === frame.cursor.generation && staged.seq >= frame.cursor.seq) return;
    let events: BotStreamEvent[];
    if (frame.kind === "snapshot") {
      requireBotConversationVersion(frame.value, "protocolVersion");
      const snapshot = parseBotConversationData(botStreamEventSchema, frame.value);
      if (snapshot.kind !== "snapshot") throw new BotConversationError("invalid_response");
      pending.length = 0;
      events = [snapshot];
    } else {
      if (!sameTopicCursor(staged, frame.from) || frame.from.generation !== frame.cursor.generation)
        throw new BotConversationError("invalid_response");
      events = streamEvents.parse(frame.changes);
    }
    staged = frame.cursor;
    if (openingFrame) {
      if (pending.length + events.length > 128) throw new BotConversationError("invalid_response");
      pending.push(...events);
    } else {
      for (const event of events) options.onEvent(event);
      if (options.resume) options.resume.cursor = frame.cursor;
    }
  }

  const abortRead = () => void reader.cancel().catch(() => undefined);
  if (options.signal?.aborted) abortRead();
  options.signal?.addEventListener("abort", abortRead, { once: true });

  try {
    while (!options.signal?.aborted) {
      const chunk = await reader.read();
      if (chunk.done) break;
      for (let offset = 0; offset < chunk.value.length;) {
        const newline = chunk.value.indexOf(10, offset);
        const end = newline === -1 ? chunk.value.length : newline;
        lineBytes += end - offset;
        if (lineBytes > MAX_BOT_STREAM_LINE_BYTES) {
          throw new Error("Bot stream event line exceeded maximum allowed size.");
        }
        line += decoder.decode(chunk.value.subarray(offset, end), { stream: newline === -1 });
        if (newline === -1) break;
        if (line.trim()) {
          let raw: unknown;
          try {
            raw = JSON.parse(line);
          } catch (error) {
            throw new BotConversationError("invalid_response", error);
          }
          if (options.resume && typeof raw === "object" && raw !== null && "cursor" in raw) {
            applyTopic(raw);
          } else {
            if (openingFrame) requireBotConversationVersion(raw, "protocolVersion");
            const event = parseBotConversationData(botStreamEventSchema, raw);
            if (openingFrame && event.kind !== "snapshot")
              throw new BotConversationError("invalid_response");
            if (options.resume) delete options.resume.cursor;
            openingFrame = false;
            options.onEvent(event);
          }
        }
        line = "";
        lineBytes = 0;
        offset = end + 1;
      }
    }
    if (!options.signal?.aborted && (line + decoder.decode()).trim()) {
      throw new Error("Bot stream terminated with an incomplete NDJSON frame.");
    }
  } finally {
    options.signal?.removeEventListener("abort", abortRead);
    abortRead();
    reader.releaseLock();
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

export async function runBotStream(
  transport: BotApiTransport,
  options: {
    readonly botId?: string | undefined;
    readonly signal: AbortSignal;
    readonly onEvent: (event: BotStreamEvent) => void;
    readonly onDisconnect: (error?: BotConversationError) => void;
    readonly onCaughtUp?: () => void;
  },
): Promise<void> {
  const { signal, botId, onEvent, onDisconnect } = options;
  let attempt = 0;
  const resume: BotResume = {
    onCaughtUp() {
      attempt = 0;
      options.onCaughtUp?.();
    },
  };
  while (!signal.aborted) {
    try {
      await streamBots(transport, {
        botId,
        signal,
        resume,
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
