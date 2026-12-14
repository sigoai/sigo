import type { CompactionMirrorRecord } from "@sigo/bot-tooling";

import type {
  BotActivityEntry,
  BotDocument,
  BotStreamEvent,
  BotSummary,
  BotTask,
  UpdateBotRequest,
} from "../contract.ts";
import type { BotStore } from "../infrastructure/bot-store.ts";
import type { BotTaskStore } from "../infrastructure/bot-task-store.ts";
import { BotServiceError } from "./bot-error.ts";
import { CLOSE_SETTLEMENT_GRACE_MS } from "./bot-service-constants.ts";
import type { BotServiceState } from "./bot-service-state.ts";
import type { BotServiceOptions } from "./bot-service-types.ts";
import type { TurnParts } from "./bot-turn-parts.ts";
import type { TurnSubmissions } from "./bot-turn-submissions.ts";

export interface OpsDeps {
  readonly state: BotServiceState;
  readonly options: BotServiceOptions;
  readonly store: BotStore;
  readonly taskStore: BotTaskStore;
  readonly clock: () => number;
  readonly emit: (event: BotStreamEvent) => void;
  readonly nextRev: () => number;
  readonly reconciled: Promise<void>;
  readonly buildDocuments: (bot: BotSummary) => BotDocument[];
  readonly buildBrainConfig: (bot: BotSummary) => import("@sigo/bot-tooling").BrainBotConfig;
  readonly parts: TurnParts;
  readonly submissions: TurnSubmissions;
}

export interface ServiceOperations {
  markRead(botId: string, readSeq: number): BotSummary | undefined;
  updateBot(input: UpdateBotRequest): BotSummary | undefined;
  handleMemoryUpdated(
    botId: string,
    receipt: Extract<BotActivityEntry, { kind: "memory_receipt" }>,
  ): Promise<void>;
  recordActivityEntry(botId: string, entry: BotActivityEntry): Promise<void>;
  markTurnTainted(botId: string): void;
  getActiveTurnId(botId: string): string | undefined;
  isBotBusy(botId: string): boolean;
  getCompactionMirror(botId: string): CompactionMirrorRecord | undefined;
  refreshBotPrompt(botId: string): Promise<void>;
  deleteBot(botId: string): Promise<boolean>;
  subscribe(listener: (event: BotStreamEvent) => void): () => void;
  unsubscribeBot(botId: string): Promise<void>;
  waitForTurnIdle(botId?: string): Promise<void>;
  close(): Promise<void>;
  listActiveRunningTasks(botId: string): import("../contract.ts").BotTask[];
  interruptActiveTasksForMigration(botId: string): Promise<{
    readonly interruptedTaskIds: readonly string[];
    readonly preservedPendingAcceptanceCount: number;
  }>;
}

