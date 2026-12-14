import { randomUUID } from "node:crypto";

import { wrapUntrustedContent } from "@sigo/bot-tooling";

import {
  isTurnErrorCard,
  truncatePreview,
  type BotConversationItem,
  type BotDecisionCardView,
  type BotStreamEvent,
  type BotSummary,
  type SendBotMessageRequest,
  type SendBotMessageResponse,
} from "../contract.ts";
import type { BotStore } from "../infrastructure/bot-store.ts";
import { BotServiceError } from "./bot-error.ts";
import { RETRY_OPERATION_PREFIX } from "./bot-service-constants.ts";
import type { BotServiceState } from "./bot-service-state.ts";
import type { BotServiceOptions } from "./bot-service-types.ts";
import type { BotTaskOrchestrator } from "./bot-task-orchestrator.ts";
import { thrownFailure } from "./bot-turn-failure.ts";
import type { TurnLifecycle } from "./bot-turn-lifecycle.ts";
import type { TurnParts } from "./bot-turn-parts.ts";
import type { TurnSubmissions } from "./bot-turn-submissions.ts";

export interface SendDeps {
  readonly state: BotServiceState;
  readonly options: BotServiceOptions;
  readonly store: BotStore;
  readonly clock: () => number;
  readonly emit: (event: BotStreamEvent) => void;
  readonly nextRev: () => number;
  readonly reconciled: Promise<void>;
  readonly buildBrainConfig: (bot: BotSummary) => import("@sigo/bot-tooling").BrainBotConfig;
  readonly requireReadyModel: (bot: BotSummary) => Promise<void>;
  readonly getOrchestrator: () => BotTaskOrchestrator;
  readonly parts: TurnParts;
  readonly lifecycle: TurnLifecycle;
  readonly submissions: TurnSubmissions;
}

export interface SendOperations {
  sendMessage(input: SendBotMessageRequest): Promise<SendBotMessageResponse>;
  requireReadyModelForRetry(input: {
    readonly botId: string;
    readonly cardId: string;
  }): Promise<void>;
  retryTurnFromCard(card: BotDecisionCardView): Promise<void>;
  submitUserTurn(input: {
    readonly bot: BotSummary;
    readonly turnId: string;
    readonly operationId: string;
    readonly startedAt: number;
    readonly content: string;
    readonly steered: boolean;
    readonly tainted: boolean;
    readonly taintSource: string | undefined;
    readonly steerSummary: string;
    readonly retryItem?: BotConversationItem | undefined;
  }): Promise<void>;
}

