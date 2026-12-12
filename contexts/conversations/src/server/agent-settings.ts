import { open } from "node:fs/promises";

import type {
  ConversationConfigFailure,
  ConversationConfigOption,
  ConversationSendFailure,
} from "../contract.ts";

// The settings Chat shows for an agent that types into its terminal (Claude Code, Codex; decision 0114): read from
// what the agent keeps, again as its record grows, and applied with the agent's own commands.

/** How much of a transcript is read at a time. */
const CHUNK_BYTES = 1024 * 1024;

/** Reads complete records once per transcript, then follows only newly appended lines. */
export function settingsReader<T>(
  initial: T,
  update: (line: string, current: T) => T,
): (transcriptPath: string) => Promise<T> {
  let path: string | undefined;
  let offset = 0;
  let current: T = initial;
  async function read(transcriptPath: string): Promise<T> {
    if (transcriptPath !== path) [path, offset, current] = [transcriptPath, 0, initial];
    const handle = await open(transcriptPath, "r").catch(() => undefined);
    if (!handle) return current;
    try {
      const { size } = await handle.stat();
      if (size < offset) [offset, current] = [0, initial];
      let carried = Buffer.alloc(0);
      while (offset + carried.length < size) {
        const chunk = Buffer.alloc(Math.min(CHUNK_BYTES, size - offset - carried.length));
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, offset + carried.length);
        if (bytesRead === 0) break;
        const bytes = Buffer.concat([carried, chunk.subarray(0, bytesRead)]);
        // Only complete lines: a record still being written is read again next time.
        const end = bytes.lastIndexOf(0x0a) + 1;
        for (const line of bytes.subarray(0, end).toString("utf8").split("\n"))
          current = update(line, current);
        offset += end;
        carried = bytes.subarray(end);
      }
      return current;
    } finally {
      await handle.close();
    }
  }
  let turn: Promise<unknown> = Promise.resolve();
  return (transcriptPath) => {
    const next = turn.then(() => read(transcriptPath));
    turn = next.catch(() => undefined);
    return next;
  };
}

export function parseJson(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

/** A choice the agent offers for one of its settings; a value from Chat is applied only when it is one of these. */
export function offered(
  settings: readonly ConversationConfigOption[],
  configId: string,
  value: string,
): ConversationConfigOption | undefined {
  const setting = settings.find((option) => option.id === configId);
  return setting?.choices.some((choice) => choice.value === value) ? setting : undefined;
}

/** What typing a setting's command into the terminal means for the setting. */
export function configOutcome(
  sent: "sent" | ConversationSendFailure,
): "set" | ConversationConfigFailure {
  if (sent === "sent") return "set";
  if (sent === "forbidden" || sent === "not_open") return sent;
  return sent === "unknown" ? "unknown" : "failed";
}

export interface AgentSettingsFollower {
  /** The settings as last read. */
  current(): readonly ConversationConfigOption[];
  /** Reads them again; `onConfig` hears only of a change. Calls made while one waits share it. */
  refresh(): Promise<void>;
}

export function followAgentSettings(
  read: () => Promise<readonly ConversationConfigOption[]>,
  onConfig: (options: readonly ConversationConfigOption[]) => void,
): AgentSettingsFollower {
  let current: readonly ConversationConfigOption[] = [];
  let shown = "[]";
  let queue = Promise.resolve();
  let waiting = false;
  return {
    current: () => current,
    refresh() {
      if (waiting) return queue;
      waiting = true;
      queue = queue.then(async () => {
        waiting = false;
        // A source that cannot be read keeps what was shown; the next change reads it again.
        const next = await read().catch(() => current);
        const key = JSON.stringify(next);
        if (key === shown) return;
        shown = key;
        current = next;
        onConfig(next);
      });
      return queue;
    },
  };
}
