import { join } from "node:path";

import type { BrainModelRef } from "@sigo/bot-tooling";
import {
  BOT_CORE_TOOL_PACK_NAME,
  createBotFileStore,
  createBotService,
  createBotStore,
  type BotService,
} from "@sigo/bots/server";
import {
  CONNECTOR_TOOL_PACK_NAME,
  createConnectorService,
  createConnectorStore,
  createConnectorVault,
  loadOrCreateVaultMasterKey,
} from "@sigo/connectors/server";
import { CoreSessions, environmentName, loadRelayIdentity } from "@sigo/environment/server";
import type { ModelAccessService } from "@sigo/model-access/server";
import { ROUTINES_TOOL_PACK_NAME } from "@sigo/routines/server";
import {
  createSkillFileStore,
  createSkillService,
  createSkillStore,
  SKILLS_TOOL_PACK_NAME,
} from "@sigo/skills/server";
import { openNodeSqliteStore, runNamespaceMigrations } from "@sigo/sqlite-store";

import { createBotPushSource, type BotPushSourceHandle } from "./bot-push-alerts.ts";
import { createBotRunSupervisor } from "./bot-run-supervisor.ts";
import { createBotBrainEngine } from "./bot-runtime-engine.ts";
import { createBotModelAccessRuntime } from "./bot-runtime-model-access.ts";
import { BOT_RUNTIME_MIGRATIONS } from "./bot-runtime-storage.ts";
import { createBotToolRuntime } from "./bot-runtime-tools.ts";
import { createBotSnapshotPublisher } from "./bot-snapshots.ts";
import { botsSqlitePath } from "./bot-state.ts";
import { createCodingPlanSignIn } from "./coding-plan-sign-in.ts";
import { createConnectorGuardrailBridge } from "./connectors-api.ts";
import type { HostDaemonOptions } from "./daemon.ts";
import {
  prepareCredentialForTurn,
  recoverCredentialFromTurnSuccess,
  updateCredentialStatusFromTurnFailure,
} from "./model-access-runtime.ts";
import { createRoutinesRuntime } from "./routines-runtime.ts";
import { createSkillsBotBridge } from "./skills-api.ts";

/**
 * Placeholder Bot service model: every Bot turn resolves the Bot's own model through
 * `resolveBotBrainModelRef` (ADR-0057), which throws for `No model`, so this ref never reaches a
 * provider. Production registers no scripted model.
 */
const BOT_MODEL_RESOLVED_PER_TURN: BrainModelRef = {
  provider: "sigo-bot-model",
  modelId: "resolved-per-turn",
};

/** Sign with the environment private key (ECDSA P-256, SHA-256; WebCrypto outputs P1363), base64url-encoded. */
export async function signEnvironmentMessage(
  signingKey: Awaited<ReturnType<typeof loadRelayIdentity>>["signingKey"],
  message: string,
): Promise<string> {
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    signingKey,
    new TextEncoder().encode(message),
  );
  return Buffer.from(signature).toString("base64url");
}

export { checkBotRuntimeStorage, readProviderBaseUrlOverrides } from "./bot-runtime-storage.ts";

/** Everything `createBotRuntime` needs from the Host daemon composition root. */
interface BotRuntimeDeps {
  readonly options: HostDaemonOptions;
  readonly environmentId: string;
  readonly coreSessions: CoreSessions;
  readonly projection: NonNullable<CoreSessions["projection"]>;
  readonly identity: Awaited<ReturnType<typeof loadRelayIdentity>>;
  readonly serviceOrigin: () => URL | undefined;
  readonly resetConditionBaselines?: boolean | undefined;
  readonly onRoutineActivityChanged?: (() => void) | undefined;
}

/**
 * Bot runtime (ADR-0030, ADR-0031): Bots, Skills (with disk sync), Connectors, Model access (with CLI agent detection),
 * Routines, and the Pi engine. A Desktop-hosted Host daemon builds it on first use (ADR-0049 decision 8); the Live Preview
 * listener is a separate lazily built subsystem.
 */
