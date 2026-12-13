import { randomUUID } from "node:crypto";

import type {
  BrainStreamEvent,
  BrainSubmissionHandle,
  BrainSubmissionRequest,
} from "@sigo/bot-tooling";

import {
  truncatePreview,
  type BotActivityEntry,
  type BotConversationItem,
  type BotStreamEvent,
} from "../contract.ts";
import type { BotStore } from "../infrastructure/bot-store.ts";
import type { BotServiceState } from "./bot-service-state.ts";
import type { BotServiceOptions } from "./bot-service-types.ts";
import {
  engineFailureReason,
  isBenignUnansweredReason,
  thrownFailure,
} from "./bot-turn-failure.ts";
import type { TurnLifecycle } from "./bot-turn-lifecycle.ts";
import type { TurnParts } from "./bot-turn-parts.ts";
import { createTracker, type ActiveTurnTracker, type TrackedSubmission } from "./bot-turn-types.ts";

export interface TurnSubmissionDeps {
  readonly state: BotServiceState;
  readonly options: BotServiceOptions;
  readonly store: BotStore;
  readonly clock: () => number;
  readonly parts: TurnParts;
  readonly lifecycle: TurnLifecycle;
  readonly emit: (event: BotStreamEvent) => void;
  readonly nextRev: () => number;
  readonly unsubscribeBot: (botId: string) => Promise<void>;
}

export interface TurnSubmissions {
  acceptBrainEvent(botId: string, event: BrainStreamEvent, afterAdmission?: boolean): void;
  ensureTracker(
    botId: string,
    turnId: string,
    startedAt: number,
    followUp?: boolean,
    activityOnStart?: BotActivityEntry,
  ): Promise<ActiveTurnTracker>;
  submitTracked(
    turnId: string,
    tracker: ActiveTurnTracker,
    request: BrainSubmissionRequest,
  ): Promise<BrainSubmissionHandle>;
  discardUnsubmittedTracker(botId: string, turnId: string): Promise<void>;
  removeTracker(botId: string, tracker: ActiveTurnTracker): Promise<void>;
  releaseIdleTracker(botId: string, tracker: ActiveTurnTracker): Promise<void>;
  activateForSettlement(botId: string, submission: TrackedSubmission): Promise<void>;
}

