import type { ConversationEntry } from "../contract/entry.ts";
import { MAX_CONVERSATIONS_MESSAGE_BYTES } from "../contract/protocol.ts";

// Every frame the channel sends must stay under the message limit: the client rejects an oversized frame and the
// whole channel, with every open conversation, ends with a protocol error. Entries are measured as they serialize.

/** Room kept for the frame envelope around `entries` (`id`, `op`, `conversationId`, brackets). */
const ENVELOPE_BYTES = 1024;
/** Bytes the `entries` array of one frame may take. */
export const FRAME_ENTRIES_BUDGET: number = MAX_CONVERSATIONS_MESSAGE_BYTES - ENVELOPE_BYTES;
const TRUNCATED_MARKER = "\n\n[Truncated: too long to show in Chat]";
const encoder = new TextEncoder();

/** Serialized size of one entry inside a frame's `entries` array, including its separating comma. */
function entryBytes(entry: ConversationEntry): number {
  return encoder.encode(JSON.stringify(entry)).byteLength + 1;
}

/** Shortens an entry's text so it fits in a frame on its own; returns it unchanged when it already fits. */
export function fitEntry(
  entry: ConversationEntry,
  budget: number = FRAME_ENTRIES_BUDGET,
): ConversationEntry {
  // A permission request and a plan have no free text to shorten; their fields are bounded.
  if (entryBytes(entry) <= budget || entry.kind === "permission" || entry.kind === "plan")
    return entry;
  // Longest prefix that still fits, found by bisection and measured each time, since JSON escaping varies.
  let low = 0;
  let high = entry.text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const candidate = { ...entry, text: entry.text.slice(0, middle) + TRUNCATED_MARKER };
    if (entryBytes(candidate) <= budget) low = middle;
    else high = middle - 1;
  }
  // Never end on the first half of a surrogate pair.
  const last = entry.text.charCodeAt(low - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? low - 1 : low;
  return { ...entry, text: entry.text.slice(0, end) + TRUNCATED_MARKER };
}

/**
 * The newest entries, at most `count`, that fit in one frame together, in transcript order. A subagent's nested
 * entries come along with their call without counting, so a busy subagent does not crowd out the conversation.
 */
export function latestWithinBudget(
  entries: readonly ConversationEntry[],
  count: number,
  budget: number = FRAME_ENTRIES_BUDGET,
): ConversationEntry[] {
  const picked: ConversationEntry[] = [];
  let counted = 0;
  let used = 0;
  for (const original of entries.toReversed()) {
    const nested = "parent" in original && original.parent !== undefined;
    if (!nested && counted >= count) break;
    const entry = fitEntry(original, budget);
    const size = entryBytes(entry);
    if (used + size > budget) break;
    used += size;
    if (!nested) counted += 1;
    picked.push(entry);
  }
  return picked.toReversed();
}

/** Splits entries into consecutive groups that each fit in one frame, keeping transcript order. */
export function chunkWithinBudget(
  entries: readonly ConversationEntry[],
  budget: number = FRAME_ENTRIES_BUDGET,
): ConversationEntry[][] {
  const chunks: ConversationEntry[][] = [];
  let current: ConversationEntry[] = [];
  let used = 0;
  for (const original of entries) {
    const entry = fitEntry(original, budget);
    const size = entryBytes(entry);
    if (current.length > 0 && used + size > budget) {
      chunks.push(current);
      current = [];
      used = 0;
    }
    current.push(entry);
    used += size;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}
