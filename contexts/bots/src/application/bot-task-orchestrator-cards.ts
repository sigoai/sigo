import { randomUUID } from "node:crypto";

import { computeIntentHash } from "@sigo/decision-protocol";

import {
  truncatePreview,
  type BotConversationItem,
  type BotDecisionCardView,
  type BotSummary,
  type BotTask,
  type CorrectDelegatedAnswerRequest,
  type CorrectDelegatedAnswerResponse,
  type UpdateBotPolicyRequest,
} from "../contract.ts";
import type { OrchestratorState } from "./bot-task-orchestrator-tasks.ts";
import type {
  OpenDecisionCardInput,
  BotTaskOrchestratorDeps,
} from "./bot-task-orchestrator-types.ts";
import {
  defaultDecisionTitle,
  extractTaskIds,
  normalizeGuardrails,
  toDecisionCardView,
} from "./bot-task-orchestrator-view.ts";

export interface CardOperations {
  invalidateTaskPendingCards(botId: string, taskId: string, staleReason: string): void;
  openDecisionCard(input: OpenDecisionCardInput): {
    readonly created: boolean;
    readonly card: BotDecisionCardView;
  };
  expireDecisionCard(
    botId: string,
    cardId: string,
    staleReason: string,
  ): BotDecisionCardView | undefined;
  correctDelegatedAnswer(
    input: CorrectDelegatedAnswerRequest,
  ): Promise<CorrectDelegatedAnswerResponse | undefined>;
  updatePolicy(input: UpdateBotPolicyRequest): BotSummary | undefined;
  recoverPendingDecisions(): void;
}

