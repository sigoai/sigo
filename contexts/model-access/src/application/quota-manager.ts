import type {
  CoalescedQuotaEvent,
  ConsolidatedWakeBatch,
  GetQuotaResponse,
  QuotaWindowState,
} from "../contract.ts";
import type { ModelAccessStore } from "../infrastructure/model-access-store.ts";

const BASE_PROBE_INTERVAL_MS = 60_000;
const MAX_PROBE_INTERVAL_MS = 60 * 60_000;

export interface QuotaTimerScheduler {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface ReportQuotaExhaustedInput {
  readonly subscriptionKey: string;
  readonly resetsAt?: number | undefined;
  readonly reason: string;
  readonly affectedBotIds?: readonly string[] | undefined;
}

export interface EnqueueQuotaEventInput {
  readonly subscriptionKey: string;
  readonly botId: string;
  readonly taskId?: string | undefined;
  readonly routineId?: string | undefined;
  readonly source: string;
  readonly entityKey: string;
  readonly payload: Record<string, unknown>;
}

export interface QuotaManagerOptions {
  readonly store: ModelAccessStore;
  readonly now?: (() => number) | undefined;
  readonly timerScheduler?: QuotaTimerScheduler | undefined;
  readonly onQuotaExhausted?: ((window: QuotaWindowState) => void | Promise<void>) | undefined;
  readonly onQuotaResume?:
    | ((batches: readonly ConsolidatedWakeBatch[]) => void | Promise<void>)
    | undefined;
}

export interface QuotaManager {
  reportExhausted(input: ReportQuotaExhaustedInput): QuotaWindowState;
  enqueueEvent(input: EnqueueQuotaEventInput): CoalescedQuotaEvent;
  isExhausted(subscriptionKey: string): boolean;
  exhaustedSubscriptionKeys(): Set<string>;
  getSnapshot(): GetQuotaResponse;
  getNextWakeAt(): number | undefined;
  flushDueWindows(): Promise<readonly ConsolidatedWakeBatch[]>;
  clearWindow(subscriptionKey: string): Promise<{
    readonly window: QuotaWindowState;
    readonly batches: readonly ConsolidatedWakeBatch[];
  }>;
  waitForPendingWake(): Promise<void>;
  close(): void;
}

/** Canonical target key grouping coalesced events per `(botId, routineId | taskId)`. */
export function buildQuotaTargetKey(input: {
  readonly botId: string;
  readonly taskId?: string | undefined;
  readonly routineId?: string | undefined;
}): string {
  if (input.routineId) return `routine:${input.botId}:${input.routineId}`;
  if (input.taskId) return `task:${input.botId}:${input.taskId}`;
  return `bot:${input.botId}`;
}

function defaultTimerScheduler(): QuotaTimerScheduler {
  const handles = new Map<symbol, ReturnType<typeof setTimeout>>();
  return {
    setTimeout(callback, delayMs) {
      const token = Symbol("quota-timer");
      const handle = setTimeout(() => {
        handles.delete(token);
        callback();
      }, delayMs);
      handle.unref?.();
      handles.set(token, handle);
      return token;
    },
    clearTimeout(token) {
      if (typeof token !== "symbol") return;
      const handle = handles.get(token);
      if (handle !== undefined) {
        handles.delete(token);
        clearTimeout(handle);
      }
    },
  };
}

function computeResetAt(
  explicitResetsAt: number | undefined,
  existing: QuotaWindowState | undefined,
  now: number,
): { readonly resetsAt: number; readonly probeCount: number } {
  if (explicitResetsAt !== undefined && explicitResetsAt > now) {
    return { resetsAt: explicitResetsAt, probeCount: 0 };
  }
  const priorProbes = existing?.status === "exhausted" ? existing.probeCount : 0;
  const nextProbeCount = priorProbes + 1;
  const backoffMs = Math.min(
    MAX_PROBE_INTERVAL_MS,
    BASE_PROBE_INTERVAL_MS * 2 ** Math.min(nextProbeCount - 1, 10),
  );
  return { resetsAt: now + backoffMs, probeCount: nextProbeCount };
}

function groupIntoBatches(
  subscriptionKey: string,
  events: readonly CoalescedQuotaEvent[],
  resumedAt: number,
): ConsolidatedWakeBatch[] {
  const byTarget = new Map<string, CoalescedQuotaEvent[]>();
  for (const event of events) {
    const list = byTarget.get(event.targetKey) ?? [];
    list.push(event);
    byTarget.set(event.targetKey, list);
  }
  const batches: ConsolidatedWakeBatch[] = [];
  for (const [targetKey, group] of byTarget.entries()) {
    const first = group[0];
    if (!first) continue;
    const totalEventCount = group.reduce((sum, item) => sum + item.eventCount, 0);
    batches.push({
      subscriptionKey,
      targetKey,
      botId: first.botId,
      ...(first.taskId !== undefined && { taskId: first.taskId }),
      ...(first.routineId !== undefined && { routineId: first.routineId }),
      events: group,
      totalEventCount,
      resumedAt,
    });
  }
  return batches;
}

/**
 * Environment-scoped rolling quota manager (ADR-0032):
 * - Shares `QuotaWindowState(exhausted, resetsAt)` across all Bots on the environment using the same subscription.
 * - Arms at most one wake timer for the earliest `resetsAt` across exhausted windows.
 * - Coalesces repeated events in place by `(subscriptionKey, targetKey, source, entityKey)` so resume triggers
 *   at most one consolidated `BotTurn` per `(botId, routineId | taskId)`.
 */
export function createQuotaManager(options: QuotaManagerOptions): QuotaManager {
  const clock = options.now ?? (() => Date.now());
  const scheduler = options.timerScheduler ?? defaultTimerScheduler();

  let timerHandle: unknown;
  let scheduledWakeAt: number | undefined;
  let closed = false;
  let pendingWake: Promise<void> = Promise.resolve();

  function clearTimer(): void {
    if (timerHandle !== undefined) {
      scheduler.clearTimeout(timerHandle);
      timerHandle = undefined;
      scheduledWakeAt = undefined;
    }
  }

  function computeEarliestWakeAt(): number | undefined {
    let earliest: number | undefined;
    for (const window of options.store.listQuotaWindows()) {
      if (window.status !== "exhausted" || window.resetsAt === null) continue;
      if (earliest === undefined || window.resetsAt < earliest) {
        earliest = window.resetsAt;
      }
    }
    return earliest;
  }

  function rearmSingleTimer(): void {
    if (closed) return;
    const earliest = computeEarliestWakeAt();
    if (earliest === undefined) {
      clearTimer();
      return;
    }
    if (timerHandle !== undefined && scheduledWakeAt === earliest) {
      return;
    }
    clearTimer();
    scheduledWakeAt = earliest;
    const delayMs = Math.max(0, earliest - clock());
    timerHandle = scheduler.setTimeout(() => {
      timerHandle = undefined;
      scheduledWakeAt = undefined;
      if (closed) return;
      const run = flushDueWindows()
        .then(() => undefined)
        .catch(() => undefined);
      pendingWake = pendingWake.then(() => run);
    }, delayMs);
  }

  function resumeWindowNow(
    subscriptionKey: string,
    now: number,
  ): {
    readonly window: QuotaWindowState;
    readonly batches: readonly ConsolidatedWakeBatch[];
  } {
    return options.store.sqlite.transaction((tx) => {
      const drained = options.store.drainQueuedEvents(subscriptionKey, tx);
      const window = options.store.upsertQuotaWindow(
        {
          subscriptionKey,
          status: "ok",
          exhaustedAt: null,
          resetsAt: null,
          probeCount: 0,
          reason: null,
          affectedBotIds: [],
          now,
        },
        tx,
      );
      return {
        window,
        batches: groupIntoBatches(subscriptionKey, drained, now),
      };
    });
  }

  async function flushDueWindows(): Promise<readonly ConsolidatedWakeBatch[]> {
    const now = clock();
    const due = options.store
      .listQuotaWindows()
      .filter((w) => w.status === "exhausted" && w.resetsAt !== null && w.resetsAt <= now);

    const allBatches: ConsolidatedWakeBatch[] = [];
    for (const window of due) {
      const { batches } = resumeWindowNow(window.subscriptionKey, now);
      allBatches.push(...batches);
    }

    rearmSingleTimer();

    if (allBatches.length > 0 && options.onQuotaResume) {
      await options.onQuotaResume(allBatches);
    }
    return allBatches;
  }

  // Re-arm timer on startup if `bots.sqlite` already has persisted exhausted windows.
  rearmSingleTimer();

  return {
    reportExhausted(input: ReportQuotaExhaustedInput): QuotaWindowState {
      const now = clock();
      const existing = options.store.getQuotaWindow(input.subscriptionKey);
      const mergedBots = [
        ...(existing?.status === "exhausted" ? existing.affectedBotIds : []),
        ...(input.affectedBotIds ?? []),
      ];
      const { resetsAt, probeCount } = computeResetAt(input.resetsAt, existing, now);

      const saved = options.store.upsertQuotaWindow({
        subscriptionKey: input.subscriptionKey,
        status: "exhausted",
        exhaustedAt: existing?.status === "exhausted" ? (existing.exhaustedAt ?? now) : now,
        resetsAt,
        probeCount,
        reason: input.reason,
        affectedBotIds: mergedBots,
        now,
      });

      rearmSingleTimer();
      if (options.onQuotaExhausted) {
        void Promise.resolve(options.onQuotaExhausted(saved)).catch(() => undefined);
      }
      return saved;
    },

    enqueueEvent(input: EnqueueQuotaEventInput): CoalescedQuotaEvent {
      const now = clock();
      const targetKey = buildQuotaTargetKey(input);
      return options.store.enqueueQuotaEvent({
        subscriptionKey: input.subscriptionKey,
        targetKey,
        botId: input.botId,
        ...(input.taskId !== undefined && { taskId: input.taskId }),
        ...(input.routineId !== undefined && { routineId: input.routineId }),
        source: input.source,
        entityKey: input.entityKey,
        payload: input.payload,
        now,
      });
    },

    isExhausted(subscriptionKey: string): boolean {
      return options.store.getQuotaWindow(subscriptionKey)?.status === "exhausted";
    },

    exhaustedSubscriptionKeys(): Set<string> {
      const set = new Set<string>();
      for (const window of options.store.listQuotaWindows()) {
        if (window.status === "exhausted") set.add(window.subscriptionKey);
      }
      return set;
    },

    getSnapshot(): GetQuotaResponse {
      const windows = options.store.listQuotaWindows();
      const queuedEvents = options.store.listQueuedEvents();
      const nextWakeAt = computeEarliestWakeAt() ?? null;
      return { windows, queuedEvents, nextWakeAt };
    },

    getNextWakeAt(): number | undefined {
      return computeEarliestWakeAt();
    },

    flushDueWindows,

    async clearWindow(subscriptionKey: string): Promise<{
      readonly window: QuotaWindowState;
      readonly batches: readonly ConsolidatedWakeBatch[];
    }> {
      const now = clock();
      const result = resumeWindowNow(subscriptionKey, now);
      rearmSingleTimer();
      if (result.batches.length > 0 && options.onQuotaResume) {
        await options.onQuotaResume(result.batches);
      }
      return result;
    },

    async waitForPendingWake(): Promise<void> {
      await pendingWake;
    },

    close(): void {
      closed = true;
      clearTimer();
    },
  };
}
