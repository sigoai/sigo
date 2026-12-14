import type { BotService } from "@sigo/bots/server";
import { createModelAccessService, type ModelAccessService } from "@sigo/model-access/server";
import {
  createBrainProviderRegistry,
  DEFAULT_CLI_TURN_DEADLINES,
  type BrainProviderRegistryHandle,
  type ModelTurnTimeoutReport,
} from "@sigo/pi-brain-adapter";
import type { openNodeSqliteStore } from "@sigo/sqlite-store";

import type { BotRunSupervisorOptions } from "./bot-run-supervisor.ts";
import { readProviderBaseUrlOverrides } from "./bot-runtime-storage.ts";
import { createBotTurnLog } from "./bot-turn-log.ts";
import type { HostDaemonOptions } from "./daemon.ts";
import { createLocalLoginShell } from "./host-login-shell.ts";
import {
  findBotsUsingSubscription,
  resumeCoalescedQuotaBatches,
  suspendTasksForQuotaWindow,
  syncCredentialsIntoBrainRegistry,
} from "./model-access-runtime.ts";

export interface BotModelAccessRuntimeInput {
  readonly options: HostDaemonOptions;
  readonly botsSqlite: ReturnType<typeof openNodeSqliteStore>;
  readonly environmentId: string;
  readonly stateDirectory: string;
  readonly getBots: () => BotService | undefined;
}

export interface BotModelAccessRuntime {
  readonly modelAccess: ModelAccessService;
  readonly providerRegistry: BrainProviderRegistryHandle;
  readonly botTurnLog: ReturnType<typeof createBotTurnLog>;
  readonly botTurnDeadlines: typeof DEFAULT_CLI_TURN_DEADLINES | undefined;
  readonly onRunQuotaExhausted: NonNullable<BotRunSupervisorOptions["onRunQuotaExhausted"]>;
}

/**
 * Model access, provider registry, turn log, and quota wiring for the Host daemon Bot runtime.
 */
export async function createBotModelAccessRuntime(
  input: BotModelAccessRuntimeInput,
): Promise<BotModelAccessRuntime> {
  const { options, botsSqlite, environmentId, stateDirectory, getBots } = input;
  // Every Bot turn ends: coding plan, API key, and custom endpoint turns share these deadlines.
  const botTurnDeadlines =
    options.botTurnDeadlines !== undefined
      ? { ...DEFAULT_CLI_TURN_DEADLINES, ...options.botTurnDeadlines }
      : undefined;
  let recordModelTimeout: ((report: ModelTurnTimeoutReport) => void) | undefined;
  const providerRegistry = createBrainProviderRegistry({
    modelTurnSupervision: {
      ...(botTurnDeadlines !== undefined && { deadlines: botTurnDeadlines }),
      onTimeout: (report) => recordModelTimeout?.(report),
    },
  });

  const providerBaseUrls =
    options.modelAccess?.providerBaseUrls ?? readProviderBaseUrlOverrides(process.env);
  const modelAccess = createModelAccessService({
    sqlite: botsSqlite,
    environmentId,
    stateDirectory,
    ...(options.modelAccess?.masterKey !== undefined && {
      masterKey: options.modelAccess.masterKey,
    }),
    loginShell: options.modelAccess?.loginShell ?? createLocalLoginShell(),
    ...(options.modelAccess?.fetchFn !== undefined && {
      fetchFn: options.modelAccess.fetchFn,
    }),
    ...(providerBaseUrls !== undefined && { providerBaseUrls }),
    ...(options.modelAccess?.lookupHost !== undefined && {
      lookupHost: options.modelAccess.lookupHost,
    }),
    ...(options.modelAccess?.allowLoopbackForTests !== undefined && {
      allowLoopbackForTests: options.modelAccess.allowLoopbackForTests,
    }),
    ...(options.modelAccess?.timerScheduler !== undefined && {
      timerScheduler: options.modelAccess.timerScheduler,
    }),
    ...(options.modelAccess?.now !== undefined && { now: options.modelAccess.now }),
    onCredentialsChanged: () => {
      syncCredentialsIntoBrainRegistry(
        modelAccess,
        providerRegistry,
        options.modelAccess?.fetchFn,
        providerBaseUrls,
      );
    },
    onReadinessInputsChanged: () => getBots()?.publishModelReadiness(),
    onQuotaExhausted: async (window) => {
      const botsService = getBots();
      if (!botsService) return;
      await suspendTasksForQuotaWindow(
        window,
        botsService,
        modelAccess,
        options.modelAccess?.now?.() ?? Date.now(),
      );
    },
    onQuotaResume: async (batches) => {
      const botsService = getBots();
      if (!botsService) return;
      botsService.publishModelReadiness();
      await resumeCoalescedQuotaBatches(
        batches,
        botsService,
        options.modelAccess?.now?.() ?? Date.now(),
      );
    },
  });

  const botTurnLog = createBotTurnLog({ stateDirectory, modelAccess });
  recordModelTimeout = (report) => botTurnLog.recordModelTimeout(report);
  await modelAccess.detectCliAgents();
  syncCredentialsIntoBrainRegistry(
    modelAccess,
    providerRegistry,
    options.modelAccess?.fetchFn,
    providerBaseUrls,
  );

  const onRunQuotaExhausted: NonNullable<BotRunSupervisorOptions["onRunQuotaExhausted"]> = async (
    event,
  ) => {
    const botsService = getBots();
    if (!botsService) return;
    const affectedBotIds = findBotsUsingSubscription(
      botsService,
      modelAccess,
      event.subscriptionKey,
      [event.botId],
    );
    modelAccess.reportQuotaExhausted({
      subscriptionKey: event.subscriptionKey,
      ...(event.resetsAt !== undefined && { resetsAt: event.resetsAt }),
      reason: event.reason,
      affectedBotIds,
    });
    modelAccess.enqueueQuotaEvent({
      subscriptionKey: event.subscriptionKey,
      botId: event.botId,
      taskId: event.taskId,
      source: "run_quota_exhausted",
      entityKey: `task:${event.taskId}`,
      payload: { runId: event.runId, reason: event.reason },
    });
  };

  return {
    modelAccess,
    providerRegistry,
    botTurnLog,
    botTurnDeadlines,
    onRunQuotaExhausted,
  };
}
