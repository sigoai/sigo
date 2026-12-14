import { z } from "zod";

import type { ConversationEntry } from "./contract/entry.ts";

export type ConversationDisplayMode = "metadata" | "text";

export interface ConversationDisplayMessage {
  id: string;
  kind: "user" | "assistant";
  text: string;
  at?: string | undefined;
}

export interface ConversationDisplaySnapshot {
  conversationId: string;
  entries: ConversationDisplayMessage[];
  count: number;
}

const message: z.ZodType<ConversationDisplayMessage> = z.strictObject({
  id: z.string().max(500),
  kind: z.enum(["user", "assistant"]),
  text: z.string().max(8000),
  at: z.string().max(100).optional(),
});

export const conversationDisplaySnapshotSchema: z.ZodType<ConversationDisplaySnapshot> =
  z.strictObject({
    conversationId: z.string().max(500),
    entries: z.array(message).max(100),
    count: z.number().int().nonnegative(),
  });

const encoder = new TextEncoder();

function boundDisplayMessages(
  entries: readonly ConversationDisplayMessage[],
): ConversationDisplayMessage[] {
  const kept: ConversationDisplayMessage[] = [];
  let bytes = 0;
  for (let index = entries.length - 1; index >= 0 && kept.length < 100; index--) {
    const entry = entries[index];
    if (!entry) continue;
    bytes += encoder.encode(JSON.stringify(entry)).byteLength;
    if (bytes > 120 * 1024) break;
    kept.push(entry);
  }
  return kept.toReversed();
}

/** Strip non-display entries and content before values or hashes enter the display replay. */
export function conversationDisplayMessages(
  entries: readonly ConversationEntry[],
  mode: ConversationDisplayMode,
): ConversationDisplayMessage[] {
  const messages: ConversationDisplayMessage[] = [];
  for (const entry of entries) {
    if (entry.kind !== "user" && entry.kind !== "assistant") continue;
    const normalized = message.safeParse({
      id: entry.id,
      kind: entry.kind,
      text: mode === "text" ? entry.text.slice(0, 8000) : "",
      ...(entry.at !== undefined && { at: entry.at }),
    });
    if (normalized.success) messages.push(normalized.data);
  }
  return messages;
}

export function projectConversationDisplay(
  conversationId: string,
  entries: readonly ConversationEntry[],
  mode: ConversationDisplayMode,
): ConversationDisplaySnapshot {
  const messages = conversationDisplayMessages(entries, mode);
  return {
    conversationId,
    entries: mode === "text" ? boundDisplayMessages(messages) : [],
    count: messages.length,
  };
}

export function appendConversationDisplay(
  previous: ConversationDisplaySnapshot,
  next: ConversationDisplaySnapshot,
): ConversationDisplaySnapshot {
  const seen = new Set(previous.entries.map(({ id }) => id));
  return {
    conversationId: previous.conversationId,
    entries: boundDisplayMessages([
      ...previous.entries,
      ...next.entries.filter(({ id }) => !seen.has(id)),
    ]),
    count: previous.count + next.count,
  };
}
