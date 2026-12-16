import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { z } from "zod";

import type { ConversationEntry } from "../../../contract/entry.ts";
import { startTranscriptTail, type TranscriptTail } from "../../transcript-tail.ts";
import { parseClaudeLine } from "./claude-transcript.ts";

// Claude Code writes each subagent to `<session>/subagents/agent-<id>.jsonl`, with a `.meta.json` naming the Agent
// call that started it (decision 0089). A conversation's tail follows those files too, so Chat can nest what each
// subagent does under its call.

const metaSchema = z.looseObject({
  toolUseId: z.string().min(1).max(256),
  spawnDepth: z.number().int().optional(),
  finished: z.boolean().optional(),
});

/** How long a subagent's file is looked for after its call shows up. */
const FIND_SUBAGENT_MS = 30_000;

interface SubagentFile {
  readonly toolUseId: string;
  readonly path: string;
  readonly finished: boolean;
}

/**
 * The subagents of the conversation in `transcriptPath` that the main agent started itself. Subagents of subagents are
 * left out: their nested rows do not open.
 */
async function listSubagents(transcriptPath: string): Promise<SubagentFile[]> {
  const dir = join(transcriptPath.replace(/\.jsonl$/, ""), "subagents");
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    // No subagent has run in this conversation yet.
    return [];
  }
  const files = await Promise.all(
    names
      .filter((name) => /^agent-[\w-]+\.meta\.json$/.test(name))
      .map(async (name): Promise<SubagentFile | undefined> => {
        const json = await readFile(join(dir, name), "utf8").then(
          (text): unknown => JSON.parse(text),
          () => undefined,
        );
        const meta = metaSchema.safeParse(json);
        if (!meta.success || (meta.data.spawnDepth ?? 1) > 1) return undefined;
        return {
          toolUseId: meta.data.toolUseId,
          path: join(dir, name.replace(/\.meta\.json$/, ".jsonl")),
          finished: meta.data.finished === true,
        };
      }),
  );
  return files.filter((file) => file !== undefined);
}

function startSubagentTail(
  file: SubagentFile,
  onEntries: (entries: readonly ConversationEntry[]) => void,
): Promise<TranscriptTail> {
  return startTranscriptTail(file.path, onEntries, {
    parse: (line) => parseClaudeLine(line, { parent: file.toolUseId }),
  });
}

/**
 * Tails a conversation's transcript and the files of its subagents. `initial` places each subagent's entries right
 * after the call that started it; later ones stream as they are written, including subagents started meanwhile.
 * shortcut: a subagent started just before the tail whose file is not written yet is not followed; poll for it if
 * that race shows up.
 */
export async function startConversationTail(
  transcriptPath: string,
  onEntries: (entries: readonly ConversationEntry[]) => void,
  pollMs: number,
  /** The conversation's own transcript turned unreadable (see `startTranscriptTail`). */
  onUnreadable?: () => void,
): Promise<TranscriptTail> {
  let stopped = false;
  const tails = new Map<string, TranscriptTail>();

  /** Starts tailing the subagent of call `toolUseId` once Claude writes its file. */
  async function follow(toolUseId: string): Promise<void> {
    const until = Date.now() + FIND_SUBAGENT_MS;
    for (;;) {
      if (stopped || tails.has(toolUseId) || Date.now() >= until) return;
      const file = (await listSubagents(transcriptPath)).find(
        (candidate) => candidate.toolUseId === toolUseId,
      );
      if (file) {
        if (stopped || tails.has(toolUseId)) return;
        const tail = await startSubagentTail(file, onEntries);
        if (stopped) return tail.stop();
        tails.set(toolUseId, tail);
        if (tail.initial.length > 0) onEntries(tail.initial);
        return;
      }
      await sleep(pollMs);
    }
  }

  const main = await startTranscriptTail(
    transcriptPath,
    (entries) => {
      onEntries(entries);
      for (const entry of entries) {
        if (entry.kind === "tool_call" && entry.tool === "agent" && !entry.parent) {
          // A file that never appears (the call failed) just stops being looked for.
          void follow(entry.toolUseId).catch(() => undefined);
        }
      }
    },
    { onUnreadable },
  );

  const nested = new Map<string, readonly ConversationEntry[]>();
  for (const file of await listSubagents(transcriptPath)) {
    // Started meanwhile and already followed from its call.
    if (tails.has(file.toolUseId)) continue;
    const tail = await startSubagentTail(file, onEntries);
    nested.set(file.toolUseId, tail.initial);
    // A finished subagent writes no more.
    if (file.finished || stopped) tail.stop();
    else tails.set(file.toolUseId, tail);
  }
  const initial = main.initial.flatMap((entry) =>
    entry.kind === "tool_call" && entry.tool === "agent"
      ? [entry, ...(nested.get(entry.toolUseId) ?? [])]
      : [entry],
  );

  return {
    initial,
    unreadable: main.unreadable,
    stop() {
      stopped = true;
      main.stop();
      for (const tail of tails.values()) tail.stop();
    },
  };
}
