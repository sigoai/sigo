import { randomUUID } from "node:crypto";

import type { BrainBotConfig, BrainSubmissionHandle } from "@sigo/bot-tooling";

import { botReplyText } from "../contract.ts";
import type { BotStore } from "../infrastructure/bot-store.ts";
import type { BotServiceState } from "./bot-service-state.ts";
import type { ExecuteSystemTurnRequest, ExecuteSystemTurnResponse } from "./bot-service-types.ts";
import type { BotServiceOptions } from "./bot-service-types.ts";
import { thrownFailure } from "./bot-turn-failure.ts";
import type { TurnLifecycle } from "./bot-turn-lifecycle.ts";
import type { TurnSubmissions } from "./bot-turn-submissions.ts";

export interface SystemTurnDeps {
  readonly state: BotServiceState;
  readonly options: BotServiceOptions;
  readonly store: BotStore;
  readonly clock: () => number;
  readonly reconciled: Promise<void>;
  readonly buildBrainConfig: (bot: import("../contract.ts").BotSummary) => BrainBotConfig;
  readonly lifecycle: TurnLifecycle;
  readonly submissions: TurnSubmissions;
  readonly waitForTurnIdle: (botId?: string) => Promise<void>;
}

export async function executeSystemTurn(
  deps: SystemTurnDeps,
  input: ExecuteSystemTurnRequest,
): Promise<ExecuteSystemTurnResponse> {
  const { state, options, store, clock, reconciled } = deps;
  await reconciled;
  const bot = store.getBot(input.botId);
  if (!bot) return { executed: false, reason: "bot_not_found" };
  if (bot.status !== "active") return { executed: false, reason: "bot_paused" };
  if (state.recoveryBlocked.has(bot.id))
    return { executed: false, reason: "bot_recovery_unavailable" };
  await deps.lifecycle.waitForStop(input.botId);

  const existing = store.getTurnByOperationId(input.operationId);
  if (existing) {
    const existingReply = store.findItemByTurnAndKind(
      input.botId,
      existing.id,
      "assistant_message",
    );
    return {
      executed: true,
      turnId: existing.id,
      ...(existingReply?.kind === "assistant_message" && {
        outputText: botReplyText(existingReply.parts),
      }),
    };
  }

  const timestamp = clock();
  const turnId = `turn_${randomUUID().slice(0, 12)}`;
  const isTainted = input.tainted === true;

  store.insertTurn({
    id: turnId,
    botId: input.botId,
    operationId: input.operationId,
    kind: "system",
    tainted: isTainted,
    startedAt: timestamp,
  });
  deps.lifecycle.startTurnMeta({
    botId: input.botId,
    turnId,
    kind: "system",
    modelSlot: input.modelSlot ?? "brain",
    startedAt: timestamp,
  });

  const baseConfig = deps.buildBrainConfig(bot);
  const routineConfig: BrainBotConfig = {
    ...baseConfig,
    ...(input.modelSlot !== undefined && { modelSlot: input.modelSlot }),
    ...(input.promptSectionsOverride !== undefined && {
      sections: input.promptSectionsOverride,
    }),
  };
  let handle: BrainSubmissionHandle;
  try {
    if (options.prepareModelForTurn) {
      await options.prepareModelForTurn({
        botId: input.botId,
        modelSlot: input.modelSlot ?? "brain",
      });
    }
    await options.engine.ensureBotSession(input.botId, routineConfig);
    const tracker = await deps.submissions.ensureTracker(
      input.botId,
      turnId,
      timestamp,
      true,
      input.activitySummary
        ? {
            kind: "tool_activity",
            id: `sys_${randomUUID().slice(0, 12)}`,
            toolName: "routine",
            summary: input.activitySummary,
            createdAt: timestamp,
          }
        : undefined,
    );
    handle = await deps.submissions.submitTracked(turnId, tracker, {
      botId: input.botId,
      operationId: input.operationId,
      content: input.promptText,
      whenBusy: "followUp",
      metadata: {
        turnId,
        source: "routine",
        tainted: isTainted,
        ...(input.taintSource !== undefined && { taintSource: input.taintSource }),
      },
    });
  } catch (error: unknown) {
    await deps.submissions.discardUnsubmittedTracker(input.botId, turnId);
    deps.lifecycle.failTurn({ botId: input.botId, turnId, ...thrownFailure(error) });
    throw error;
  }

  const outcome = await handle.wait();
  await deps.waitForTurnIdle(input.botId);

  // Restore normal interactive Bot brain configuration after narrow routine turn completes.
  const latestBot = store.getBot(input.botId);
  if (latestBot && !state.closed) {
    await options.engine
      .configureBotSession(input.botId, deps.buildBrainConfig(latestBot))
      .catch(() => {
        // Best-effort restore; next interactive turn calls ensureBotSession anyway.
      });
  }

  if (outcome.status === "done") {
    return {
      executed: true,
      turnId,
      outputText: outcome.answerText,
    };
  }
  return {
    executed: false,
    turnId,
    reason: outcome.reason,
  };
}