export function createServiceOperations(deps: OpsDeps): ServiceOperations {
  const { state, options, store, taskStore, clock, emit, nextRev, reconciled } = deps;

  function markRead(botId: string, readSeq: number): BotSummary | undefined {
    const updated = store.markRead(botId, readSeq);
    if (!updated) return undefined;
    emit({
      kind: "bots_updated",
      revision: nextRev(),
      bots: store.listBots(),
    });
    return updated;
  }

  function updateBot(input: UpdateBotRequest): BotSummary | undefined {
    const timestamp = clock();
    let updated: BotSummary | undefined;
    if (input.action === "pause") {
      updated = store.setStatus(input.botId, "paused", timestamp);
    } else if (input.action === "resume") {
      updated = store.setStatus(input.botId, "active", timestamp);
    } else if (input.action === "rename") {
      if (!input.name) {
        throw new BotServiceError("invalid_request", "Rename requires a non-empty name.");
      }
      updated = store.renameBot(input.botId, input.name, timestamp);
    }
    if (!updated) return undefined;
    emit({
      kind: "bots_updated",
      revision: nextRev(),
      bots: store.listBots(),
    });
    return updated;
  }

  async function handleMemoryUpdated(
    botId: string,
    receipt: Extract<BotActivityEntry, { kind: "memory_receipt" }>,
  ): Promise<void> {
    const tracker = state.activeTurns.get(botId);
    if (tracker) {
      deps.parts.publishActivity(botId, tracker, receipt);
    }
    const bot = store.getBot(botId);
    if (!bot) return;

    // Refresh brain prompt sections so subsequent turns immediately see updated MEMORY.md.
    await options.engine.configureBotSession(botId, deps.buildBrainConfig(bot)).catch(() => {
      // Session may not be initialized if called during recovery; ensureBotSession refreshes next turn.
    });

    emit({
      kind: "documents_updated",
      revision: nextRev(),
      botId,
      documents: deps.buildDocuments(bot),
      bot,
    });
  }

  async function recordActivityEntry(botId: string, entry: BotActivityEntry): Promise<void> {
    const tracker = state.activeTurns.get(botId);
    if (tracker) {
      deps.parts.publishActivity(botId, tracker, entry);
    }
    await refreshBotPrompt(botId);
  }

  function markTurnTainted(botId: string): void {
    const tracker = state.activeTurns.get(botId);
    if (tracker) {
      store.markTurnTainted(tracker.turnId);
      return;
    }
    const running = store.getRunningTurn(botId);
    if (running) {
      store.markTurnTainted(running.id);
    }
  }

  function getActiveTurnId(botId: string): string | undefined {
    return state.activeTurns.get(botId)?.turnId ?? store.getRunningTurn(botId)?.id;
  }

  function isBotBusy(botId: string): boolean {
    return state.activeTurns.has(botId) || store.getRunningTurn(botId) !== undefined;
  }

  function getCompactionMirror(botId: string): CompactionMirrorRecord | undefined {
    return store.compactionMirror.getLatest(botId);
  }

  async function refreshBotPrompt(botId: string): Promise<void> {
    const bot = store.getBot(botId);
    if (!bot) return;
    await options.engine.configureBotSession(botId, deps.buildBrainConfig(bot)).catch(() => {
      // Session may not be initialized yet; ensureBotSession refreshes on next turn.
    });
  }

  async function deleteBot(botId: string): Promise<boolean> {
    const existing = store.getBot(botId);
    if (!existing) return false;

    await withdrawBotTrackers(botId);

    await options.engine.deleteBotSession(botId);
    store.deleteBot(botId);
    options.files.deleteBotFiles(botId);
    await options.onBotDeleted?.(botId);

    emit({
      kind: "bot_deleted",
      revision: nextRev(),
      botId,
    });
    emit({
      kind: "bots_updated",
      revision: nextRev(),
      bots: store.listBots(),
    });

    return true;
  }

  function subscribe(listener: (event: BotStreamEvent) => void): () => void {
    state.listeners.add(listener);
    return () => {
      state.listeners.delete(listener);
    };
  }

  async function waitForTurnIdle(botId?: string): Promise<void> {
    await reconciled;
    if (state.pendingSettlements.size > 0) {
      await Promise.allSettled(state.pendingSettlements);
    }
    await options.engine.waitForIdle(botId).catch(() => undefined);
    if (state.pendingSettlements.size > 0) {
      await Promise.allSettled(state.pendingSettlements);
    }
  }

  async function unsubscribeBot(botId: string): Promise<void> {
    const subscription = state.subscriptions.get(botId);
    state.subscriptions.delete(botId);
    await subscription?.then((unsubscribe) => unsubscribe()).catch(() => undefined);
  }

  async function withdrawBotTrackers(botId: string): Promise<void> {
    const trackers = state.turnTrackers.get(botId);
    if (!trackers) return;
    state.turnTrackers.delete(botId);
    state.activeTurns.delete(botId);
    await unsubscribeBot(botId);
    await Promise.allSettled(
      [...trackers].map(async (tracker) => {
        await deps.submissions.removeTracker(botId, tracker);
        await Promise.allSettled(
          [...tracker.handles.keys()].map(async (handle) => handle.abort({ queuedOnly: true })),
        );
      }),
    );
  }

  async function close(): Promise<void> {
    state.closed = true;
    await Promise.allSettled([...state.turnTrackers.keys()].map(withdrawBotTrackers));
    if (state.pendingSettlements.size > 0) {
      // A generation already in flight cannot be withdrawn and settles only once the engine closes.
      // Its turn stays `running` and is reconciled to `interrupted` on the next start (ADR-0057).
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.allSettled(state.pendingSettlements),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, CLOSE_SETTLEMENT_GRACE_MS);
        }),
      ]);
      clearTimeout(timer);
    }
    state.listeners.clear();
  }

  function listActiveRunningTasks(botId: string): BotTask[] {
    return taskStore.listTasks(botId).filter((task) => task.status === "in_progress");
  }

  async function interruptActiveTasksForMigration(botId: string): Promise<{
    readonly interruptedTaskIds: readonly string[];
    readonly preservedPendingAcceptanceCount: number;
  }> {
    await withdrawBotTrackers(botId);

    const now = clock();
    const tasks = taskStore.listTasks(botId);
    const interruptedTaskIds: string[] = [];
    let preservedPendingAcceptanceCount = 0;

    for (const task of tasks) {
      if (task.status === "needs_you") {
        preservedPendingAcceptanceCount += 1;
        continue;
      }
      if (task.status !== "in_progress") continue;
      for (const run of taskStore.listRunsForTask(task.id)) {
        if (run.status === "running" || run.status === "blocked") {
          taskStore.updateRun(run.id, {
            status: "canceled",
            finishedAt: now,
            exitSummary: "Interrupted for Bot migration",
          });
        }
      }
      taskStore.updateTask(task.id, {
        status: "canceled",
        activeTerminal: null,
        completedAt: now,
        updatedAt: now,
      });
      interruptedTaskIds.push(task.id);
    }

    emit({
      kind: "bots_updated",
      revision: nextRev(),
      bots: store.listBots(),
    });
    return { interruptedTaskIds, preservedPendingAcceptanceCount };
  }

  return {
    markRead,
    updateBot,
    handleMemoryUpdated,
    recordActivityEntry,
    markTurnTainted,
    getActiveTurnId,
    isBotBusy,
    getCompactionMirror,
    refreshBotPrompt,
    deleteBot,
    subscribe,
    unsubscribeBot,
    waitForTurnIdle,
    close,
    listActiveRunningTasks,
    interruptActiveTasksForMigration,
  };
}
