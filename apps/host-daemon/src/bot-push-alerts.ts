import type { BotDecisionCardView } from "@sigo/bots/contract";
import type { BotService } from "@sigo/bots/server";
import type { BotPushCategory } from "@sigo/notifications/contract";
import type {
  BotLiveActivitySummary,
  BotPushAlert,
  BotPushSource,
} from "@sigo/notifications/server";
import type { RoutineSummary } from "@sigo/routines/contract";

const MAX_RETAINED_ROUTINE_ALERTS = 100;

export interface RoutineHitNotificationInput {
  readonly botId: string;
  readonly routine: RoutineSummary;
  readonly triggerSummary: string;
  readonly outputText: string;
  readonly turnId?: string | undefined;
}

export interface BotPushSourceOptions {
  /** Returns true when push notifications are muted for this Bot (conversation execution continues). */
  readonly isBotMuted?: ((botId: string) => boolean) | undefined;
  readonly now?: (() => number) | undefined;
}

export interface BotPushSourceHandle extends BotPushSource {
  /** Enqueue a Routine hit push alert into the encrypted push pipeline, honoring Bot mute and Routine cooldown. */
  notifyRoutineHit(input: RoutineHitNotificationInput): boolean;
  /** Wake the push loop after per-Bot mute preferences change. */
  notifyMuteChanged(): void;
}

interface StoredRoutineAlert {
  readonly alert: BotPushAlert;
  readonly readSeqAtCreation: number;
}

function isPushableKind(kind: BotDecisionCardView["kind"]): kind is BotPushCategory {
  return kind === "guardrail" || kind === "delivery" || kind === "error" || kind === "question";
}

function formatBotAlertSubtitle(card: BotDecisionCardView): string {
  const prefix = card.taskNumber !== undefined ? `#${card.taskNumber} ` : "";
  const suffix =
    card.kind === "guardrail"
      ? "Guardrail"
      : card.kind === "delivery"
        ? "delivery"
        : card.kind === "error"
          ? "failed"
          : "question";
  return `${prefix}${card.payload.title} · ${suffix}`;
}

function formatBotAlertTail(card: BotDecisionCardView): readonly string[] {
  if (card.kind === "guardrail") {
    return [card.payload.detail ?? card.payload.ruleLabel, "Open Sigo to review, then approve."];
  }
  if (card.kind === "delivery") {
    const first = card.payload.summary[0];
    return [first ? `${first} Ready for your review.` : "Ready for your review."];
  }
  if (card.kind === "error") {
    return [card.payload.summary];
  }
  if (card.kind === "question") {
    return [card.payload.prompt];
  }
  return [];
}

/**
 * Bridges `BotService` DecisionCards, Routine hit notifications, and task counts into `Notifications`
 * so Host daemon delivers end-to-end encrypted Bot alerts across all four categories and drives iOS Live Activities (SIGO-378).
 * Honors per-Bot `notificationsMuted` and Routine push `Cooldown` while allowing conversation execution to continue.
 */
