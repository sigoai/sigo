import { watch, type FSWatcher } from "node:fs";
import { open } from "node:fs/promises";

import type { ConversationEntry } from "../contract/entry.ts";
import { claudeLineParser, type ClaudeLineResult } from "./agents/claude/claude-transcript.ts";

/** What one transcript line gives: entries, a record skipped on purpose, one the adapter does not know, or garbage. */
export type TranscriptLineResult = ClaudeLineResult;

export interface TranscriptTail {
  /** Every entry present when the tail started, in transcript order. */
  readonly initial: readonly ConversationEntry[];
  /** The transcript already kept failing to parse when the tail started (see `onUnreadable`). */
  readonly unreadable: boolean;
  stop(): void;
}

/**
 * Lines in a row that fail to parse before a transcript counts as unreadable (ADR-0012 fail safe): one bad line is
 * skipped, but a run of them means the agent writes a format this adapter does not know.
 */
export const UNREADABLE_LINE_RUN = 5;

/**
 * How often the tail also reads on its own: a file watch can miss a change (seen on macOS, SIGO-497's flaky feed
 * test), which would otherwise hide the line until the agent writes again.
 */
const TAIL_POLL_MS = 1000;

async function readFrom(path: string, offset: number): Promise<Buffer> {
  const handle = await open(path, "r");
  try {
    const { size } = await handle.stat();
    if (size <= offset) return Buffer.alloc(0);
    const buffer = Buffer.alloc(size - offset);
    await handle.read(buffer, 0, buffer.length, offset);
    return buffer;
  } finally {
    await handle.close();
  }
}

/**
 * Reads a transcript once, then watches it and emits only entries appended after the last complete
 * line, deduplicated by source id. A half-written trailing line waits for its newline.
 * shortcut: the initial read loads the whole file, and the feed keeps its entries for paging; read by byte range
 * from the end if transcripts grow to tens of MB.
 */
export async function startTranscriptTail(
  path: string,
  onEntries: (entries: readonly ConversationEntry[]) => void,
  {
    parse = claudeLineParser(),
    onAppend,
    onUnreadable,
  }: {
    readonly parse?: ((line: string) => TranscriptLineResult) | undefined;
    /** Complete records were appended, even if none produced a visible entry. */
    readonly onAppend?: (() => void) | undefined;
    /** Called once when the transcript turns unreadable after the tail started; nothing streams after it. */
    readonly onUnreadable?: (() => void) | undefined;
  } = {},
): Promise<TranscriptTail> {
  const seen = new Set<string>();
  let offset = 0;
  let badRun = 0;
  let unreadable = false;
  const consume = (chunk: Buffer): ConversationEntry[] => {
    const end = chunk.lastIndexOf(0x0a);
    if (end < 0) return [];
    offset += end + 1;
    const fresh: ConversationEntry[] = [];
    // Where each typed message starts in `fresh`, by the record it follows (see `branch`).
    const branches = new Map<string, number>();
    for (const line of chunk.subarray(0, end).toString("utf8").split("\n")) {
      const result = line.trim() === "" ? undefined : parse(line);
      if (result?.kind === "malformed") {
        badRun += 1;
        if (badRun >= UNREADABLE_LINE_RUN) unreadable = true;
      } else if (result) badRun = 0;
      if (result?.kind !== "entries") continue;
      if (result.branch !== undefined) {
        // Claude Code went back to this point and dropped what followed: show only the branch it went on with.
        // shortcut: only within one read (the opening read holds the whole file); a branch already streamed stays until
        // Chat opens again, unless Chat took it back itself (decision 0119 §8).
        const from = branches.get(result.branch);
        if (from !== undefined) {
          fresh.length = from;
          for (const [branch, start] of branches) if (start > from) branches.delete(branch);
        }
        branches.set(result.branch, fresh.length);
      }
      for (const entry of result.entries) {
        if (seen.has(entry.id)) continue;
        seen.add(entry.id);
        fresh.push(entry);
      }
    }
    return fresh;
  };

  const initial = consume(await readFrom(path, 0));
  const unreadableAtStart = unreadable;
  let stopped = unreadableAtStart;
  let reading = false;
  let dirty = false;
  const pump = async (): Promise<void> => {
    if (reading) {
      dirty = true;
      return;
    }
    reading = true;
    try {
      for (;;) {
        dirty = false;
        const before = offset;
        const fresh = consume(await readFrom(path, offset));
        if (unreadable && !stopped) {
          stopped = true;
          onUnreadable?.();
        }
        if (!stopped && fresh.length > 0) onEntries(fresh);
        if (!stopped && offset !== before) onAppend?.();
        if (!dirty || stopped) break;
      }
    } catch {
      // The file can disappear mid-read (session removed); the channel just stops receiving.
    } finally {
      reading = false;
    }
  };
  const watcher: FSWatcher = watch(path, () => void pump());
  const polling = setInterval(() => void pump(), TAIL_POLL_MS);
  return {
    initial,
    unreadable: unreadableAtStart,
    stop: () => {
      stopped = true;
      watcher.close();
      clearInterval(polling);
    },
  };
}