export function createSendOperations(deps: SendDeps): SendOperations {
  const { state, options, store, clock, emit, nextRev, reconciled } = deps;
  async function submitUserTurn(input: {
    readonly bot: BotSummary;
    readonly turnId: string;
    readonly operationId: string;
    readonly startedAt: number;
    readonly content: string;
    readonly steered: boolean;
    readonly tainted: boolean;
    readonly taintSource: string | undefined;
    readonly steerSummary: string;
    readonly retryItem?: BotConversationItem | undefined;
  }): Promise<void> {
    const botId = input.bot.id;
    try {
      await options.engine.ensureBotSession(botId, deps.buildBrainConfig(input.bot));
      const tracker = await deps.submissions.ensureTracker(botId, input.turnId, input.startedAt);
      if (input.steered) {
        deps.parts.publishActivity(botId, tracker, {
          kind: "turn_steered",
          id: `steer_${randomUUID().slice(0, 12)}`,
          summary: `Steered active turn with: ${truncatePreview(input.steerSummary, 80)}`,
          createdAt: input.startedAt,
        });
      }
      await deps.submissions.submitTracked(input.turnId, tracker, {
        botId,
        operationId: input.operationId,
        content: input.content,
        whenBusy: "steer",
        metadata: {
          turnId: input.turnId,
          steered: input.steered,
          tainted: input.tainted,
          ...(input.taintSource !== undefined && { taintSource: input.taintSource }),
        },
      });
    } catch (error: unknown) {
      await deps.submissions.discardUnsubmittedTracker(botId, input.turnId);
      deps.lifecycle.failTurn({
        botId,
        turnId: input.turnId,
        ...thrownFailure(error),
        retryItem: input.retryItem,
      });
    }
  }

  /**
   * Retry from a turn `Error` card: run a new turn that sends the same user message again
   * (no duplicate bubble in the conversation). Never runs on its own; only the owner's Retry calls it.
   */
  async function retryTurnFromCard(card: BotDecisionCardView): Promise<void> {
    if (card.kind !== "error" || !card.payload.retryItemId) return;
    await reconciled;
    const bot = store.getBot(card.botId);
    if (!bot || bot.status !== "active") return;
    if (state.recoveryBlocked.has(bot.id)) return;
    await deps.lifecycle.waitForStop(bot.id);
    const item = deps.lifecycle.retryUserItem(card);
    if (!item) return;
    const operationId = `${RETRY_OPERATION_PREFIX}${card.id}`;
    if (store.getTurnByOperationId(operationId)) return;
    const timestamp = clock();
    const turnId = `turn_${randomUUID().slice(0, 12)}`;
    const processed = options.preprocessUserMessage?.({ bot, text: item.text, turnId });
    const runningTracker = state.activeTurns.get(card.botId);
    store.insertTurn({
      id: turnId,
      botId: card.botId,
      operationId,
      kind: "user",
      tainted: processed?.tainted === true,
      startedAt: timestamp,
    });
    deps.lifecycle.startTurnMeta({
      botId: card.botId,
      turnId,
      kind: "user",
      modelSlot: "brain",
      startedAt: timestamp,
    });
    await submitUserTurn({
      bot,
      turnId,
      operationId,
      startedAt: timestamp,
      content: processed?.content ?? item.text,
      steered: runningTracker !== undefined,
      tainted: processed?.tainted === true,
      taintSource: processed?.taintSource,
      steerSummary: item.text,
      retryItem: item,
    });
  }

  /**
   * Retry runs a new turn, so it is refused like a send while the Bot model is not `Ready`
   * (ADR-0057): the card stays open and no turn is created.
   */
  async function requireReadyModelForRetry(input: {
    readonly botId: string;
    readonly cardId: string;
  }): Promise<void> {
    const card = deps
      .getOrchestrator()
      .listDecisionCards(input.botId)
      .find((c) => c.id === input.cardId);
    if (card?.kind !== "error" || !isTurnErrorCard(card) || card.status !== "pending") return;
    if (card.payload.retryItemId === undefined) return;
    const bot = store.getBot(input.botId);
    if (bot) await deps.requireReadyModel(bot);
  }

  async function sendMessage(input: SendBotMessageRequest): Promise<SendBotMessageResponse> {
    await reconciled;
    const bot = store.getBot(input.botId);
    if (!bot) {
      throw new BotServiceError("bot_not_found", `Bot "${input.botId}" not found.`);
    }
    if (bot.status === "paused" || bot.status === "quota_exhausted") {
      throw new BotServiceError("bot_paused", `Bot "${bot.name}" is paused.`);
    }

    // Idempotent replay on operationId.
    const existingTurn = store.getTurnByOperationId(input.operationId);
    if (existingTurn) {
      const existingItem = store.findItemByTurnAndKind(
        input.botId,
        existingTurn.id,
        "user_message",
      );
      if (existingItem) {
        return {
          bot,
          turnId: existingTurn.id,
          userItem: existingItem,
          steered: existingItem.kind === "user_message" && existingItem.steered === true,
        };
      }
    }

    await deps.requireReadyModel(bot);

    const timestamp = clock();
    await deps.lifecycle.waitForStop(input.botId);
    const candidate = state.activeTurns.get(input.botId);
    const runningTracker = candidate?.finished ? undefined : candidate;
    const steered = runningTracker !== undefined;
    const turnId = `turn_${randomUUID().slice(0, 12)}`;

    let submissionContent = input.text;
    let displayText = input.text;
    let isTainted = false;
    let taintSource: string | undefined;

    if (input.untrustedSource) {
      const wrapped = wrapUntrustedContent(input.text, { source: input.untrustedSource });
      submissionContent = wrapped.wrapped;
      isTainted = true;
      taintSource = wrapped.source;
    } else if (options.preprocessUserMessage) {
      const processed = options.preprocessUserMessage({
        bot,
        text: input.text,
        turnId,
      });
      if (processed) {
        submissionContent = processed.content;
        if (processed.displayText !== undefined) {
          displayText = processed.displayText;
        }
        isTainted = processed.tainted === true;
        taintSource = processed.taintSource;
      }
    }

    const { userItem, updatedBot } = store.sqlite.transaction((tx) => {
      store.insertTurn(
        {
          id: turnId,
          botId: input.botId,
          operationId: input.operationId,
          kind: "user",
          tainted: isTainted,
          startedAt: timestamp,
        },
        tx,
      );
      if (steered && runningTracker) {
        store.incrementTurnSteering(runningTracker.turnId, tx);
        if (isTainted) {
          store.markTurnTainted(runningTracker.turnId, tx);
        }
      }
      const appended = store.appendItem(
        input.botId,
        {
          kind: "user_message",
          id: `item_${randomUUID().slice(0, 12)}`,
          turnId,
          text: displayText,
          ...(steered && { steered: true }),
          createdAt: timestamp,
        },
        {
          preview: truncatePreview(displayText),
          markRead: true,
          activityAt: timestamp,
        },
        tx,
      );
      return { userItem: appended.item, updatedBot: appended.bot };
    });

    deps.lifecycle.startTurnMeta({
      botId: input.botId,
      turnId,
      kind: "user",
      modelSlot: "brain",
      startedAt: timestamp,
    });
    emit({
      kind: "conversation_item",
      revision: nextRev(),
      botId: input.botId,
      item: userItem,
    });
    emit({
      kind: "bots_updated",
      revision: nextRev(),
      bots: store.listBots(),
    });

    await submitUserTurn({
      bot: updatedBot,
      turnId,
      operationId: input.operationId,
      startedAt: timestamp,
      content: submissionContent,
      steered,
      tainted: isTainted,
      taintSource,
      steerSummary: input.text,
    });

    return {
      bot: updatedBot,
      turnId,
      userItem,
      steered,
    };
  }

  return { sendMessage, requireReadyModelForRetry, retryTurnFromCard, submitUserTurn };
}
