import type { BotRuntime } from "./bot-runtime.ts";
import { hasPendingDurableRuntimeWork } from "./bot-state.ts";
import type { LivePreviewBroker } from "./live-preview.ts";
import { sendParent } from "./worker-transport.ts";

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
