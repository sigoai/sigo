import { randomUUID } from "node:crypto";

import {
  botReplyText,
  isTurnErrorCard,
  truncatePreview,
  type BotConversationItem,
  type BotDecisionCardView,
  type BotStreamEvent,
  type BotTurnTerminalStatus,
  type StopBotTurnRequest,
  type StopBotTurnResponse,
} from "../contract.ts";
import type { BotStore } from "../infrastructure/bot-store.ts";
import { BotServiceError } from "./bot-error.ts";
import type { BotServiceState } from "./bot-service-state.ts";
import type { BotServiceOptions } from "./bot-service-types.ts";
import type { BotTaskOrchestrator } from "./bot-task-orchestrator.ts";
import {
  defaultTurnFailureDescription,
  modelFailureCardPayload,
  type BotTurnFailureDescription,
  type BotTurnFailureInput,
  type BotTurnStartedRecord,
} from "./bot-turn-failure.ts";
import type { TurnParts } from "./bot-turn-parts.ts";
import type { ActiveTurnTracker } from "./bot-turn-types.ts";

export interface TurnLifecycleDeps {
  readonly state: BotServiceState;
  readonly options: BotServiceOptions;
  readonly store: BotStore;
  readonly clock: () => number;
  readonly emit: (event: BotStreamEvent) => void;
  readonly nextRev: () => number;
  readonly getOrchestrator: () => BotTaskOrchestrator;
  readonly parts: TurnParts;
}

export interface TurnLifecycle {
  startTurnMeta(record: BotTurnStartedRecord & { readonly startedAt: number }): void;
  recordTurnSettled(
    botId: string,
    turnId: string,
    status: BotTurnTerminalStatus,
    finishedAt: number,
    failure?: BotTurnFailureDescription,
  ): void;
  emitTurnFinished(
    botId: string,
    turnId: string,
    status: BotTurnTerminalStatus,
    tracker?: ActiveTurnTracker,
  ): void;
  finishTurnWithoutAnswer(
    botId: string,
    turnId: string,
    status: "aborted" | "unanswered",
    finishedAt: number,
    tracker: ActiveTurnTracker,
  ): void;
  persistStoppedReply(
    botId: string,
    tracker: ActiveTurnTracker,
    finishedAt: number,
    submissionTurnId: string,
  ): void;
  stopTurn(input: StopBotTurnRequest): Promise<StopBotTurnResponse>;
  waitForStop(botId: string): Promise<void>;
  userItemOfTurn(
    botId: string,
    turnId: string,
  ): Extract<BotConversationItem, { kind: "user_message" }> | undefined;
  retryUserItem(
    card: BotDecisionCardView | undefined,
  ): Extract<BotConversationItem, { kind: "user_message" }> | undefined;
  failTurn(
    failure: BotTurnFailureInput & {
      readonly retryItem?: BotConversationItem | undefined;
    },
    tracker?: ActiveTurnTracker,
  ): void;
  supersedeStaleTurnCards(botId: string, answeredTurnId: string): void;
}