export function createCardOperations(
  deps: BotTaskOrchestratorDeps,
  state: OrchestratorState,
): CardOperations {
  function invalidateTaskPendingCards(botId: string, taskId: string, staleReason: string): void {
    const pending = deps.decisionStore.list({ scopeId: botId, status: "pending" });
    for (const card of pending) {
      const ids = extractTaskIds(card.payload);
      if (ids.taskId !== taskId) continue;
      expireDecisionCard(botId, card.id, staleReason);
    }
  }

  function openDecisionCard(input: OpenDecisionCardInput): {
    readonly created: boolean;
    readonly card: BotDecisionCardView;
  } {
    const timestamp = deps.now();
    const intentHash = computeIntentHash({
      kind: input.kind,
      intentKey: input.intentKey ?? input.payload,
    });

    const { created, card, item, updatedTask } = deps.store.sqlite.transaction((tx) => {
      const createdRes = deps.decisionStore.create(
        {
          scopeId: input.botId,
          kind: input.kind,
          intentHash,
          payload: input.payload,
          ...(input.expiresAt !== undefined && { expiresAt: input.expiresAt }),
          now: timestamp,
        },
        tx,
      );
      const view = toDecisionCardView(createdRes.card, state.staleReasons);
      let appendedItem: BotConversationItem | undefined;
      let taskAfter: BotTask | undefined;
      if (createdRes.created) {
        const ids = extractTaskIds(input.payload);
        if (ids.taskId) {
          taskAfter = deps.taskStore.updateTask(
            ids.taskId,
            { status: "needs_you", waitingReason: null, updatedAt: timestamp },
            tx,
          );
        }
        const appended = deps.store.appendItem(
          input.botId,
          {
            kind: "decision_card",
            id: `item_${randomUUID().slice(0, 12)}`,
            cardId: view.id,
            ...(ids.taskId !== undefined && { taskId: ids.taskId }),
            ...(ids.taskNumber !== undefined && { taskNumber: ids.taskNumber }),
            createdAt: timestamp,
          },
          {
            preview: truncatePreview(`${view.kind}: ${defaultDecisionTitle(view)}`),
            activityAt: timestamp,
          },
          tx,
        );
        appendedItem = appended.item;
        deps.taskStore.syncBotTaskCounts(input.botId, tx);
      }
      return {
        created: createdRes.created,
        card: view,
        item: appendedItem,
        updatedTask: taskAfter,
      };
    });

    const bot = deps.store.getBot(input.botId);
    if (bot) {
      if (item) {
        deps.emit({
          kind: "conversation_item",
          revision: deps.nextRev(),
          botId: input.botId,
          item,
        });
      }
      deps.emit({
        kind: "decision_card_updated",
        revision: deps.nextRev(),
        botId: input.botId,
        card,
        bot,
      });
      if (updatedTask) {
        deps.emit({
          kind: "task_updated",
          revision: deps.nextRev(),
          botId: input.botId,
          task: updatedTask,
          bot,
        });
      }
      deps.emit({
        kind: "bots_updated",
        revision: deps.nextRev(),
        bots: deps.listBots(),
      });
    }

    return { created, card };
  }

  function expireDecisionCard(
    botId: string,
    cardId: string,
    staleReason: string,
  ): BotDecisionCardView | undefined {
    const existing = deps.decisionStore.get(cardId);
    if (!existing || existing.scopeId !== botId || existing.status !== "pending") return undefined;
    const timestamp = deps.now();
    state.staleReasons.set(cardId, staleReason);
    const settled = deps.store.sqlite.transaction((tx) => {
      const res = deps.decisionStore.supersede(
        {
          id: cardId,
          expectedVersion: existing.version,
          supersededBy: staleReason,
          now: timestamp,
        },
        tx,
      );
      deps.taskStore.syncBotTaskCounts(botId, tx);
      return res;
    });
    if (!settled.ok) return undefined;
    const view = toDecisionCardView(settled.card, state.staleReasons);
    const bot = deps.store.getBot(botId);
    if (bot) {
      deps.emit({
        kind: "decision_card_updated",
        revision: deps.nextRev(),
        botId,
        card: view,
        bot,
      });
      deps.emit({
        kind: "bots_updated",
        revision: deps.nextRev(),
        bots: deps.listBots(),
      });
    }
    return view;
  }

  async function correctDelegatedAnswer(
    input: CorrectDelegatedAnswerRequest,
  ): Promise<CorrectDelegatedAnswerResponse | undefined> {
    const existing = deps.taskStore.getDelegatedAnswer(input.delegatedAnswerId);
    if (!existing || existing.botId !== input.botId) return undefined;
    const timestamp = deps.now();

    const { updated, updatedItem, bot } = deps.store.sqlite.transaction((tx) => {
      const next = deps.taskStore.correctDelegatedAnswer(
        input.delegatedAnswerId,
        input.correction,
        timestamp,
        tx,
      );
      if (!next) return { updated: undefined, updatedItem: undefined, bot: undefined };
      const patchedItem = deps.store.updateDelegatedAnswerInActivityItems(
        input.botId,
        input.delegatedAnswerId,
        input.correction,
        tx,
      );
      const currentBot = deps.store.getBot(input.botId, tx);
      return { updated: next, updatedItem: patchedItem, bot: currentBot };
    });

    if (!updated || !bot) return undefined;

    const task = deps.taskStore.getTask(updated.taskId);
    let routedToTerminal = false;
    if (task?.activeTerminal && deps.runPort) {
      const delivered = await deps.runPort
        .sendRunInput({
          terminal: task.activeTerminal,
          text: input.correction,
          pressEnter: true,
        })
        .catch(() => ({ sent: false }));
      routedToTerminal = delivered.sent;
    }

    deps.emit({
      kind: "delegated_answer_updated",
      revision: deps.nextRev(),
      botId: input.botId,
      delegatedAnswer: updated,
      ...(updatedItem !== undefined && { updatedItem }),
      bot,
    });
    deps.emit({
      kind: "bots_updated",
      revision: deps.nextRev(),
      bots: deps.listBots(),
    });

    return { bot, delegatedAnswer: updated, routedToTerminal };
  }

  function updatePolicy(input: UpdateBotPolicyRequest): BotSummary | undefined {
    const existing = deps.store.getBot(input.botId);
    if (!existing) return undefined;
    const timestamp = deps.now();
    const nextGuardrails =
      input.guardrails !== undefined ? normalizeGuardrails(input.guardrails) : undefined;
    deps.taskStore.updateBotPolicy(input.botId, {
      ...(input.autonomyLevel !== undefined && { autonomyLevel: input.autonomyLevel }),
      ...(nextGuardrails !== undefined && { guardrails: nextGuardrails }),
      now: timestamp,
    });
    const updated = deps.store.getBot(input.botId);
    if (!updated) return undefined;
    deps.emit({
      kind: "bots_updated",
      revision: deps.nextRev(),
      bots: deps.listBots(),
    });
    return updated;
  }

  function recoverPendingDecisions(): void {
    const now = deps.now();
    deps.decisionStore.recoverPending(now, {
      onExpired(card) {
        state.staleReasons.set(card.id, "Expired · deadline passed");
        deps.taskStore.syncBotTaskCounts(card.scopeId);
      },
      onPending(card) {
        deps.taskStore.syncBotTaskCounts(card.scopeId);
      },
    });
  }

  return {
    invalidateTaskPendingCards,
    openDecisionCard,
    expireDecisionCard,
    correctDelegatedAnswer,
    updatePolicy,
    recoverPendingDecisions,
  };
}