export function createTurnSubmissions(deps: TurnSubmissionDeps): TurnSubmissions {
  const { state, options, store, clock } = deps;
  const { parts, lifecycle } = deps;
  const { emit, nextRev, unsubscribeBot } = deps;

  function moveGenerationInputs(
    botId: string,
    tracker: ActiveTurnTracker,
    handles: readonly BrainSubmissionHandle[],
  ): void {
    for (const handle of handles) {
      const submission = state.trackedSubmissions.get(handle);
      if (!submission || submission.tracker === tracker) continue;
      const source = submission.tracker;
      const task = source.handles.get(handle);
      if (!task) continue;
      source.handles.delete(handle);
      tracker.handles.set(handle, task);
      submission.tracker = tracker;
      if (state.activeTurns.get(botId) === tracker) {
        for (const entry of source.openingActivities.splice(0))
          parts.publishActivity(botId, tracker, entry);
      } else {
        tracker.openingActivities.push(...source.openingActivities.splice(0));
      }
      void releaseIdleTracker(botId, source);
    }
  }

  function acceptBrainEvent(botId: string, event: BrainStreamEvent, afterAdmission = false): void {
    const trackers = state.turnTrackers.get(botId);
    if (state.closed || !trackers) return;

    let tracker = state.activeTurns.get(botId);
    const ownerId = event.ownerSubmissionId;
    if (ownerId) {
      const handles = [...trackers].flatMap((candidate) => Array.from(candidate.handles.keys()));
      const byId = new Map(handles.map((handle) => [handle.submissionId, handle]));
      const ownerHandle = byId.get(ownerId);
      const owner = ownerHandle && state.trackedSubmissions.get(ownerHandle);
      const inputIds = event.kind === "generation_inputs" ? event.submissionIds : [ownerId];
      if (!afterAdmission && inputIds.some((id) => !byId.has(id))) {
        const admissions = [...trackers].flatMap((candidate) => Array.from(candidate.admissions));
        if (admissions.length) {
          // The watch can publish a placement before its submission handle reaches the service.
          void Promise.allSettled(admissions).then(() => acceptBrainEvent(botId, event, true));
          return;
        }
      }
      if (!owner) return;

      tracker = owner.tracker;
      if (tracker.generationOwnerId !== undefined && tracker.generationOwnerId !== ownerId) {
        // A steer placed at the final boundary can own the next run.
        tracker = createTracker(
          trackers,
          owner.turnId,
          state.turnMeta.get(owner.turnId)?.startedAt ?? clock(),
        );
      }
      tracker.generationOwnerId = ownerId;
      moveGenerationInputs(
        botId,
        tracker,
        inputIds.flatMap((id) => {
          const handle = byId.get(id);
          return handle ? [handle] : [];
        }),
      );
    }
    if (!tracker || tracker.finished) return;
    if (!tracker.started) {
      tracker.started = true;
      tracker.startedAt = clock();
    }
    if (state.activeTurns.get(botId) === tracker) parts.applyBrainEvent(tracker, event);
    else {
      if (event.kind !== "generation_inputs") tracker.bufferedEvents.push(event);
      parts.activatePendingTracker(botId);
    }
  }

  async function ensureTracker(
    botId: string,
    turnId: string,
    startedAt: number,
    followUp = false,
    activityOnStart?: BotActivityEntry,
  ): Promise<ActiveTurnTracker> {
    await lifecycle.waitForStop(botId);
    const existing = state.activeTurns.get(botId);
    const trackers = state.turnTrackers.get(botId) ?? new Set<ActiveTurnTracker>();
    if (!followUp) {
      if (existing && !existing.finished) return existing;
      // An already admitted follow-up has priority at the next engine boundary.
      const pending = [...trackers].find((tracker) => !tracker.finished);
      if (pending) return pending;
    }

    const canStart = !existing && trackers.size === 0;
    const tracker = createTracker(trackers, turnId, startedAt, activityOnStart);
    state.turnTrackers.set(botId, trackers);
    if (canStart) parts.activateTracker(botId, tracker);

    if (options.engine.subscribeBotStream && !state.subscriptions.has(botId)) {
      state.subscriptions.set(
        botId,
        options.engine.subscribeBotStream(botId, (event) => acceptBrainEvent(botId, event)),
      );
    }
    await state.subscriptions.get(botId);
    return tracker;
  }

  async function submitTracked(
    turnId: string,
    tracker: ActiveTurnTracker,
    request: BrainSubmissionRequest,
  ): Promise<BrainSubmissionHandle> {
    if (tracker.stop || tracker.finished || !state.turnTrackers.get(request.botId)?.has(tracker)) {
      tracker = await ensureTracker(request.botId, turnId, clock());
    }
    const admission = options.engine.submitEvent(request).then((handle) => {
      if (tracker.turnId === turnId) tracker.generationOwnerId ??= handle.submissionId;
      trackSettlement(request.botId, turnId, tracker, handle);
      return handle;
    });
    tracker.admissions.add(admission);
    try {
      return await admission;
    } finally {
      tracker.admissions.delete(admission);
      await releaseIdleTracker(request.botId, tracker);
    }
  }

  async function removeTracker(botId: string, tracker: ActiveTurnTracker): Promise<void> {
    if (state.activeTurns.get(botId) === tracker) state.activeTurns.delete(botId);
    const trackers = state.turnTrackers.get(botId);
    trackers?.delete(tracker);
    tracker.activate();
    if (trackers?.size === 0) {
      state.turnTrackers.delete(botId);
      await unsubscribeBot(botId);
    }
  }

  async function releaseIdleTracker(botId: string, tracker: ActiveTurnTracker): Promise<void> {
    if (tracker.finished) parts.activatePendingTracker(botId);
    if (tracker.handles.size !== 0 || tracker.admissions.size !== 0) return;
    await removeTracker(botId, tracker);
    parts.activatePendingTracker(botId);
  }

  async function activateForSettlement(
    botId: string,
    submission: TrackedSubmission,
  ): Promise<void> {
    while (true) {
      if (state.closed) return;
      const { tracker } = submission;
      if (
        tracker.finished ||
        state.activeTurns.get(botId) === tracker ||
        !state.turnTrackers.get(botId)?.has(tracker)
      )
        return;
      // An engine can settle without publishing a live part.
      if (!tracker.started) {
        tracker.started = true;
        tracker.startedAt = clock();
      }
      parts.activatePendingTracker(botId);
      await tracker.activated;
    }
  }

  function trackSettlement(
    botId: string,
    turnId: string,
    initial: ActiveTurnTracker,
    handle: BrainSubmissionHandle,
  ): void {
    const submission = { turnId, tracker: initial };
    state.trackedSubmissions.set(handle, submission);

    const task = (async () => {
      try {
        const outcome = await handle.wait();
        if (!submission.tracker.finished && state.activeTurns.get(botId) !== submission.tracker) {
          await activateForSettlement(botId, submission);
        }
        const { tracker } = submission;
        const finishedAt = clock();
        if (state.closed || !state.turnTrackers.get(botId)?.has(tracker) || !store.getBot(botId))
          return;

        if (outcome.status === "done") {
          const answerKey = outcome.answerId ?? `${turnId}:${outcome.answerText}`;
          const alreadyPersisted = tracker.settledAnswerIds.has(answerKey);
          tracker.settledAnswerIds.add(answerKey);

          if (!alreadyPersisted) {
            const elapsedMs = Math.max(0, finishedAt - tracker.startedAt);
            const replyText = outcome.answerText.trim();
            const textParts = [...tracker.parts.values()].filter((part) => part.kind === "text");
            const replyPart = {
              id: textParts.at(-1)?.id ?? "reply",
              kind: "text",
              text: replyText,
            } as const;
            const appendedItems: BotConversationItem[] = [];
            let latestBot = store.getBot(botId);

            store.sqlite.transaction((tx) => {
              if (!tracker.finished && state.activeTurns.get(botId) === tracker) {
                const activityResult = parts.appendActivitySummary(botId, tracker, finishedAt, tx);
                appendedItems.push(activityResult.item);
                latestBot = activityResult.bot;
              }

              if (replyText.length > 0) {
                const assistantResult = store.appendItem(
                  botId,
                  {
                    kind: "assistant_message",
                    id: `item_${randomUUID().slice(0, 12)}`,
                    turnId: tracker.turnId,
                    parts: [replyPart],
                    durationMs: elapsedMs,
                    createdAt: finishedAt,
                  },
                  {
                    preview: truncatePreview(replyText),
                    activityAt: finishedAt,
                  },
                  tx,
                );
                appendedItems.push(assistantResult.item);
                latestBot = assistantResult.bot;
              }
              store.settleTurn(turnId, "done", finishedAt, tx);
            });

            if (
              !tracker.finished &&
              state.activeTurns.get(botId) === tracker &&
              (replyText || textParts.length)
            ) {
              for (const part of textParts.slice(0, -1)) {
                parts.completeReplyPart(botId, tracker, { ...part, text: "" });
              }
              parts.completeReplyPart(botId, tracker, replyPart);
            }
            for (const item of appendedItems) {
              emit({
                kind: "conversation_item",
                revision: nextRev(),
                botId,
                item,
              });
            }
            if (latestBot) {
              lifecycle.emitTurnFinished(botId, turnId, "done", tracker);
              emit({
                kind: "bots_updated",
                revision: nextRev(),
                bots: store.listBots(),
              });
            }
          } else {
            store.settleTurn(turnId, "done", finishedAt);
          }
          lifecycle.recordTurnSettled(botId, turnId, "done", finishedAt);
          lifecycle.supersedeStaleTurnCards(botId, turnId);
        } else if (isBenignUnansweredReason(outcome.reason)) {
          const status = outcome.reason === "aborted" ? "aborted" : "unanswered";
          if (outcome.partialText !== undefined) tracker.stoppedPartial = outcome.partialText;
          if (
            status === "aborted" &&
            tracker.handles.size === 1 &&
            !tracker.finished &&
            state.activeTurns.get(botId) === tracker
          ) {
            lifecycle.persistStoppedReply(botId, tracker, finishedAt, turnId);
            lifecycle.recordTurnSettled(botId, turnId, status, finishedAt);
          } else {
            lifecycle.finishTurnWithoutAnswer(botId, turnId, status, finishedAt, tracker);
          }
        } else {
          lifecycle.failTurn(
            {
              botId,
              turnId,
              reason: engineFailureReason(outcome.reason),
              ...(outcome.detail !== undefined && { detail: outcome.detail }),
            },
            tracker,
          );
        }
      } catch (error: unknown) {
        if (!state.closed && store.getBot(botId)) {
          lifecycle.failTurn({ botId, turnId, ...thrownFailure(error) }, submission.tracker);
        }
      } finally {
        const { tracker } = submission;
        tracker.handles.delete(handle);
        await releaseIdleTracker(botId, tracker);
      }
    })();

    initial.handles.set(handle, task);
    state.pendingSettlements.add(task);
    void task.finally(() => {
      state.pendingSettlements.delete(task);
    });
  }

  /**
   * Hand one user turn to the brain engine. Whatever happens after the turn row exists, the turn
   * ends: an engine call that throws (for example a typed `ModelAccessError`) settles it `failed`
   * with an `Error` card, which is how the owner learns about it. Sends whose Bot model is not
   * `Ready` never get here (`requireReadyModel`).
   */
  async function discardUnsubmittedTracker(botId: string, turnId: string): Promise<void> {
    const tracker = [...(state.turnTrackers.get(botId) ?? [])].find(
      (turn) => turn.turnId === turnId,
    );
    if (!tracker || tracker.handles.size > 0 || tracker.admissions.size > 0) return;
    await removeTracker(botId, tracker);
    parts.activatePendingTracker(botId);
  }

  return {
    acceptBrainEvent,
    ensureTracker,
    submitTracked,
    discardUnsubmittedTracker,
    removeTracker,
    releaseIdleTracker,
    activateForSettlement,
  };
}
