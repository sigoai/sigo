import { randomBytes, randomUUID } from "node:crypto";

import {
  buildInitialMemoryMarkdown,
  buildInitialSoulMarkdown,
  buildOpeningAssistantMessage,
  countMemoryNotes,
  formatBotCreatedNotice,
  truncatePreview,
  type BotDocument,
  type BotDocumentKind,
  type BotStreamEvent,
  type BotSummary,
  type CreateBotRequest,
  type CreateBotResponse,
  type GetBotResponse,
  type SaveBotDocumentResponse,
} from "../contract.ts";
import type { BotStore } from "../infrastructure/bot-store.ts";
import type { activeTurnSnapshot, buildBrainConfig } from "./bot-service-documents.ts";
import type { BotServiceState } from "./bot-service-state.ts";
import type { BotServiceOptions } from "./bot-service-types.ts";
import type { BotTaskOrchestrator } from "./bot-task-orchestrator.ts";

export interface BotQueryDeps {
  readonly state: BotServiceState;
  readonly options: BotServiceOptions;
  readonly store: BotStore;
  readonly clock: () => number;
  readonly emit: (event: BotStreamEvent) => void;
  readonly nextRev: () => number;
  readonly getOrchestrator: () => BotTaskOrchestrator;
  readonly buildDocuments: (bot: BotSummary) => BotDocument[];
  readonly buildBrainConfig: (bot: BotSummary) => ReturnType<typeof buildBrainConfig>;
  readonly activeTurnSnapshot: (botId: string) => ReturnType<typeof activeTurnSnapshot>;
}

export interface BotQueries {
  listBots(): BotSummary[];
  getBot(botId: string): GetBotResponse | undefined;
  createBot(input: CreateBotRequest): Promise<CreateBotResponse>;
  getDocument(botId: string, kind: BotDocumentKind): BotDocument | undefined;
  saveDocument(
    botId: string,
    kind: BotDocumentKind,
    content: string,
  ): Promise<SaveBotDocumentResponse | undefined>;
}

export function createBotQueries(deps: BotQueryDeps): BotQueries {
  const { options, store, clock, emit, nextRev } = deps;

  function listBots(): BotSummary[] {
    return store.listBots();
  }

  function getBot(botId: string): GetBotResponse | undefined {
    const bot = store.getBot(botId);
    if (!bot) return undefined;
    return {
      bot,
      items: store.listItems(botId),
      documents: deps.buildDocuments(bot),
      tasks: deps.getOrchestrator().listTasks(botId),
      decisionCards: deps.getOrchestrator().listDecisionCards(botId),
      delegatedAnswers: deps.getOrchestrator().listDelegatedAnswers(botId),
      proofs: deps.getOrchestrator().listDeliveryProofs(botId),
      activeTurn: deps.activeTurnSnapshot(botId),
      ...(options.modelReadiness !== undefined && {
        modelReadiness: options.modelReadiness(botId),
      }),
    };
  }

  async function createBot(input: CreateBotRequest): Promise<CreateBotResponse> {
    const timestamp = clock();
    const botId = `bot_${randomBytes(6).toString("hex")}`;
    const runtime = input.runtime ?? "local";
    const agentDriver = input.agentDriver ?? "claude-code";
    const responsibility = input.responsibility?.trim() ?? "";

    const soulContent = buildInitialSoulMarkdown({
      name: input.name,
      preset: input.preset,
      responsibility,
      importedSoul: input.imports?.soul,
      importedAgents: input.imports?.agents,
    });
    const memoryContent = buildInitialMemoryMarkdown(input.imports?.memory);
    const memoryNoteCount = countMemoryNotes(memoryContent);

    options.files.writeDocument(botId, "soul", soulContent);
    options.files.writeDocument(botId, "memory", memoryContent);

    const openingTurnId = `turn_${randomUUID().slice(0, 12)}`;
    const createdNoticeText = formatBotCreatedNotice(runtime, options.environmentName);
    const openingText = buildOpeningAssistantMessage(input.name);

    const { bot, items } = store.sqlite.transaction((tx) => {
      store.insertBot(
        {
          id: botId,
          environmentId: options.environmentId,
          name: input.name,
          preset: input.preset,
          avatar: input.avatar,
          responsibility,
          runtime,
          agentDriver,
          status: "active",
          now: timestamp,
          memoryNoteCount,
        },
        tx,
      );

      const notice = store.appendItem(
        botId,
        {
          kind: "system_notice",
          id: `item_${randomUUID().slice(0, 12)}`,
          code: "created",
          text: createdNoticeText,
          createdAt: timestamp,
        },
        { markRead: true, activityAt: timestamp },
        tx,
      );

      const greeting = store.appendItem(
        botId,
        {
          kind: "assistant_message",
          id: `item_${randomUUID().slice(0, 12)}`,
          turnId: openingTurnId,
          parts: [{ id: "reply", kind: "text", text: openingText }],
          createdAt: timestamp,
        },
        {
          preview: truncatePreview(openingText),
          markRead: true,
          activityAt: timestamp,
        },
        tx,
      );

      return { bot: greeting.bot, items: [notice.item, greeting.item] };
    });

    await options.onBotCreated?.(bot);
    await options.engine.ensureBotSession(botId, deps.buildBrainConfig(bot)).catch(() => {
      // Model/CLI may not be ready yet; sendMessage validates and ensures the session before running turns.
    });

    emit({
      kind: "bots_updated",
      revision: nextRev(),
      bots: listBots(),
    });

    return {
      bot,
      items,
      documents: deps.buildDocuments(bot),
      ...(options.modelReadiness !== undefined && {
        modelReadiness: options.modelReadiness(botId),
      }),
    };
  }

  function getDocument(botId: string, kind: BotDocumentKind): BotDocument | undefined {
    const bot = store.getBot(botId);
    if (!bot) return undefined;
    const docs = deps.buildDocuments(bot);
    return docs.find((doc) => doc.kind === kind);
  }

  async function saveDocument(
    botId: string,
    kind: BotDocumentKind,
    content: string,
  ): Promise<SaveBotDocumentResponse | undefined> {
    const existing = store.getBot(botId);
    if (!existing) return undefined;
    const timestamp = clock();
    options.files.writeDocument(botId, kind, content);
    const noteCount = kind === "memory" ? countMemoryNotes(content) : undefined;
    const updated = store.recordDocumentSaved(botId, kind, "user", timestamp, noteCount);
    if (!updated) return undefined;

    await options.engine.ensureBotSession(botId, deps.buildBrainConfig(updated)).catch(() => {
      // Best-effort prompt refresh; sendMessage validates and ensures the session before running turns.
    });

    const documents = deps.buildDocuments(updated);
    const doc = documents.find((item) => item.kind === kind);
    if (!doc) return undefined;

    emit({
      kind: "documents_updated",
      revision: nextRev(),
      botId,
      documents,
      bot: updated,
    });
    emit({
      kind: "bots_updated",
      revision: nextRev(),
      bots: listBots(),
    });

    return { document: doc, bot: updated };
  }

  return { listBots, getBot, createBot, getDocument, saveDocument };
}