export function createTurnLifecycle(deps: TurnLifecycleDeps): TurnLifecycle {
  const { state, options, store, clock, emit, nextRev, getOrchestrator } = deps;

  /** Remember a started turn for its settlement record and report it to the turn log. */
  function startTurnMeta(record: BotTurnStartedRecord & { readonly startedAt: number }): void {
    const { startedAt, ...started } = record;
    state.turnMeta.set(record.turnId, {
      kind: record.kind,
      modelSlot: record.modelSlot,
      startedAt,
    });
    try {
      options.onTurnStarted?.(started);
    } catch {
      // The turn log is best-effort; a failing sink must not break the turn.
    }
  }

  function recordTurnSettled(
    botId: string,
    turnId: string,
    status: BotTurnTerminalStatus,
    finishedAt: number,
    failure?: BotTurnFailureDescription,
  ): void {
    const meta = state.turnMeta.get(turnId);
    state.turnMeta.delete(turnId);
    try {
      options.onTurnSettled?.({
        botId,
        turnId,
        kind: meta?.kind ?? "user",
        modelSlot: meta?.modelSlot ?? "brain",
        status,
        startedAt: meta?.startedAt ?? finishedAt,
        finishedAt,
        ...(failure !== undefined && { failure }),
      });
    } catch {
      // The turn log is best-effort; a failing sink must not break turn settlement.
    }
  }

  function emitTurnFinished(
    botId: string,
    turnId: string,
    status: BotTurnTerminalStatus,
    tracker?: ActiveTurnTracker,
  ): void {
    const bot = store.getBot(botId);
    if (!bot || state.closed) return;
    if (tracker) {
      if (tracker.finished || state.activeTurns.get(botId) !== tracker) return;
      tracker.finished = status;
      deps.parts.completeOpenToolParts(botId, tracker);
    }
    const streamStatus =
      status === "aborted" ? "stopped" : status === "unanswered" ? "done" : status;
    emit({
      kind: "turn_finished",
      revision: nextRev(),
      botId,
      turnId: tracker?.turnId ?? turnId,
      status: streamStatus,
      bot,
    });
  }

  function finishTurnWithoutAnswer(
    botId: string,
    turnId: string,
    status: "aborted" | "unanswered",
    finishedAt: number,
    tracker: ActiveTurnTracker,
  ): void {
    store.settleTurn(turnId, status, finishedAt);
    if (
      tracker.handles.size === 1 &&
      !tracker.finished &&
      state.activeTurns.get(botId) === tracker
    ) {
      deps.parts.persistTerminalActivity(botId, tracker, finishedAt);
      emitTurnFinished(botId, turnId, status, tracker);
    }
    recordTurnSettled(botId, turnId, status, finishedAt);
  }

  function persistStoppedReply(
    botId: string,
    tracker: ActiveTurnTracker,
    finishedAt: number,
    submissionTurnId: string,
  ): void {
    const { turnId } = tracker;
    const textParts = [...tracker.parts.values()].filter((part) => part.kind === "text");
    if (tracker.stoppedPartial !== undefined) {
      const last = textParts.at(-1);
      const part = { kind: "text", id: last?.id ?? "reply", text: tracker.stoppedPartial } as const;
      if (last) textParts[textParts.length - 1] = part;
      else textParts.push(part);
    }
    const parts = textParts.filter((part) => part.text.length > 0);
    const preview = botReplyText(parts);
    const items = store.sqlite.transaction((tx) => {
      const items: BotConversationItem[] = [
        deps.parts.appendActivitySummary(botId, tracker, finishedAt, tx).item,
      ];
      if (parts.length > 0) {
        items.push(
          store.appendItem(
            botId,
            {
              kind: "assistant_message",
              id: `item_${randomUUID().slice(0, 12)}`,
              turnId,
              parts,
              durationMs: Math.max(0, finishedAt - tracker.startedAt),
              createdAt: finishedAt,
            },
            { preview: truncatePreview(preview), activityAt: finishedAt },
            tx,
          ).item,
        );
      }
      items.push(
        store.appendItem(
          botId,
          {
            kind: "system_notice",
            id: `item_${randomUUID().slice(0, 12)}`,
            code: "stopped",
            text: "Stopped",
            createdAt: finishedAt,
          },
          { activityAt: finishedAt },
          tx,
        ).item,
      );
      store.settleTurn(submissionTurnId, "aborted", finishedAt, tx);
      return items;
    });
    for (const part of parts) deps.parts.completeReplyPart(botId, tracker, part);
    for (const item of items) {
      emit({ kind: "conversation_item", revision: nextRev(), botId, item });
    }
    emitTurnFinished(botId, turnId, "aborted", tracker);
    emit({ kind: "bots_updated", revision: nextRev(), bots: store.listBots() });
  }

  async function stopTurn({ botId, turnId }: StopBotTurnRequest): Promise<StopBotTurnResponse> {
    const tracker = state.activeTurns.get(botId);
    if (!tracker) {
      return store.getRunningTurn(botId)?.id === turnId
        ? { status: "failed", reason: "starting" }
        : { status: "noop" };
    }
    if (tracker.turnId !== turnId || tracker.finished) return { status: "noop" };
    if (tracker.stop) return tracker.stop;
    if (tracker.handles.size === 0 && tracker.admissions.size === 0) {
      return { status: "failed", reason: "starting" };
    }

    let timedOut = false;
    let issued = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<StopBotTurnResponse>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        if (!issued) tracker.stop = undefined;
        resolve({ status: "failed", reason: "still_working" });
      }, 10_000);
    });
    const command = Promise.resolve().then(async (): Promise<StopBotTurnResponse> => {
      await Promise.allSettled(tracker.admissions);
      const handles = [...tracker.handles];
      if (timedOut) return { status: "failed", reason: "still_working" };
      if (handles.length === 0 || state.activeTurns.get(botId) !== tracker || tracker.finished) {
        return { status: "failed", reason: "finished" };
      }
      issued = true;
      const results = await Promise.allSettled(handles.map(async ([handle]) => handle.abort()));
      if (results.every((result) => result.status === "rejected")) {
        return { status: "failed", reason: "unavailable" };
      }
      await Promise.allSettled(handles.map(([, settled]) => settled));
      return tracker.finished === "aborted"
        ? { status: "stopped" }
        : { status: "failed", reason: "finished" };
    });
    const stop = Promise.race([command, deadline]);
    tracker.stop = stop;
    const releaseStop = () => {
      clearTimeout(timer);
      if (tracker.stop === stop) tracker.stop = undefined;
    };
    void command.then(releaseStop, releaseStop);
    return stop;
  }

  async function waitForStop(botId: string): Promise<void> {
    const tracker = state.activeTurns.get(botId);
    if (!tracker?.stop) return;
    await tracker.stop;
    const current = state.activeTurns.get(botId);
    if (current?.stop && !current.finished) {
      throw new BotServiceError("bot_stop_pending", "The previous Stop is still pending.");
    }
  }

  function userItemOfTurn(botId: string, turnId: string) {
    const item = store.findItemByTurnAndKind(botId, turnId, "user_message");
    return item?.kind === "user_message" ? item : undefined;
  }

  function retryUserItem(card: BotDecisionCardView | undefined) {
    if (card?.kind !== "error" || !card.payload.retryItemId) return undefined;
    const item = store
      .listItems(card.botId)
      .find((candidate) => candidate.id === card.payload.retryItemId);
    return item?.kind === "user_message" ? item : undefined;
  }

  /**
   * End a turn whose Bot model could not answer (ADR-0057): settle it `failed` and open an `Error`
   * card with the cause and Retry. The error never becomes an assistant message.
   */
  function failTurn(
    failure: BotTurnFailureInput & {
      /** Item Retry sends again when it differs from the turn's own user message (a retried turn). */
      readonly retryItem?: BotConversationItem | undefined;
    },
    tracker?: ActiveTurnTracker,
  ): void {
    const { retryItem, ...input } = failure;
    const finishedAt = clock();
    const description =
      options.describeTurnFailure?.(input) ?? defaultTurnFailureDescription(input);
    const finishesLiveTurn =
      tracker &&
      tracker.handles.size === 1 &&
      !tracker.finished &&
      state.activeTurns.get(input.botId) === tracker;
    store.settleTurn(input.turnId, "failed", finishedAt);
    if (finishesLiveTurn) deps.parts.persistTerminalActivity(input.botId, tracker, finishedAt);
    const meta = state.turnMeta.get(input.turnId);
    // A Routine turn's prompt is not stored, so its card has no Retry.
    const userItem =
      meta?.kind === "system"
        ? undefined
        : (retryItem ?? userItemOfTurn(input.botId, input.turnId));
    // A reached coding plan limit shows as `Limit reached` readiness with its reset time, not as a card.
    const opensCard = description.failureCode !== "limit_reached";
    if (opensCard && store.getBot(input.botId) && !state.closed) {
      getOrchestrator().openDecisionCard({
        botId: input.botId,
        kind: "error",
        intentKey: `turn_failed:${input.turnId}`,
        payload: modelFailureCardPayload({ turnId: input.turnId, description, userItem }),
      });
    }
    if (!tracker || finishesLiveTurn) {
      emitTurnFinished(input.botId, input.turnId, "failed", tracker);
    }
    recordTurnSettled(input.botId, input.turnId, "failed", finishedAt, description);
  }

  /** A newer message went through, so open Error cards about earlier turns turn stale (decision 0122). */
  function supersedeStaleTurnCards(botId: string, answeredTurnId: string): void {
    for (const card of getOrchestrator().listDecisionCards(botId)) {
      if (card.status !== "pending" || !isTurnErrorCard(card)) continue;
      if (card.kind === "error" && card.payload.turnId === answeredTurnId) continue;
      getOrchestrator().expireDecisionCard(botId, card.id, "A newer message already went through");
    }
  }

  return {
    startTurnMeta,
    recordTurnSettled,
    emitTurnFinished,
    finishTurnWithoutAnswer,
    persistStoppedReply,
    stopTurn,
    waitForStop,
    userItemOfTurn,
    retryUserItem,
    failTurn,
    supersedeStaleTurnCards,
  };
}
