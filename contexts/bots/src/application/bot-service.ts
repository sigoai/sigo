import { randomUUID } from "node:crypto";

import type { BrainBotConfig } from "@sigo/bot-tooling";
import { createDecisionCardStore } from "@sigo/decision-protocol";

import {
  BOTS_TABLE_PREFIX,
  isTurnErrorCard,
  type BotDocument,
  type BotStreamEvent,
  type BotSummary,
} from "../contract.ts";
import { createBotDecisionKindRegistry } from "../domain/guardrails.ts";
import { createBotProofStore } from "../infrastructure/bot-proof-store.ts";
import { createBotTaskStore } from "../infrastructure/bot-task-store.ts";
import { BotModelNotReadyError, BotServiceError, type BotServiceErrorCode } from "./bot-error.ts";
import { createBotQueries } from "./bot-service-bots.ts";
import { activeTurnSnapshot, buildBrainConfig, buildDocuments } from "./bot-service-documents.ts";
import type { BotService } from "./bot-service-interface.ts";
import { createBotMigration } from "./bot-service-migration.ts";
import { createServiceOperations, type ServiceOperations } from "./bot-service-ops.ts";
import { createReadiness } from "./bot-service-readiness.ts";
import {
  drainBotServiceForUpgrade,
  drainEngineOutbox,
  reconcileInterruptedTurns,
  type BotUpgradeDrainResult,
} from "./bot-service-reconcile.ts";
import { createSendOperations } from "./bot-service-send.ts";
import { createBotServiceState, emitEvent, nextRevision } from "./bot-service-state.ts";
import { executeSystemTurn } from "./bot-service-system-turn.ts";
import type { BotServiceOptions } from "./bot-service-types.ts";
import { createBotTaskOrchestrator, type BotTaskOrchestrator } from "./bot-task-orchestrator.ts";
import { BOT_CORE_TOOL_PACK_NAME } from "./bot-tools.ts";
import { createTurnLifecycle } from "./bot-turn-lifecycle.ts";
import { createTurnParts } from "./bot-turn-parts.ts";
import { createTurnSubmissions } from "./bot-turn-submissions.ts";

export { BotModelNotReadyError, BotServiceError, type BotServiceErrorCode };
export type { BotService } from "./bot-service-interface.ts";
export type { BotUpgradeDrainResult };
export type {
  BotServiceOptions,
  ExecuteSystemTurnRequest,
  ExecuteSystemTurnResponse,
  PreprocessedUserMessage,
} from "./bot-service-types.ts";
export type {
  BotTurnFailureDescription,
  BotTurnFailureInput,
  BotTurnSettledRecord,
  BotTurnStartedRecord,
} from "./bot-turn-failure.ts";

