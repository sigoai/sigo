import type { IncomingMessage, ServerResponse } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

import type { BotRuntime } from "./bot-runtime.ts";
import { hasPendingDurableRuntimeWork } from "./bot-state.ts";
import { readJson, reject, send } from "./http-io.ts";
import type { LivePreviewBroker } from "./live-preview.ts";
import { runtimeDrainInputSchema, type RuntimeDrainResult } from "./runtime-worker-contract.ts";
import { sendParent } from "./worker-transport.ts";

export interface RuntimeWorkerDrainDeps {
  readonly runtime: BotRuntime | undefined;
  readonly pending: ReadonlySet<Promise<void>>;
  readonly stopAccepting: () => void;
  readonly stopScheduler: () => void;
  readonly waitForLoops: () => Promise<void>;
}

/**
 * Drain active Bot turns, Routine ticks, and in-flight Runtime requests within a bounded window
 * before a planned Host daemon upgrade restart (ADR-0067).
 */
export async function drainRuntimeWorkerWork(
  deps: RuntimeWorkerDrainDeps,
  timeoutMs: number,
): Promise<RuntimeDrainResult> {
  deps.stopAccepting();
  deps.stopScheduler();
  const { runtime } = deps;
  if (!runtime) {
    return { drained: true, timedOut: false, interruptedTurns: 0, uncertainActionCount: 0 };
  }

  const deadline = Date.now() + Math.max(0, Math.floor(timeoutMs));
  const remainingMs = () => Math.max(0, deadline - Date.now());

  if (deps.pending.size > 0) {
    const budget = remainingMs();
    if (budget > 0) {
      await Promise.race([Promise.allSettled(deps.pending), delay(budget)]);
    }
  }

  while (runtime.routinesRuntime.isBusy() && remainingMs() > 0) {
    await delay(Math.min(25, remainingMs()));
  }

  const botDrain = await runtime.bots.drainForUpgrade(remainingMs());
  const loopGrace = Math.min(250, Math.max(50, remainingMs()));
  await Promise.race([deps.waitForLoops(), delay(loopGrace)]);

  const timedOut = !botDrain.completedCleanly || runtime.routinesRuntime.isBusy();
  return {
    drained: !timedOut,
    timedOut,
    interruptedTurns: botDrain.interruptedTurns,
    uncertainActionCount: botDrain.uncertainActionCount,
  };
}

export function handleRuntimeDrainRequest(
  request: IncomingMessage,
  response: ServerResponse,
  lifecycle: Promise<void>,
  deps: RuntimeWorkerDrainDeps,
): Promise<void> {
  const transition = lifecycle.then(async () => {
    const rawBody = await readJson(request).catch(() => ({}));
    const parsed = runtimeDrainInputSchema.safeParse(rawBody);
    const timeoutMs = parsed.success ? parsed.data.timeoutMs : 5_000;
    return drainRuntimeWorkerWork(deps, timeoutMs);
  });
  void transition.then(
    (result) => send(response, 200, result),
    (error: unknown) => {
      console.error("Runtime worker drain failed.", error);
      reject(response, 503, "runtime_unavailable");
    },
  );
  return transition.then(
    () => undefined,
    () => undefined,
  );
}

export function publishRuntimePush(current: BotRuntime): void {
  sendParent({
    type: "push",
    alerts: current.botPushSource.listAlerts(),
    activity: current.botPushSource.liveActivity(),
  });
}

export function nextRuntimeWakeAt(current: BotRuntime): number | null {
  const wakeTimes = [
    current.botBrainEngine.getWakeState().nextWakeAt,
    current.routines.getNextScheduledWakeAt(),
    current.modelAccess.getNextWakeAt(),
  ].filter((time): time is number => typeof time === "number" && Number.isFinite(time));
  return wakeTimes.length ? Math.min(...wakeTimes) : null;
}

export function isRuntimeWorkerBusy(
  current: BotRuntime,
  state: {
    readonly pendingCount: number;
    readonly streamCount: number;
    readonly hasLivePreview: boolean;
    readonly resolvedPreview: LivePreviewBroker | undefined;
  },
): boolean {
  if (state.pendingCount > 0 || state.streamCount > 0) return true;
  if (current.botBrainEngine.getWakeState().active) return true;
  if (current.routinesRuntime.isBusy()) return true;
  if (current.codingPlanSignIn.hasActiveSignIn()) return true;
  if (
    state.hasLivePreview &&
    (!state.resolvedPreview || state.resolvedPreview.hasActiveSessions())
  ) {
    return true;
  }
  if (current.bots.listBots().some((bot) => current.bots.isBotBusy(bot.id))) return true;
  if (current.bots.taskStore.listActiveRuns().length > 0) return true;
  const exhaustedBotIds = new Set<string>();
  for (const window of current.modelAccess.getQuotaSnapshot().windows) {
    if (window.status !== "exhausted") continue;
    for (const botId of window.affectedBotIds) exhaustedBotIds.add(botId);
  }
  return hasPendingDurableRuntimeWork(current.botsSqlite, exhaustedBotIds);
}
