import type { BotStreamEvent, BotSummary } from "../contract.ts";
import { BotModelNotReadyError, BotServiceError } from "./bot-error.ts";
import type { BotServiceState } from "./bot-service-state.ts";
import type { BotServiceOptions } from "./bot-service-types.ts";

export interface ReadinessDeps {
  readonly state: BotServiceState;
  readonly options: BotServiceOptions;
  readonly emit: (event: BotStreamEvent) => void;
  readonly nextRev: () => number;
}

export interface Readiness {
  requireReadyModel(bot: BotSummary): Promise<void>;
  publishModelReadiness(botIds?: readonly string[]): void;
}

export function createReadiness(deps: ReadinessDeps): Readiness {
  const { state, options } = deps;
  const { emit, nextRev } = deps;

  /**
   * Refuse a send while the Bot model is not `Ready` (ADR-0057), before any turn or conversation
   * item exists. Discovery runs once more first; the refusal re-streams the readiness so a client
   * that still showed `Ready` shows the fix card.
   */
  async function requireReadyModel(bot: BotSummary): Promise<void> {
    if (state.recoveryBlocked.has(bot.id)) {
      throw new BotServiceError(
        "bot_recovery_unavailable",
        "The previous Bot turn could not be recovered.",
      );
    }
    const readinessOf = options.modelReadiness;
    if (!readinessOf) return;
    if (options.prepareModelForTurn) {
      await options.prepareModelForTurn({ botId: bot.id, modelSlot: "brain" });
    }
    if (readinessOf(bot.id).state === "ready") return;
    await options.refreshModelReadiness?.().catch(() => undefined);
    const readiness = readinessOf(bot.id);
    if (readiness.state === "ready") return;
    state.publishedReadiness.delete(bot.id);
    publishModelReadiness([bot.id]);
    throw new BotModelNotReadyError(bot, readiness);
  }

  function publishModelReadiness(botIds?: readonly string[]): void {
    const readinessOf = options.modelReadiness;
    if (!readinessOf) return;
    for (const botId of botIds ?? options.store.listBots().map((bot) => bot.id)) {
      if (!options.store.getBot(botId)) {
        state.publishedReadiness.delete(botId);
        continue;
      }
      const modelReadiness = readinessOf(botId);
      const fingerprint = JSON.stringify(modelReadiness);
      if (state.publishedReadiness.get(botId) === fingerprint) continue;
      state.publishedReadiness.set(botId, fingerprint);
      emit({ kind: "model_readiness_updated", revision: nextRev(), botId, modelReadiness });
    }
  }

  return { requireReadyModel, publishModelReadiness };
}
