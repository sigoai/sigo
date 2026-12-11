import { open } from "node:fs/promises";

import type {
  ConversationConfigFailure,
  ConversationConfigOption,
  ConversationSendFailure,
} from "../contract.ts";

// The settings Chat shows for an agent that types into its terminal (Claude Code, Codex; decision 0114): read from
// what the agent keeps, again as its record grows, and applied with the agent's own commands.

/** How far back from the end of a record the current settings are looked for. */
const TAIL_BYTES = 512 * 1024;

/** The complete lines of the last `TAIL_BYTES` of a record, newest first; a missing file has none. */
export async function lastLines(path: string): Promise<string[]> {
  const handle = await open(path, "r").catch(() => undefined);
  if (!handle) return [];
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - TAIL_BYTES);
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);
    const lines = buffer.toString("utf8").split("\n");
    // The first line of a cut read is only the end of a record.
    if (start > 0) lines.shift();
    return lines.toReversed();
  } finally {
    await handle.close();
  }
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
