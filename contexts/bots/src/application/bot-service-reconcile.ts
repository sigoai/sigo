import { randomUUID } from "node:crypto";

import {
  createEngineOutboxDispatcher,
  createEngineOutboxStore,
  type BrainBotConfig,
} from "@sigo/bot-tooling";

import { BOTS_TABLE_PREFIX, truncatePreview, type BotSummary } from "../contract.ts";
import type { BotStore } from "../infrastructure/bot-store.ts";
import { RETRY_OPERATION_PREFIX } from "./bot-service-constants.ts";
import type { BotServiceState } from "./bot-service-state.ts";
import type { BotServiceOptions } from "./bot-service-types.ts";
import type { BotTaskOrchestrator } from "./bot-task-orchestrator.ts";
import {
  interruptedRoutineTurnCardPayload,
  interruptedTurnCardPayload,
} from "./bot-turn-failure.ts";
import type { TurnLifecycle } from "./bot-turn-lifecycle.ts";

export interface ReconcileDeps {
  readonly state: BotServiceState;
  readonly options: BotServiceOptions;
  readonly store: BotStore;
  readonly clock: () => number;
  readonly getOrchestrator: () => BotTaskOrchestrator;
  readonly lifecycle: TurnLifecycle;
  readonly buildBrainConfig: (bot: BotSummary) => BrainBotConfig;
}

export async function reconcileInterruptedTurns(deps: ReconcileDeps): Promise<void> {
  const { state, options, store, clock, getOrchestrator, lifecycle } = deps;

  const turns = store.listRunningTurns();
  if (turns.length === 0) return;
  const finishedAt = clock();
  for (const turn of turns) {
    const bot = store.getBot(turn.botId);
    if (!bot) continue;
    let text: string | undefined;
    try {
      text = await options.engine.readLiveReply?.(turn.botId, turn.operationId);
    } catch (error: unknown) {
      state.recoveryBlocked.add(turn.botId);
      options.onRecoveryFailure?.(turn.botId, "read", error);
    }
    // A second restart can occur after this write but before the engine abort or turn settlement.
    if (text && !store.findItemByTurnAndKind(turn.botId, turn.id, "assistant_message")) {
      store.appendItem(
        turn.botId,
        {
          kind: "assistant_message",
          id: `item_${randomUUID().slice(0, 12)}`,
          turnId: turn.id,
          parts: [{ id: "reply", kind: "text", text }],
          durationMs: Math.max(0, finishedAt - turn.startedAt),
          createdAt: finishedAt,
        },
        { preview: truncatePreview(text), activityAt: finishedAt },
      );
    }
  }

  const abortFailed = new Set<string>();
  const botIds = new Set(turns.map((turn) => turn.botId));
  function recordAbortFailure(botId: string, error: unknown): void {
    abortFailed.add(botId);
    state.recoveryBlocked.add(botId);
    options.onRecoveryFailure?.(botId, "abort", error);
  }
  if (options.engine.abortBotTurns) {
    for (const botId of botIds) {
      try {
        await options.engine.abortBotTurns([botId]);
      } catch (error: unknown) {
        recordAbortFailure(botId, error);
      }
    }
    // Waiting resumes the Pi scheduler. First mark every interrupted Bot's work,
    // then let successful cancellations drain before admitting another submission.
    await Promise.all(
      [...botIds].map(async (botId) => {
        if (abortFailed.has(botId)) return;
        try {
          await options.engine.waitForIdle(botId);
        } catch (error: unknown) {
          recordAbortFailure(botId, error);
        }
      }),
    );
  }
  for (const turn of turns) {
    // Keep the durable row eligible for recovery on the next startup.
    if (abortFailed.has(turn.botId)) continue;
    const bot = store.getBot(turn.botId);
    if (!bot) continue;
    const retryCard = turn.operationId.startsWith(RETRY_OPERATION_PREFIX)
      ? getOrchestrator()
          .listDecisionCards(turn.botId)
          .find((card) => card.id === turn.operationId.slice(RETRY_OPERATION_PREFIX.length))
      : undefined;
    const userItem =
      lifecycle.userItemOfTurn(turn.botId, turn.id) ?? lifecycle.retryUserItem(retryCard);
    const uncertainActions =
      options.store.toolIdempotency
        .markInFlightUncertain?.(turn.botId, finishedAt)
        .map((record) => record.toolName) ?? [];
    const cardContext = {
      turnId: turn.id,
      botName: bot.name,
      computerName: options.environmentName || "this computer",
      ...(uncertainActions.length > 0 && { uncertainActions }),
    };
    getOrchestrator().openDecisionCard({
      botId: turn.botId,
      kind: "error",
      intentKey: `turn_interrupted:${turn.id}`,
      payload:
        turn.kind === "system"
          ? interruptedRoutineTurnCardPayload(cardContext)
          : interruptedTurnCardPayload({ ...cardContext, userItem }),
    });
    store.settleTurn(turn.id, "interrupted", finishedAt);
    state.turnMeta.set(turn.id, { kind: turn.kind, modelSlot: "brain", startedAt: turn.startedAt });
    lifecycle.recordTurnSettled(turn.botId, turn.id, "interrupted", finishedAt, {
      failureCode: "interrupted",
      summary: "The computer service restarted while the turn was running.",
    });
  }
}

/**
 * Startup recovery for engine submissions persisted but never dispatched: re-ensure each pending
 * Bot's session, then drain the outbox once so a crash between enqueue and submit loses no turn.
 */
export async function drainEngineOutbox(deps: ReconcileDeps): Promise<void> {
  const { state, options, clock, buildBrainConfig } = deps;
  const outbox = createEngineOutboxStore({
    store: options.store.sqlite,
    tablePrefix: BOTS_TABLE_PREFIX,
    now: clock,
  });
  const pending = outbox.listPending(50);
  if (pending.length === 0) return;
  for (const entry of pending) {
    if (entry.kind !== "submit_event") continue;
    const bot = options.store.getBot(entry.botId);
    if (!bot || state.recoveryBlocked.has(bot.id)) continue;
    try {
      await options.engine.ensureBotSession(bot.id, buildBrainConfig(bot));
    } catch (error: unknown) {
      options.onRecoveryFailure?.(bot.id, "outbox", error);
    }
  }
  const dispatcher = createEngineOutboxDispatcher({
    outbox,
    engine: options.engine,
    now: clock,
  });
  try {
    await dispatcher.drainOnce(50);
  } catch (error: unknown) {
    options.onRecoveryFailure?.(pending[0]?.botId ?? "", "outbox", error);
  }
}