/** Construct the authoritative `@sigo/bots` application service. */
export function createBotService(options: BotServiceOptions): BotService {
  const clock = options.now ?? (() => Date.now());
  const toolPackNames = options.toolPackNames ?? [BOT_CORE_TOOL_PACK_NAME];
  const decisionRegistry = options.decisionRegistry ?? createBotDecisionKindRegistry();
  const decisionStore = createDecisionCardStore({
    store: options.store.sqlite,
    tablePrefix: BOTS_TABLE_PREFIX,
    registry: decisionRegistry,
    now: clock,
  });
  const taskStore = createBotTaskStore(options.store.sqlite, options.environmentId);
  const proofStore = createBotProofStore(options.store.sqlite, options.environmentId);
  const state = createBotServiceState();
  const emit = (event: BotStreamEvent): void => emitEvent(state, event);
  const nextRev = (): number => nextRevision(state);

  const brainConfigDeps = {
    files: options.files,
    model: options.model,
    toolPackNames,
    ...(options.getPromptSections !== undefined && {
      getPromptSections: options.getPromptSections,
    }),
  };
  const buildConfig = (bot: BotSummary): BrainBotConfig => buildBrainConfig(bot, brainConfigDeps);
  const buildDocs = (bot: BotSummary): BotDocument[] => buildDocuments(options.files, bot);

  const parts = createTurnParts({ state, store: options.store, clock, emit, nextRev });
  let orchestrator!: BotTaskOrchestrator;
  const lifecycle = createTurnLifecycle({
    state,
    options,
    store: options.store,
    clock,
    emit,
    nextRev,
    getOrchestrator: () => orchestrator,
    parts,
  });
  let opsRef!: ServiceOperations;
  const submissions = createTurnSubmissions({
    state,
    options,
    store: options.store,
    clock,
    parts,
    lifecycle,
    emit,
    nextRev,
    unsubscribeBot: (botId) => opsRef.unsubscribeBot(botId),
  });

  orchestrator = createBotTaskOrchestrator({
    environmentId: options.environmentId,
    store: options.store,
    taskStore,
    proofStore,
    decisionStore,
    ...(options.runPort !== undefined && { runPort: options.runPort }),
    now: clock,
    nextRev,
    emit,
    listBots: () => options.store.listBots(),
    ...(options.beforeDecisionSettled !== undefined && {
      beforeDecisionSettled: options.beforeDecisionSettled,
    }),
    ...(options.onDecisionSettled !== undefined && {
      onDecisionSettled: options.onDecisionSettled,
    }),
    onFallbackBrainMessage: async ({ botId, text, operationId }) => {
      const bot = options.store.getBot(botId);
      if (!bot || bot.status !== "active" || state.recoveryBlocked.has(botId)) return;
      await options.onBotCreated?.(bot);
      await options.engine.ensureBotSession(botId, buildConfig(bot));
      const timestamp = clock();
      const turnId = `turn_${randomUUID().slice(0, 12)}`;
      lifecycle.startTurnMeta({
        botId,
        turnId,
        kind: "system",
        modelSlot: "brain",
        startedAt: timestamp,
      });
      const tracker = await submissions.ensureTracker(botId, turnId, timestamp);
      await submissions.submitTracked(turnId, tracker, {
        botId,
        operationId,
        content: text,
        whenBusy: "steer",
        metadata: { turnId, steered: false },
      });
    },
  });
  orchestrator.recoverPendingDecisions();

  const reconcileDeps = {
    state,
    options,
    store: options.store,
    clock,
    getOrchestrator: () => orchestrator,
    lifecycle,
    buildBrainConfig: buildConfig,
  };
  const reconciled = reconcileInterruptedTurns(reconcileDeps).then(() =>
    drainEngineOutbox(reconcileDeps),
  );

  const readiness = createReadiness({ state, options, emit, nextRev });

  const queries = createBotQueries({
    state,
    options,
    store: options.store,
    clock,
    emit,
    nextRev,
    getOrchestrator: () => orchestrator,
    buildDocuments: buildDocs,
    buildBrainConfig: buildConfig,
    activeTurnSnapshot: (botId) => activeTurnSnapshot(state, options.store, botId),
  });

  const send = createSendOperations({
    state,
    options,
    store: options.store,
    clock,
    emit,
    nextRev,
    reconciled,
    buildBrainConfig: buildConfig,
    requireReadyModel: (bot) => readiness.requireReadyModel(bot),
    getOrchestrator: () => orchestrator,
    parts,
    lifecycle,
    submissions,
  });

  const ops = createServiceOperations({
    state,
    options,
    store: options.store,
    taskStore,
    clock,
    emit,
    nextRev,
    reconciled,
    buildDocuments: buildDocs,
    buildBrainConfig: buildConfig,
    parts,
    submissions,
  });
  opsRef = ops;

  const migration = createBotMigration({
    state,
    options,
    store: options.store,
    taskStore,
    clock,
    emit,
    nextRev,
    getBot: (botId) => queries.getBot(botId),
    buildBrainConfig: buildConfig,
  });

  return {
    environmentId: options.environmentId,
    environmentName: options.environmentName,
    decisionRegistry,
    decisionStore,
    taskStore,
    proofStore,
    ready: () => reconciled,
    getRevision: () => state.revision,
    listBots: () => queries.listBots(),
    getBot: (botId) => queries.getBot(botId),
    publishModelReadiness: (botIds) => readiness.publishModelReadiness(botIds),
    createBot: (input) => queries.createBot(input),
    sendMessage: (input) => send.sendMessage(input),
    stopTurn: (input) => lifecycle.stopTurn(input),
    markRead: (botId, readSeq) => ops.markRead(botId, readSeq),
    updateBot: (input) => ops.updateBot(input),
    getDocument: (botId, kind) => queries.getDocument(botId, kind),
    saveDocument: (botId, kind, content) => queries.saveDocument(botId, kind, content),
    deleteBot: (botId) => ops.deleteBot(botId),
    handleMemoryUpdated: (botId, receipt) => ops.handleMemoryUpdated(botId, receipt),
    recordActivityEntry: (botId, entry) => ops.recordActivityEntry(botId, entry),
    markTurnTainted: (botId) => ops.markTurnTainted(botId),
    getActiveTurnId: (botId) => ops.getActiveTurnId(botId),
    executeSystemTurn: (input) =>
      executeSystemTurn(
        {
          state,
          options,
          store: options.store,
          clock,
          reconciled,
          buildBrainConfig: buildConfig,
          lifecycle,
          submissions,
          waitForTurnIdle: (botId) => ops.waitForTurnIdle(botId),
        },
        input,
      ),
    isBotBusy: (botId) => ops.isBotBusy(botId),
    getCompactionMirror: (botId) => ops.getCompactionMirror(botId),
    refreshBotPrompt: (botId) => ops.refreshBotPrompt(botId),
    listTasks: (botId) => orchestrator.listTasks(botId),
    listDecisionCards: (botId) => orchestrator.listDecisionCards(botId),
    listDelegatedAnswers: (botId) => orchestrator.listDelegatedAnswers(botId),
    listDeliveryProofs: (botId, taskId) => orchestrator.listDeliveryProofs(botId, taskId),
    getDeliveryProof: (proofId) => orchestrator.getDeliveryProof(proofId),
    submitDeliveryProof: (input) => orchestrator.submitDeliveryProof(input),
    updateProofPreviewState: (botId, proofId, patch) =>
      orchestrator.updateProofPreviewState(botId, proofId, patch),
    listInboxEntries: () => orchestrator.listInboxEntries(),
    createTask: (input) => orchestrator.createTask(input),
    updateTask: (input) => orchestrator.updateTask(input),
    startRunForTask: (taskId, options) => orchestrator.startRunForTask(taskId, options),
    openDecisionCard: (input) => orchestrator.openDecisionCard(input),
    answerDecisionCard: async (input, actorLabel = "This computer") => {
      if ("decision" in input.answer && input.answer.decision === "retry") {
        await send.requireReadyModelForRetry(input);
      }
      const result = await orchestrator.answerDecisionCard(input, actorLabel);
      if (
        result.ok &&
        result.card.kind === "error" &&
        isTurnErrorCard(result.card) &&
        result.card.answer?.decision === "retry"
      ) {
        await send.retryTurnFromCard(result.card);
      }
      return result;
    },
    expireDecisionCard: (botId, cardId, reason) =>
      orchestrator.expireDecisionCard(botId, cardId, reason),
    replyToDecisionCard: (input, actorLabel) => orchestrator.replyToDecisionCard(input, actorLabel),
    correctDelegatedAnswer: (input) => orchestrator.correctDelegatedAnswer(input),
    updatePolicy: (input) => orchestrator.updatePolicy(input),
    handleRunInterruption: (input) => orchestrator.handleRunInterruption(input),
    handleRunFailure: (input) => orchestrator.handleRunFailure(input),
    handleRunSucceeded: (runId, summary) => orchestrator.handleRunSucceeded(runId, summary),
    checkActiveRunDurations: () => orchestrator.checkActiveRunDurations(),
    subscribe: (listener) => ops.subscribe(listener),
    listActiveRunningTasks: (botId) => ops.listActiveRunningTasks(botId),
    interruptActiveTasksForMigration: (botId) => ops.interruptActiveTasksForMigration(botId),
    exportBotCoreData: (botId) => migration.exportBotCoreData(botId),
    importBotCoreData: (data, input) => migration.importBotCoreData(data, input),
    finalizeImportedBot: (botId) => migration.finalizeImportedBot(botId),
    waitForTurnIdle: (botId) => ops.waitForTurnIdle(botId),
    drainForUpgrade: (timeoutMs) =>
      drainBotServiceForUpgrade(reconcileDeps, () => ops.waitForTurnIdle(), timeoutMs),
    close: () => ops.close(),
  };
}
