import { randomUUID } from "node:crypto";

import {
  truncatePreview,
  type AnswerDecisionCardRequest,
  type AnswerDecisionCardResponse,
  type BotConversationItem,
  type BotTask,
  type ReplyDecisionCardRequest,
  type ReplyDecisionCardResponse,
} from "../contract.ts";
import type { CardOperations } from "./bot-task-orchestrator-cards.ts";
import type { OrchestratorState, TaskOperations } from "./bot-task-orchestrator-tasks.ts";
import type { BotTaskOrchestratorDeps } from "./bot-task-orchestrator-types.ts";
import {
  answerToRun,
  defaultDecisionTitle,
  toDecisionCardView,
} from "./bot-task-orchestrator-view.ts";

export interface AnswerOperations {
  answerDecisionCard(
    input: AnswerDecisionCardRequest,
    actorLabel: string,
  ): Promise<AnswerDecisionCardResponse>;
  replyToDecisionCard(
    input: ReplyDecisionCardRequest,
    actorLabel?: string,
  ): Promise<ReplyDecisionCardResponse>;
}

export function createAnswerOperations(
  deps: BotTaskOrchestratorDeps,
  state: OrchestratorState,
  getTasks: () => TaskOperations,
  getCards: () => CardOperations,
): AnswerOperations {
  async function answerDecisionCard(
    input: AnswerDecisionCardRequest,
    actorLabel: string,
  ): Promise<AnswerDecisionCardResponse> {
    const timestamp = deps.now();
    const answeredBy = input.deviceLabel?.trim() || actorLabel;

    if (deps.beforeDecisionSettled) {
      const preflight = deps.decisionStore.get(input.cardId);
      if (
        preflight &&
        preflight.scopeId === input.botId &&
        preflight.status === "pending" &&
        preflight.version === input.expectedVersion
      ) {
        const preflightView = toDecisionCardView(preflight, state.staleReasons);
        const check = await deps.beforeDecisionSettled(preflightView, input.answer);
        if (!check.ok) {
          const staleCard = getCards().expireDecisionCard(
            input.botId,
            input.cardId,
            check.staleReason,
          );
          return {
            ok: false,
            reason: "conflict",
            detail: check.staleReason,
            ...(staleCard !== undefined && { card: staleCard }),
          };
        }
      }
    }

    const txResult = deps.store.sqlite.transaction((tx) => {
      const existing = deps.decisionStore.get(input.cardId, tx);
      if (!existing || existing.scopeId !== input.botId) {
        return { ok: false as const, reason: "not_found" as const };
      }

      const settled = deps.decisionStore.answer(
        {
          id: input.cardId,
          expectedVersion: input.expectedVersion,
          answer: input.answer,
          answeredBy,
          now: timestamp,
        },
        tx,
      );

      if (!settled.ok) {
        const currentView = settled.current
          ? toDecisionCardView(settled.current, state.staleReasons)
          : undefined;
        return {
          ok: false as const,
          reason: settled.reason === "unknown_kind" ? ("invalid_answer" as const) : settled.reason,
          ...(settled.detail !== undefined && { detail: settled.detail }),
          ...(currentView !== undefined && { card: currentView }),
        };
      }

      const view = toDecisionCardView(settled.card, state.staleReasons);
      let updatedTask: BotTask | undefined;
      if (view.taskId) {
        if (view.kind === "error" && view.answer?.decision === "cancel_task") {
          updatedTask = deps.taskStore.updateTask(
            view.taskId,
            { status: "canceled", completedAt: timestamp, updatedAt: timestamp },
            tx,
          );
        } else if (view.kind === "guardrail" && view.answer?.decision === "reject") {
          updatedTask = deps.taskStore.updateTask(
            view.taskId,
            { status: "in_progress", updatedAt: timestamp },
            tx,
          );
        } else if (view.kind === "delivery" && view.answer?.decision === "approve_merge") {
          updatedTask = deps.taskStore.updateTask(
            view.taskId,
            { status: "done", read: true, completedAt: timestamp, updatedAt: timestamp },
            tx,
          );
        } else {
          updatedTask = deps.taskStore.updateTask(
            view.taskId,
            { status: "in_progress", waitingReason: null, updatedAt: timestamp },
            tx,
          );
        }
      }

      deps.taskStore.syncBotTaskCounts(input.botId, tx);
      let changeFeedbackItem: BotConversationItem | undefined;
      if (view.kind === "delivery" && view.answer?.decision === "request_changes") {
        const turnId = `turn_${randomUUID().slice(0, 12)}`;
        const appended = deps.store.appendItem(
          input.botId,
          {
            kind: "user_message",
            id: `item_${randomUUID().slice(0, 12)}`,
            turnId,
            text: view.answer.note,
            replyToCardId: view.id,
            ...(view.taskNumber !== undefined && { replyToTaskNumber: view.taskNumber }),
            replyToTitle: defaultDecisionTitle(view),
            createdAt: timestamp,
          },
          {
            preview: truncatePreview(view.answer.note),
            markRead: true,
            activityAt: timestamp,
          },
          tx,
        );
        changeFeedbackItem = appended.item;
      }
      const bot = deps.store.getBot(input.botId, tx);
      if (!bot) return { ok: false as const, reason: "not_found" as const };
      return { ok: true as const, card: view, bot, task: updatedTask, changeFeedbackItem };
    });

    if (!txResult.ok) {
      // If card expired during answer check, broadcast the expired state to connected devices.
      if (txResult.reason === "expired" && txResult.card) {
        const bot = deps.store.getBot(input.botId);
        if (bot) {
          deps.emit({
            kind: "decision_card_updated",
            revision: deps.nextRev(),
            botId: input.botId,
            card: txResult.card,
            bot,
          });
          deps.emit({
            kind: "bots_updated",
            revision: deps.nextRev(),
            bots: deps.listBots(),
          });
        }
      }
      return txResult;
    }

    const { card, bot, task, changeFeedbackItem } = txResult;

    if (changeFeedbackItem) {
      deps.emit({
        kind: "conversation_item",
        revision: deps.nextRev(),
        botId: input.botId,
        item: changeFeedbackItem,
      });
    }

    // Broadcast settlement immediately so every other connected device collapses the card via CAS.
    deps.emit({
      kind: "decision_card_updated",
      revision: deps.nextRev(),
      botId: input.botId,
      card,
      bot,
    });
    if (task) {
      deps.emit({
        kind: "task_updated",
        revision: deps.nextRev(),
        botId: input.botId,
        task,
        bot,
      });
    }
    deps.emit({
      kind: "bots_updated",
      revision: deps.nextRev(),
      bots: deps.listBots(),
    });

    // Route the settled decision back to the task's active Run (best-effort post-commit side effect).
    if (card.kind === "delivery" && card.answer?.decision === "request_changes") {
      const terminal = card.payload.terminalRef ?? task?.activeTerminal;
      const prefix =
        card.taskNumber !== undefined
          ? `Changes requested on #${card.taskNumber}: `
          : "Changes requested: ";
      const feedbackLine = `${prefix}${card.answer.note}`;
      let deliveredToRun = false;
      if (terminal && deps.runPort) {
        const sent = await deps.runPort
          .sendRunInput({ terminal, text: feedbackLine, pressEnter: true })
          .catch(() => ({ sent: false }));
        deliveredToRun = sent.sent;
      }
      if (!deliveredToRun && task && deps.runPort) {
        const started = await getTasks()
          .startRunForTask(task.id)
          .catch(() => undefined);
        if (started?.task.activeTerminal) {
          const sent = await deps.runPort
            .sendRunInput({
              terminal: started.task.activeTerminal,
              text: feedbackLine,
              pressEnter: true,
            })
            .catch(() => ({ sent: false }));
          deliveredToRun = sent.sent;
        }
      }
      if (!deliveredToRun && deps.onFallbackBrainMessage) {
        await deps.onFallbackBrainMessage({
          botId: input.botId,
          text: feedbackLine,
          operationId: `req_changes_${card.id}_${card.version}`,
        });
      }
    } else if (deps.runPort) {
      const terminal =
        (card.kind === "question" ||
        card.kind === "guardrail" ||
        card.kind === "error" ||
        card.kind === "delivery"
          ? card.payload.terminalRef
          : undefined) ?? task?.activeTerminal;

      if (card.kind === "error" && card.answer?.decision === "cancel_task") {
        if (terminal) {
          await deps.runPort.stopRun(terminal).catch(() => undefined);
        }
      } else if (card.kind === "error" && card.answer?.decision === "retry_direction" && task) {
        // Start a fresh attempt Run with the user's new direction.
        await getTasks()
          .startRunForTask(task.id)
          .catch(() => undefined);
      } else if (terminal) {
        const reply = answerToRun(card, input.answer);
        if (reply !== null) {
          const { keys, text } = reply;
          await (
            keys
              ? deps.runPort.sendRunKeys({ terminal, keys, ...(text && { text }) })
              : deps.runPort.sendRunInput({ terminal, text: text ?? "", pressEnter: true })
          ).catch(() => undefined);
          if ("runId" in card.payload && card.payload.runId) {
            deps.taskStore.updateRun(card.payload.runId, { status: "running" });
          }
        }
      }
    }

    if (deps.onDecisionSettled) {
      await deps.onDecisionSettled(card, input.answer);
    }

    return {
      ok: true,
      card,
      bot,
      ...(task !== undefined && { task }),
    };
  }

  async function replyToDecisionCard(
    input: ReplyDecisionCardRequest,
    actorLabel = "This computer",
  ): Promise<ReplyDecisionCardResponse> {
    const existing = deps.decisionStore.get(input.cardId);
    if (!existing || existing.scopeId !== input.botId) {
      throw new Error(`Decision card "${input.cardId}" not found.`);
    }
    const cardView = toDecisionCardView(existing, state.staleReasons);
    const task = cardView.taskId ? deps.taskStore.getTask(cardView.taskId) : undefined;
    const timestamp = deps.now();
    const turnId = `turn_${randomUUID().slice(0, 12)}`;

    const { item, bot } = deps.store.appendItem(
      input.botId,
      {
        kind: "user_message",
        id: `item_${randomUUID().slice(0, 12)}`,
        turnId,
        text: input.text,
        replyToCardId: cardView.id,
        ...(cardView.taskNumber !== undefined && { replyToTaskNumber: cardView.taskNumber }),
        replyToTitle: defaultDecisionTitle(cardView),
        createdAt: timestamp,
      },
      {
        preview: truncatePreview(input.text),
        markRead: true,
        activityAt: timestamp,
      },
    );

    deps.emit({
      kind: "conversation_item",
      revision: deps.nextRev(),
      botId: input.botId,
      item,
    });
    deps.emit({
      kind: "bots_updated",
      revision: deps.nextRev(),
      bots: deps.listBots(),
    });

    const terminal =
      (cardView.kind === "question" ||
      cardView.kind === "guardrail" ||
      cardView.kind === "error" ||
      cardView.kind === "delivery"
        ? cardView.payload.terminalRef
        : undefined) ?? task?.activeTerminal;

    // A reply to an open question answers it, typed where the agent takes a reply (decision 0141).
    if (cardView.kind === "question" && existing.status === "pending") {
      const answered = await answerDecisionCard(
        {
          botId: input.botId,
          cardId: cardView.id,
          expectedVersion: existing.version,
          answer: { kind: "text", text: input.text },
        },
        actorLabel,
      );
      if (answered.ok) return { bot: answered.bot, userItem: item, routedToTerminal: !!terminal };
    }

    let routedToTerminal = false;
    if (terminal && deps.runPort) {
      const delivered = await deps.runPort
        .sendRunInput({ terminal, text: input.text, pressEnter: true })
        .catch(() => ({ sent: false }));
      routedToTerminal = delivered.sent;
    }

    if (!routedToTerminal && deps.onFallbackBrainMessage) {
      await deps.onFallbackBrainMessage({
        botId: input.botId,
        text: `[Reply to ${cardView.taskNumber ? `#${cardView.taskNumber} ` : ""}${defaultDecisionTitle(cardView)}]: ${input.text}`,
        operationId: input.operationId,
      });
    }

    return { bot, userItem: item, routedToTerminal };
  }

  return { answerDecisionCard, replyToDecisionCard };
}