export function createBotPushSource(
  bots: BotService,
  options: BotPushSourceOptions = {},
): BotPushSourceHandle {
  const clock = options.now ?? (() => Date.now());
  const isMuted = options.isBotMuted ?? (() => false);
  const routineAlerts: StoredRoutineAlert[] = [];
  const lastRoutinePushAt = new Map<string, number>();
  const extraListeners = new Set<() => void>();

  function emitWake(): void {
    for (const listener of extraListeners) {
      try {
        listener();
      } catch {
        // Isolate subscriber failures so other listeners still run.
      }
    }
  }

  function notifyRoutineHit(input: RoutineHitNotificationInput): boolean {
    if (isMuted(input.botId)) return false;
    const bot = bots.getBot(input.botId)?.bot;
    if (!bot) return false;

    const now = clock();
    const cooldownMs = Math.max(0, input.routine.cooldownMs);
    const lastSent = lastRoutinePushAt.get(input.routine.id);
    if (cooldownMs > 0 && lastSent !== undefined && now - lastSent < cooldownMs) {
      return false;
    }
    lastRoutinePushAt.set(input.routine.id, now);

    const token = input.turnId ?? String(now);
    const cardId = `routine:${input.routine.id}:${token}`;
    const alert: BotPushAlert = {
      key: `bot:${bots.environmentId}:${bot.id}:${cardId}`,
      category: "delivery",
      environmentId: bots.environmentId,
      botId: bot.id,
      botName: bot.name,
      cardId,
      cardVersion: 1,
      title: bot.name,
      message: `${input.routine.name} · ${input.triggerSummary}`,
      tail: [input.outputText.trim() || "Routine completed."],
      createdAt: now,
      resolved: false,
    };
    routineAlerts.push({ alert, readSeqAtCreation: bot.readSeq });
    if (routineAlerts.length > MAX_RETAINED_ROUTINE_ALERTS) {
      routineAlerts.splice(0, routineAlerts.length - MAX_RETAINED_ROUTINE_ALERTS);
    }
    emitWake();
    return true;
  }

  function notifyMuteChanged(): void {
    emitWake();
  }

  return {
    notifyRoutineHit,
    notifyMuteChanged,

    listAlerts(): readonly BotPushAlert[] {
      const alerts: BotPushAlert[] = [];
      const botById = new Map(bots.listBots().map((b) => [b.id, b]));
      for (const bot of botById.values()) {
        const muted = isMuted(bot.id);
        for (const card of bots.listDecisionCards(bot.id)) {
          if (!isPushableKind(card.kind)) continue;
          const category: BotPushCategory = card.kind;
          const optionsList =
            card.kind === "question"
              ? // `Other` takes a typed reply, which a lock-screen button cannot give.
                card.payload.options
                  .filter((option) => !option.typed)
                  .slice(0, 3)
                  .map((option) => ({
                    key: option.key,
                    label: option.label,
                  }))
              : undefined;
          alerts.push({
            key: `bot:${bots.environmentId}:${bot.id}:${card.id}`,
            category,
            environmentId: bots.environmentId,
            botId: bot.id,
            botName: bot.name,
            cardId: card.id,
            cardVersion: card.version,
            ...(card.taskId !== undefined && { taskId: card.taskId }),
            ...(card.taskNumber !== undefined && { taskNumber: card.taskNumber }),
            title: bot.name,
            message: formatBotAlertSubtitle(card),
            tail: formatBotAlertTail(card),
            ...(optionsList !== undefined && optionsList.length > 0 && { options: optionsList }),
            createdAt: card.createdAt,
            resolved: muted || card.status !== "pending",
          });
        }
      }

      for (const entry of routineAlerts) {
        const bot = botById.get(entry.alert.botId);
        const resolved =
          !bot || isMuted(entry.alert.botId) || bot.readSeq > entry.readSeqAtCreation;
        alerts.push({
          ...entry.alert,
          resolved,
        });
      }

      return alerts;
    },

    liveActivity(): BotLiveActivitySummary {
      let running = 0;
      let waiting = 0;
      let latestSince: number | undefined;
      let frontTitle: string | undefined;
      let frontMessage: string | undefined;
      for (const bot of bots.listBots()) {
        for (const task of bots.listTasks(bot.id)) {
          if (task.status === "in_progress" || task.status === "waiting") {
            running += 1;
          } else if (task.status === "needs_you") {
            waiting += 1;
            if (latestSince === undefined || task.updatedAt > latestSince) {
              latestSince = task.updatedAt;
              frontTitle = bot.name;
              frontMessage = `#${task.number} ${task.title}`;
            }
          }
        }
      }
      return {
        running,
        waiting,
        ...(frontTitle !== undefined && { frontTitle }),
        ...(frontMessage !== undefined && { frontMessage }),
        ...(latestSince !== undefined && { frontSince: latestSince }),
      };
    },

    subscribe(listener: () => void): () => void {
      extraListeners.add(listener);
      const unsubBots = bots.subscribe((event) => {
        if (
          event.kind === "decision_card_updated" ||
          event.kind === "task_updated" ||
          event.kind === "bots_updated" ||
          event.kind === "bot_deleted"
        ) {
          listener();
        }
      });
      return () => {
        extraListeners.delete(listener);
        unsubBots();
      };
    },
  };
}

/**
 * Bot push source for a Host daemon whose Bot runtime is built on first use (ADR-0049 decision 8): reports no Bot
 * alerts or activity until `attach` hands it the real source, then forwards to it and wakes the push loop once.
 */
export function deferredBotPushSource(): {
  readonly source: BotPushSource;
  attach(real: BotPushSource): void;
} {
  /** Listener -> its subscription on the real source (undefined until attached). */
  const listeners = new Map<() => void, (() => void) | undefined>();
  let real: BotPushSource | undefined;
  return {
    source: {
      listAlerts: () => real?.listAlerts() ?? [],
      liveActivity: () => real?.liveActivity() ?? { running: 0, waiting: 0 },
      subscribe(listener) {
        listeners.set(listener, real?.subscribe(listener));
        return () => {
          listeners.get(listener)?.();
          listeners.delete(listener);
        };
      },
    },
    attach(next) {
      if (real) return;
      real = next;
      for (const listener of listeners.keys()) {
        listeners.set(listener, next.subscribe(listener));
        listener();
      }
    },
  };
}
