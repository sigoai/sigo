import type { BrainBotConfig, BrainModelRef, BrainPromptSection } from "@sigo/bot-tooling";

import type { ActiveBotTurn, BotDocument, BotSummary } from "../contract.ts";
import type { BotFileStore } from "../infrastructure/bot-file-store.ts";
import type { BotStore } from "../infrastructure/bot-store.ts";
import type { BotServiceState } from "./bot-service-state.ts";

export interface BrainConfigDeps {
  readonly files: BotFileStore;
  readonly model: BrainModelRef;
  readonly toolPackNames: readonly string[];
  readonly getPromptSections?: ((bot: BotSummary) => readonly BrainPromptSection[]) | undefined;
}

export function buildDocuments(files: BotFileStore, bot: BotSummary): BotDocument[] {
  const soulContent = files.readDocument(bot.id, "soul") ?? "";
  const memoryContent = files.readDocument(bot.id, "memory") ?? "";
  return [
    {
      kind: "soul",
      fileName: "SOUL.md",
      content: soulContent,
      updatedAt: bot.soulUpdatedAt,
      updatedBy: bot.soulUpdatedBy,
    },
    {
      kind: "memory",
      fileName: "MEMORY.md",
      content: memoryContent,
      updatedAt: bot.memoryUpdatedAt,
      updatedBy: bot.memoryUpdatedBy,
    },
  ];
}

export function buildBrainConfig(bot: BotSummary, deps: BrainConfigDeps): BrainBotConfig {
  const soul = deps.files.readDocument(bot.id, "soul") ?? "";
  const memory = deps.files.readDocument(bot.id, "memory") ?? "";
  const sections: BrainPromptSection[] = [];
  if (soul.trim().length > 0) sections.push({ key: "soul", content: soul });
  if (memory.trim().length > 0) sections.push({ key: "memory", content: memory });
  if (deps.getPromptSections) {
    for (const extra of deps.getPromptSections(bot)) {
      if (extra.content.trim().length > 0) {
        sections.push(extra);
      }
    }
  }
  return {
    model: deps.model,
    instructions: `You are ${bot.name}, a Sigo Bot operating in a single continuous conversation.`,
    sections,
    toolPackNames: deps.toolPackNames,
  };
}

export function activeTurnSnapshot(
  state: BotServiceState,
  store: BotStore,
  botId: string,
): ActiveBotTurn | null {
  if (state.recoveryBlocked.has(botId)) return null;
  const tracker = state.activeTurns.get(botId);
  if (tracker) {
    return tracker.finished
      ? null
      : {
          turnId: tracker.turnId,
          startedAt: tracker.startedAt,
          parts: [...tracker.parts.values()],
        };
  }
  if (state.turnTrackers.has(botId)) return null;
  const running = store.getRunningTurn(botId);
  return running ? { turnId: running.id, startedAt: running.startedAt, parts: [] } : null;
}