export async function createBotRuntime(deps: BotRuntimeDeps): Promise<BotRuntime> {
  const { options, environmentId, coreSessions, identity, serviceOrigin } = deps;
  const { stateDirectory } = options;
  const sharedProjection = deps.projection;
  // Shared authoritative `bots.sqlite` + disposable `pi-engine.sqlite`.
  const botsSqlite = (options.openBotStore ?? openNodeSqliteStore)(botsSqlitePath(stateDirectory), {
    privateDir: true,
  });
  runNamespaceMigrations(botsSqlite, BOT_RUNTIME_MIGRATIONS);
  const botFiles = createBotFileStore(join(stateDirectory, "bots"));
  const botStore = createBotStore(botsSqlite, botFiles);
  const skillStore = createSkillStore(botsSqlite);
  const skillFiles = createSkillFileStore(
    join(stateDirectory, "skills"),
    join(stateDirectory, "skills-mounts"),
  );
  const skills = createSkillService({ store: skillStore, files: skillFiles });
  skills.syncAllActiveSkillsToDisk();
  let botsRef: BotService | undefined;
  let botBrainEngineRef: Awaited<ReturnType<typeof createBotBrainEngine>> | undefined;
  const skillsBridge = createSkillsBotBridge({
    skills,
    getBots: () => botsRef,
    getEngine: () => botBrainEngineRef,
  });

  const connectorGuardrailBridge = createConnectorGuardrailBridge({
    getBots: () => botsRef,
  });
  const connectorVault = createConnectorVault(loadOrCreateVaultMasterKey(stateDirectory));
  const connectorStore = createConnectorStore({
    sqlite: botsSqlite,
    vault: connectorVault,
    environmentId,
  });
  // A credential this vault cannot read affects only its own connection (ADR-0068).
  const unreadable = connectorStore.quarantineUnreadableConnections(Date.now());
  if (unreadable > 0)
    console.error(`${unreadable} connector connection(s) need to be reconnected on this computer.`);
  const connectors = createConnectorService({
    store: connectorStore,
    defaultRelayOrigin: () => serviceOrigin()?.origin,
    onOpenGuardrailDecision: connectorGuardrailBridge.openGuardrailDecision,
  });

  const { modelAccess, providerRegistry, botTurnLog, botTurnDeadlines, onRunQuotaExhausted } =
    await createBotModelAccessRuntime({
      options,
      botsSqlite,
      environmentId,
      stateDirectory,
      getBots: () => botsRef,
    });

  const botRunSupervisor = createBotRunSupervisor({
    environmentId,
    stateDirectory,
    coreSessions,
    projection: sharedProjection,
    getBots: () => botsRef,
    mountSkillsForRun: (mountInput) => skills.mountSkillsForRun(mountInput),
    onRunQuotaExhausted,
    chatStateDirectory: stateDirectory,
  });
  const codingPlanSignIn = createCodingPlanSignIn({
    coreSessions,
    projection: sharedProjection,
    modelAccess,
  });
  let botPushSourceRef: BotPushSourceHandle | undefined;
  const routinesRuntime = createRoutinesRuntime({
    sqlite: botsSqlite,
    stateDirectory,
    environmentId,
    getBots: () => botsRef,
    skills,
    connectors,
    modelAccess,
    serviceOrigin,
    signEnvironmentMessage: (message) => signEnvironmentMessage(identity.signingKey, message),
    onRoutineHitNotification: (input) => {
      botPushSourceRef?.notifyRoutineHit(input);
    },
    onBotMuteChanged: () => {
      botPushSourceRef?.notifyMuteChanged();
    },
    ...(deps.resetConditionBaselines !== undefined && {
      resetConditionBaselines: deps.resetConditionBaselines,
    }),
    ...(deps.onRoutineActivityChanged !== undefined && {
      onActivityChanged: deps.onRoutineActivityChanged,
    }),
    testOptions: options.routines,
  });
  const routines = routinesRuntime.service;
  const { toolPacks: botToolPacks, capabilityGate: botCapabilityGate } = createBotToolRuntime({
    botStore,
    botFiles,
    skills,
    connectors,
    connectorStore,
    routines,
    getBots: () => botsRef,
    skillsBridge,
  });
  const botBrainEngine = await createBotBrainEngine({
    stateDirectory,
    options,
    modelAccess,
    providerRegistry,
    botToolPacks,
    capabilityGate: botCapabilityGate,
    botStore,
    botTurnLog,
    botTurnDeadlines,
    getBots: () => botsRef,
    skillsBridge,
  });
  botBrainEngineRef = botBrainEngine;
  const turnSlotsByTurnId = new Map<string, "brain" | "routineCheap">();
  const bots = createBotService({
    environmentId,
    environmentName: environmentName(),
    store: botStore,
    files: botFiles,
    engine: botBrainEngine,
    model: BOT_MODEL_RESOLVED_PER_TURN,
    toolPackNames: [
      BOT_CORE_TOOL_PACK_NAME,
      SKILLS_TOOL_PACK_NAME,
      CONNECTOR_TOOL_PACK_NAME,
      ROUTINES_TOOL_PACK_NAME,
    ],
    runPort: botRunSupervisor,
    getPromptSections: (bot) => skillsBridge.getPromptSections(bot),
    onBotCreated: (bot) => {
      // A new Bot starts on the first Ready coding plan, or with No model (ADR-0057).
      modelAccess.pickModelForNewBot(bot.id);
      return skillsBridge.onBotCreated(bot);
    },
    onBotDeleted: async (botId) => {
      skillsBridge.onBotDeleted(botId);
      modelAccess.deleteBotModel(botId);
      await routines.deleteRoutinesForBot(botId);
      await botRunSupervisor.cleanupBotWorktrees(botId);
    },
    beforeDecisionSettled: (card, answer) => routinesRuntime.beforeDecisionSettled(card, answer),
    onDecisionSettled: async (card, answer) => {
      routinesRuntime.onDecisionSettled(card, answer);
      await skillsBridge.onDecisionSettled(card, answer);
    },
    preprocessUserMessage: (msg) =>
      routinesRuntime.scrubUserMessage(msg.text, skillsBridge.preprocessUserMessage(msg)),
    describeTurnFailure: (input) => {
      updateCredentialStatusFromTurnFailure(modelAccess, {
        ...input,
        modelSlot: turnSlotsByTurnId.get(input.turnId),
      });
      return botTurnLog.describeTurnFailure(input);
    },
    onTurnStarted: (record) => {
      turnSlotsByTurnId.set(record.turnId, record.modelSlot);
      botTurnLog.recordTurnStarted(record);
    },
    onTurnSettled: (record) => {
      turnSlotsByTurnId.delete(record.turnId);
      recoverCredentialFromTurnSuccess(modelAccess, record);
      botTurnLog.recordTurnSettled(record);
    },
    onRecoveryFailure: (botId, phase, error) =>
      console.error(`Bot ${botId} turn recovery (${phase}) failed:`, error),
    modelReadiness: (botId) => modelAccess.botModelReadiness(botId),
    prepareModelForTurn: ({ botId, modelSlot }) =>
      prepareCredentialForTurn(modelAccess, botId, modelSlot),
    refreshModelReadiness: async () => {
      await modelAccess.refreshHostRuntimes();
    },
  });
  botsRef = bots;
  try {
    await bots.ready();
  } catch (error) {
    modelAccess.close();
    await botBrainEngine.close();
    botsSqlite.close();
    throw error;
  }
  const botSnapshots = createBotSnapshotPublisher({
    stateDirectory,
    environmentId,
    environmentName: environmentName(),
    bots,
    skills,
    routines,
    connectors,
    serviceOrigin,
    signEnvironmentMessage: (message) => signEnvironmentMessage(identity.signingKey, message),
    ...(options.snapshots?.hotWindowSize !== undefined && {
      hotWindowSize: options.snapshots.hotWindowSize,
    }),
    ...(options.snapshots?.archivePageSize !== undefined && {
      archivePageSize: options.snapshots.archivePageSize,
    }),
    ...(options.snapshots?.debounceMs !== undefined && {
      debounceMs: options.snapshots.debounceMs,
    }),
    ...(options.snapshots?.fetchFn !== undefined && {
      fetchFn: options.snapshots.fetchFn,
    }),
  });
  const stopBotSnapshots = botSnapshots.start();
  const unsubConnectorGuardrails = connectorGuardrailBridge.attachBotEvents(bots, botBrainEngine);
  const botPushSource = createBotPushSource(bots, {
    isBotMuted: (botId) => routines.isBotNotificationsMuted(botId),
    ...(options.routines?.now !== undefined && { now: options.routines.now }),
  });
  botPushSourceRef = botPushSource;
  return {
    bots,
    skills,
    connectors,
    modelAccess,
    routines,
    routinesRuntime,
    botSnapshots,
    botsSqlite,
    botBrainEngine,
    botRunSupervisor,
    codingPlanSignIn,
    botPushSource,
    /** Stop background publishers and close stores (after the loops started by `start` have settled). */
    async close() {
      unsubConnectorGuardrails();
      stopBotSnapshots();
      await botSnapshots.publishAllNow().catch(() => undefined);
      await bots.close();
      modelAccess.close();
      await botBrainEngine.close();
      botsSqlite.close();
    },
  };
}

export interface BotRuntime {
  readonly bots: BotService;
  readonly skills: ReturnType<typeof createSkillService>;
  readonly connectors: ReturnType<typeof createConnectorService>;
  readonly modelAccess: ModelAccessService;
  readonly routines: ReturnType<typeof createRoutinesRuntime>["service"];
  readonly routinesRuntime: ReturnType<typeof createRoutinesRuntime>;
  readonly botSnapshots: ReturnType<typeof createBotSnapshotPublisher>;
  readonly botsSqlite: ReturnType<typeof openNodeSqliteStore>;
  readonly botBrainEngine: Awaited<ReturnType<typeof createBotBrainEngine>>;
  readonly botRunSupervisor: ReturnType<typeof createBotRunSupervisor>;
  readonly codingPlanSignIn: ReturnType<typeof createCodingPlanSignIn>;
  readonly botPushSource: BotPushSourceHandle;
  close(): Promise<void>;
}
