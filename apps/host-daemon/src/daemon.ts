import { createHash, randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";

import { environmentKeyFingerprint, type IssuedTicket } from "@sigo/access/contract";
import { Access, localWorkbenchUrl, LocalOwnerAuth, ServiceDiscovery } from "@sigo/access/server";
import {
  blockTaintedWritesRule,
  type BrainModelRef,
  createBotToolPackRegistry,
  createCapabilityGate,
  requireGuardrailForExternalSendRule,
} from "@sigo/bot-tooling";
import {
  BOT_CORE_TOOL_PACK_NAME,
  BOT_MIGRATIONS,
  createBotCoreToolPack,
  createBotFileStore,
  createBotService,
  createBotStore,
  type BotService,
} from "@sigo/bots/server";
import {
  previewProxyRequestSchema,
  RELAY_PREVIEW_REQUEST,
  RELAY_PREVIEW_RESPONSE,
  RELAY_WEBHOOK_DELIVER,
} from "@sigo/cloud-environments/contract";
import {
  CONNECTOR_MIGRATIONS,
  CONNECTOR_TOOL_PACK_NAME,
  createConnectorCapabilityGateRule,
  createConnectorService,
  createConnectorStore,
  createConnectorToolPack,
  createConnectorVault,
  findFirstPartyConnectorTool,
  loadOrCreateVaultMasterKey,
} from "@sigo/connectors/server";
import {
  ENVIRONMENT_HELLO_PATH,
  environmentHello,
  type HostDaemonDiagnostics,
  type HostDaemonHolder,
  type HostDaemonLauncher,
} from "@sigo/environment/contract";
import {
  checkAccountLink,
  CoreChoice,
  CoreLog,
  coreSocketSource,
  CoreSessions,
  environmentName,
  loadAccountLink,
  loadEnvironmentId,
  loadRelayIdentity,
  readAccountLinkStatus,
  RemoteRepositoryProjector,
  reportCores,
  RepositoryProjector,
  resolveCoreSource,
  runRelayConnector,
  type CoreReport,
  type CoreSource,
} from "@sigo/environment/server";
import { cliKindForBrainAdapter, subscriptionKeyForCli } from "@sigo/model-access/contract";
import {
  MODEL_ACCESS_MIGRATIONS,
  createModelAccessService,
  type LoginShellPort,
  type HostLookupFn,
  type ModelAccessService,
  type QuotaTimerScheduler,
} from "@sigo/model-access/server";
import { InboxMarks, Notifications, PUSH_REGISTRATION_CASCADE } from "@sigo/notifications/server";
import {
  createBrainProviderRegistry,
  createNodeCliSubprocessPort,
  createPiBrainAdapter,
  DEFAULT_CLI_TURN_DEADLINES,
  superviseCliTurns,
  type CliTurnDeadlines,
  type CliSubprocessPort,
  type ModelTurnTimeoutReport,
} from "@sigo/pi-brain-adapter";
import { readRelayOrigin } from "@sigo/relay/contract";
import {
  createRoutinesToolPack,
  ROUTINE_MIGRATIONS,
  ROUTINES_TOOL_PACK_NAME,
} from "@sigo/routines/server";
import {
  createSkillFileStore,
  createSkillService,
  createSkillsToolPack,
  createSkillStore,
  SKILL_MIGRATIONS,
  SKILLS_TOOL_PACK_NAME,
} from "@sigo/skills/server";
import {
  assertPrivateStateDirectory,
  openNodeSqliteStore,
  runNamespaceMigrations,
} from "@sigo/sqlite-store";
import {
  AgentProjection,
  HandoffTracker,
  ScratchTerminals,
  listTerminals,
  loadProgramResolver,
  readTerminalTail,
  TerminalControl,
  type TerminalTarget,
} from "@sigo/terminals/server";

import { AccountLinker } from "./account-link.ts";
import { createAgentLimitsReader } from "./agent-limits.ts";
import { ownerAccess } from "./api-context.ts";
import {
  createBotPushSource,
  deferredBotPushSource,
  type BotPushSourceHandle,
} from "./bot-push-alerts.ts";
import { createBotRunSupervisor } from "./bot-run-supervisor.ts";
import { createBotSnapshotPublisher } from "./bot-snapshots.ts";
import { botRuntimeNeededAtBoot, botsSqlitePath } from "./bot-state.ts";
import { createBotTurnLog } from "./bot-turn-log.ts";
import {
  createCloudReporter,
  type CloudHeartbeatReportResult,
  type CloudReporter,
} from "./cloud-reporter.ts";
import { createCodingPlanSignIn } from "./coding-plan-sign-in.ts";
import { createConnectorGuardrailBridge } from "./connectors-api.ts";
import {
  conversationsChannelRegistration,
  ConversationsChannels,
  conversationsRecordTransport,
} from "./conversations-channel.ts";
import { adoptDesktopState } from "./desktop-adoption.ts";
import {
  filesChannelRegistration,
  FilesChannels,
  type FilesChannelsTestOverrides,
} from "./files-channel.ts";
import {
  createLocalLoginShell,
  localHostRuntimes,
  loginShellCodingPlanLaunch,
} from "./host-login-shell.ts";
import {
  handleApi,
  handleLocalSession,
  lazySubsystemsFor,
  type ApiCaller,
  type LazySubsystem,
  type LocalRuntime,
} from "./http.ts";
import { acquireInstanceLock, type InstanceLock } from "./instance-lock.ts";
import { LayoutWatchHub } from "./layout-watch.ts";
import { createLivePreviewBroker, type LivePreviewBroker } from "./live-preview.ts";
import {
  API_HEADERS,
  isTunnelRequest,
  loopbackRefusal,
  pageHeaders,
  readPageOrigins,
  TUNNEL_HEADER,
} from "./loopback.ts";
import {
  findBotsUsingSubscription,
  markRejectedCredential,
  resolveBotBrainModelRef,
  resumeCoalescedQuotaBatches,
  suspendTasksForQuotaWindow,
  syncCredentialsIntoBrainRegistry,
} from "./model-access-runtime.ts";
import { approvalRequestNotice, newDeviceNotice, unlinkedNotice } from "./notices.ts";
import { serveProtocolHello } from "./protocol-http.ts";
import { startProtocolSocket } from "./protocol-socket.ts";
import { createRoutinesRuntime, type HostDaemonRoutinesTestOptions } from "./routines-runtime.ts";
import { createSkillsBotBridge } from "./skills-api.ts";
import { handleStreamUpgrade, type StreamChannelRegistration } from "./stream-socket.ts";
import {
  TerminalDataChannels,
  type OpenChannel,
  type RecordTransport,
} from "./terminal-data-channel.ts";
import { terminalRecordsChannel } from "./terminal-records-socket.ts";
import { TerminalReruns } from "./terminal-rerun.ts";
import { markLocalEnvironment, WebAssets } from "./web-assets.ts";
import type { WorkbenchTarget } from "./workbench.ts";

export interface HostDaemonOptions {
  /** Host kind, recorded in the single-instance lock for `sigo status` and later callers to display; Host daemon does not alter behavior based on it. */
  host: HostDaemonLauncher;
  appVersion?: string;
  /**
   * Build the Bot runtime (Bots, Pi engine, Skills sync, CLI agent detection, Live Preview listener) on first use instead of
   * during startup (ADR-0049 decision 8). Defaults to on for a Desktop-hosted Host daemon.
   */
  lazyBotRuntime?: boolean;
  stateDirectory: string;
  /** Validate and adopt existing Desktop stores before an OS-managed daemon begins serving. */
  adoptDesktopState?: boolean;
  /**
   * Runs the Chat bridge entry (`sigo chat`, ADR-0012); Host daemon appends the agent and the folder bridges listen in.
   * Omitted, the create menu launches Antigravity plain, without Chat.
   */
  chatBridgeCommand?: readonly string[];
  /**
   * Fixed core socket list (for CLI `SIGO_CORE_SOCKETS` multi-core mode). When unset, resolves before each
   * connection in order: HC_SOCKET -> saved selection in state directory -> local scan, matching the desktop workbench.
   */
  coreSockets?: readonly string[];
  /** Local loopback listening port (Local workbench page, APIs, and Relay tunnel); 0 lets the OS assign one. Binds to 127.0.0.1 only. */
  port: number;
  /** Foreground diagnostics, including listener readiness and local device notices. */
  log?: (message: string) => void;
  /** Open the shared Bot store with the SQLite driver selected by the host runtime. */
  openBotStore?: typeof openNodeSqliteStore;
  /** Web build assets directory; defaults to the `@sigo/web/assets` package directory. */
  webAssets?: string;
  /**
   * Extra allowed local page origins (must be `http://127.0.0.1:<port>` or `http://localhost:<port>`):
   * when the dev server proxies `/api`, the request Origin is the dev server address (SIGO-161).
   */
  pageOrigins?: readonly string[];
  /**
   * Reused local credential secret (43 base64url chars). When unset, generated fresh on each start; the dev entrypoint
   * (SIGO-161) passes the same secret across Host daemon restarts so Local owner cookies in open pages remain valid.
   */
  localSecret?: string;
  /**
   * Explicit Service (API) origin for HTTP calls and discovery; when unset, uses the Service linked via `sigo login` or
   * desktop sign-in. The Relay origin is always read from that Service's discovery document (ADR-0040).
   */
  serviceOrigin?: URL;
  /**
   * Direct Expo Push configuration (local fixture or custom Expo access token). Setting either sends directly to Expo;
   * otherwise uses the Service's push gateway when linked, or falls back directly to https://exp.host when no gateway or no account link exists.
   */
  pushOrigin?: string;
  pushAccessToken?: string;
  /** Snooze duration (default 1 hour); shortened during acceptance to observe scheduled re-pushes. */
  inboxSnoozeMs?: number;
  /** Bot turn deadlines for coding plan subprocesses (defaults cover cold start and long tool calls); tests shorten them. */
  botTurnDeadlines?: Partial<CliTurnDeadlines>;
  /** Optional `@sigo/model-access` & CLI brain provider overrides for integration tests. */
  modelAccess?: {
    /** Login shell host runtime discovery runs in; production uses this computer's, tests inject a fake. */
    readonly loginShell?: LoginShellPort | undefined;
    /** Coding plan subprocess port; production uses the Node implementation, tests inject a fake here. */
    readonly cliSubprocess?: CliSubprocessPort | undefined;
    readonly fetchFn?: typeof globalThis.fetch | undefined;
    readonly lookupHost?: HostLookupFn | undefined;
    readonly allowLoopbackForTests?: boolean | undefined;
    readonly masterKey?: Uint8Array | undefined;
    readonly timerScheduler?: QuotaTimerScheduler | undefined;
    readonly now?: (() => number) | undefined;
  };
  /** Optional `@sigo/routines` overrides for integration tests (clock, repo probes, push spy). */
  routines?: HostDaemonRoutinesTestOptions | undefined;
  /** Optional zero-wake encrypted snapshot publisher overrides (pagination window sizes for tests). */
  snapshots?: {
    readonly hotWindowSize?: number | undefined;
    readonly archivePageSize?: number | undefined;
    readonly debounceMs?: number | undefined;
    readonly fetchFn?: typeof globalThis.fetch | undefined;
  };
  /** Optional additional streaming channels registered alongside the terminal data channel (e.g. Files channel or test channels). */
  extraStreamChannels?: readonly StreamChannelRegistration[] | undefined;
  /** Optional Files channel overrides for integration/protocol tests (git runner, debounce/rate limits). */
  files?: FilesChannelsTestOverrides | undefined;
  /** Optional CloudEnvironmentDO lifecycle reporter config (auto-enabled when `SIGO_CLOUD_ENVIRONMENT=1`). */
  cloudReporter?: {
    readonly enabled?: boolean | undefined;
    readonly intervalMs?: number | undefined;
    readonly fetchFn?: typeof globalThis.fetch | undefined;
    readonly now?: (() => number) | undefined;
    readonly onQuotaExhausted?: (() => Promise<void> | void) | undefined;
  };
}

export interface HostDaemon {
  /** Actual listening port. */
  port: number;
  /** Isolated loopback origin serving authenticated Live Previews (`http://127.0.0.1:<ephemeralPort>`); unset until first use. */
  livePreviewOrigin(): string | undefined;
  /** Local workbench URL with a freshly signed single-use token (same as printed by `sigo daemon run` and used by `sigo open`). */
  localWorkbenchUrl(): URL;
  /** Which core source is active and whether it is reachable; reports unreachable without falling back to scan if a saved core is missing. */
  core(signal?: AbortSignal): Promise<CoreReport>;
  /** Environment ID of this computer. */
  environmentId: string;
  /** Earliest scheduled wake timestamp across Pi engine, Routines, and quota windows (for `CloudEnvironmentDO` alarms). */
  getNextScheduledWakeAt(): number | null;
  /** Trigger an immediate signed `/heartbeat` report to `CloudEnvironmentDO` when cloud reporting is enabled. */
  reportCloudHeartbeatNow(runtimeSecondsDelta?: number): Promise<CloudHeartbeatReportResult>;
  /** Trigger an immediate signed `/hibernate` report with `nextWakeAt` to `CloudEnvironmentDO` when cloud reporting is enabled. */
  reportCloudHibernateNow(): Promise<boolean>;
  /** Immediately encrypt and publish Bot presence + read snapshots (and R2 archive pages) to Relay. */
  publishBotSnapshotsNow(): Promise<{
    readonly published: boolean;
    readonly presenceSeq: number | null;
    readonly botsPublished: number;
  }>;
  /**
   * Open a Terminal data channel as Local owner over an in-process transport (SIGO-289: MessagePort direct to the client data-channel worker in desktop host).
   * `cookie` is the Local owner session cookie (`name=value`, matching HTTP calls over loopback from this window for consistent control scope);
   * returns undefined if not a valid Local owner session or shutting down, and the caller closes the transport.
   */
  openLocalRecords(cookie: string, transport: RecordTransport): OpenChannel | undefined;
  /**
   * Open a Files channel as Local owner over an in-process transport (ADR-0038, SIGO-420: MessagePort direct to the client in desktop host).
   * Returns undefined if not a valid Local owner session or shutting down.
   */
  openLocalFiles(cookie: string, transport: RecordTransport): OpenChannel | undefined;
  /**
   * Open a Chat channel as Local owner over an in-process transport (ADR-0012, SIGO-490: MessagePort direct to the client in desktop host).
   * Returns undefined if not a valid Local owner session or shutting down.
   */
  openLocalConversations(cookie: string, transport: RecordTransport): OpenChannel | undefined;
  /** Stop listeners and Relay connection, abort in-flight core requests, and close local storage once active API calls finish. */
  stop(): Promise<void>;
}

/**
 * Start result. Only one Host daemon may run per state directory at a time: returns `already_running` with the
 * existing live holder if active, or takes over a stale lock if the previous holder process is gone.
 */
export type HostDaemonStart =
  | { kind: "started"; hostDaemon: HostDaemon }
  | { kind: "already_running"; holder: HostDaemonHolder };

/** Rejection reply (JSON error code) for the local listener entrypoint. */
/**
 * Placeholder Bot service model: every Bot turn resolves the Bot's own model through
 * `resolveBotBrainModelRef` (ADR-0057), which throws for `No model`, so this ref never reaches a
 * provider. Production registers no scripted model.
 */
const BOT_MODEL_RESOLVED_PER_TURN: BrainModelRef = {
  provider: "sigo-bot-model",
  modelId: "resolved-per-turn",
};

function refuse(response: ServerResponse, status: number, error: string) {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify({ error }));
}

/** Sign with the environment private key (ECDSA P-256, SHA-256; WebCrypto outputs P1363), base64url-encoded. */
async function signEnvironmentMessage(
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

/**
 * Start the Host daemon: local HTTP server, push loop, and outbound Relay connection based on account link.
 * Acquires the state directory's single-instance lock first, releasing it in `stop()` after closing local storage or on startup failure.
 */
export async function startHostDaemon(options: HostDaemonOptions): Promise<HostDaemonStart> {
  await mkdir(options.stateDirectory, { recursive: true, mode: 0o700 });
  assertPrivateStateDirectory(options.stateDirectory);
  const lock = await acquireInstanceLock(options.stateDirectory, options.host);
  if (lock.kind === "held") return { kind: "already_running", holder: lock.holder };
  try {
    if (options.adoptDesktopState) await adoptDesktopState(options.stateDirectory);
    const environmentId = loadEnvironmentId(options.stateDirectory);
    return { kind: "started", hostDaemon: await runHostDaemon(options, environmentId, lock.lock) };
  } catch (error: unknown) {
    lock.lock.release();
    throw error;
  }
}

function listenLoopback(listener: Server, requestedPort: number) {
  return new Promise<number>((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(requestedPort, "127.0.0.1", () => {
      listener.off("error", reject);
      const address = listener.address();
      if (!address || typeof address === "string") reject(new Error("Missing TCP listener."));
      else resolve(address.port);
    });
  });
}

// Report background failures while keeping the Host daemon process alive (SIGO-381).
function backgroundFailed(loop: string, error: unknown) {
  console.error(`${loop} failed:`, error);
}

/** Everything `createBotRuntime` needs from the Host daemon composition root. */
interface BotRuntimeDeps {
  readonly options: HostDaemonOptions;
  readonly environmentId: string;
  readonly coreSessions: CoreSessions;
  readonly projection: NonNullable<CoreSessions["projection"]>;
  readonly identity: Awaited<ReturnType<typeof loadRelayIdentity>>;
  readonly serviceOrigin: () => URL | undefined;
}

/**
 * Bot runtime (ADR-0030, ADR-0031): Bots, Skills (with disk sync), Connectors, Model access (with CLI agent detection),
 * Routines, and the Pi engine. A Desktop-hosted Host daemon builds it on first use (ADR-0049 decision 8); the Live Preview
 * listener is a separate lazily built subsystem.
 */
async function createBotRuntime(deps: BotRuntimeDeps) {
  const { options, environmentId, coreSessions, identity, serviceOrigin } = deps;
  const { stateDirectory } = options;
  const sharedProjection = deps.projection;
  // Shared authoritative `bots.sqlite` + disposable `pi-engine.sqlite`.
  const botsSqlite = (options.openBotStore ?? openNodeSqliteStore)(botsSqlitePath(stateDirectory), {
    privateDir: true,
  });
  runNamespaceMigrations(botsSqlite, [
    BOT_MIGRATIONS,
    SKILL_MIGRATIONS,
    CONNECTOR_MIGRATIONS,
    MODEL_ACCESS_MIGRATIONS,
    ROUTINE_MIGRATIONS,
  ]);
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
  let botBrainEngineRef: Awaited<ReturnType<typeof createPiBrainAdapter>> | undefined;
  const skillsBridge = createSkillsBotBridge({
    skills,
    getBots: () => botsRef,
    getEngine: () => botBrainEngineRef,
  });
  let modelAccessRef: ModelAccessService | undefined;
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

  const connectorGuardrailBridge = createConnectorGuardrailBridge({
    getBots: () => botsRef,
  });
  const connectorVault = createConnectorVault(loadOrCreateVaultMasterKey(stateDirectory));
  const connectorStore = createConnectorStore({
    sqlite: botsSqlite,
    vault: connectorVault,
    environmentId,
  });
  const connectors = createConnectorService({
    store: connectorStore,
    defaultRelayOrigin: () => serviceOrigin()?.origin,
    onOpenGuardrailDecision: connectorGuardrailBridge.openGuardrailDecision,
  });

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
      syncCredentialsIntoBrainRegistry(modelAccess, providerRegistry, options.modelAccess?.fetchFn);
    },
    onReadinessInputsChanged: () => botsRef?.publishModelReadiness(),
    onQuotaExhausted: async (window) => {
      if (!botsRef) return;
      await suspendTasksForQuotaWindow(
        window,
        botsRef,
        modelAccess,
        options.modelAccess?.now?.() ?? Date.now(),
      );
    },
    onQuotaResume: async (batches) => {
      if (!botsRef) return;
      botsRef.publishModelReadiness();
      await resumeCoalescedQuotaBatches(
        batches,
        botsRef,
        options.modelAccess?.now?.() ?? Date.now(),
      );
    },
  });
  const botTurnLog = createBotTurnLog({ stateDirectory, modelAccess });
  recordModelTimeout = (report) => botTurnLog.recordModelTimeout(report);
  modelAccessRef = modelAccess;
  await modelAccess.detectCliAgents();
  syncCredentialsIntoBrainRegistry(modelAccess, providerRegistry, options.modelAccess?.fetchFn);
  const botRunSupervisor = createBotRunSupervisor({
    environmentId,
    stateDirectory,
    coreSessions,
    projection: sharedProjection,
    getBots: () => botsRef,
    mountSkillsForRun: (mountInput) => skills.mountSkillsForRun(mountInput),
    onRunQuotaExhausted: async (event) => {
      const botsService = botsRef;
      const ma = modelAccessRef;
      if (!botsService || !ma) return;
      const affectedBotIds = findBotsUsingSubscription(botsService, ma, event.subscriptionKey, [
        event.botId,
      ]);
      ma.reportQuotaExhausted({
        subscriptionKey: event.subscriptionKey,
        ...(event.resetsAt !== undefined && { resetsAt: event.resetsAt }),
        reason: event.reason,
        affectedBotIds,
      });
      ma.enqueueQuotaEvent({
        subscriptionKey: event.subscriptionKey,
        botId: event.botId,
        taskId: event.taskId,
        source: "run_quota_exhausted",
        entityKey: `task:${event.taskId}`,
        payload: { runId: event.runId, reason: event.reason },
      });
    },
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
    testOptions: options.routines,
  });
  const routines = routinesRuntime.service;
  const botToolPacks = createBotToolPackRegistry();
  botToolPacks.register(
    createBotCoreToolPack({
      store: botStore,
      files: botFiles,
      onMemoryUpdated: (botId, receipt) => botsRef?.handleMemoryUpdated(botId, receipt),
      onCreateTask: async (input) => {
        const created = await botsRef?.createTask({
          botId: input.botId,
          title: input.title,
          ...(input.acceptanceCriteria && { acceptanceCriteria: input.acceptanceCriteria }),
          ...(input.command && { command: input.command }),
        });
        return created?.task;
      },
    }),
  );
  botToolPacks.register(
    createSkillsToolPack({
      skills,
      getActiveTurnId: (botId) => botsRef?.getActiveTurnId(botId),
      onSkillSaved: (receipt) => skillsBridge.onSkillSaved(receipt),
      onUntrustedSkillRead: (info) => skillsBridge.onUntrustedSkillRead(info),
      getTurnTaintLineage: (botId) => skillsBridge.getTurnTaintLineage(botId),
    }),
  );
  botToolPacks.register(
    createConnectorToolPack({
      service: connectors,
      onOpenConnectServicesCard: ({ botId, payload }) => {
        const opened = botsRef?.openDecisionCard({
          botId,
          kind: "setting",
          payload,
        });
        return opened ? { cardId: opened.card.id } : undefined;
      },
    }),
  );
  botToolPacks.register(createRoutinesToolPack(routines));
  // CapabilityGate parks are routed once through `onGateDecisionParked` so connector and skill guardrails never open duplicate DecisionCards.
  const botCapabilityGate = createCapabilityGate([
    createConnectorCapabilityGateRule({
      resolveConnection(botId, toolName, args) {
        const explicitConnId =
          args !== null &&
          typeof args === "object" &&
          "connectionId" in args &&
          typeof args.connectionId === "string"
            ? args.connectionId
            : undefined;
        if (toolName === "mcp_call_tool") {
          if (!explicitConnId) return undefined;
          const connection = connectors.getConnection(explicitConnId);
          if (!connection) return undefined;
          return { connection, grant: connectorStore.getGrant(botId, connection.id) };
        }
        const found = findFirstPartyConnectorTool(toolName);
        if (!found) return undefined;
        if (explicitConnId) {
          const connection = connectors.getConnection(explicitConnId);
          if (!connection) return undefined;
          return { connection, grant: connectorStore.getGrant(botId, connection.id) };
        }
        return connectors.findBotConnectionForConnector(botId, found.manifest.id);
      },
    }),
    blockTaintedWritesRule(),
    requireGuardrailForExternalSendRule(),
  ]);
  providerRegistry.registerCliSubscriptionProviders({
    // Every coding plan turn ends: deadlines stop a silent agent, and each turn reports for the turn log.
    subprocess: superviseCliTurns(
      options.modelAccess?.cliSubprocess ??
        createNodeCliSubprocessPort({
          launch: loginShellCodingPlanLaunch(() => modelAccess.listCliDetections()),
        }),
      {
        ...(botTurnDeadlines !== undefined && { deadlines: botTurnDeadlines }),
        onTurnReport: (report) => botTurnLog.recordCliReport(report),
      },
    ),
    onQuotaExhausted: (evt) => {
      const botsService = botsRef;
      if (
        evt.provider === "claude-agent-sdk" ||
        evt.provider === "codex-app-server" ||
        evt.provider === "antigravity-acp"
      ) {
        const cliKind = cliKindForBrainAdapter(evt.provider);
        const subscriptionKey = subscriptionKeyForCli(cliKind);
        const affectedBotIds = botsService
          ? findBotsUsingSubscription(
              botsService,
              modelAccess,
              subscriptionKey,
              evt.botId ? [evt.botId] : [],
            )
          : evt.botId
            ? [evt.botId]
            : [];
        modelAccess.reportQuotaExhausted({
          subscriptionKey,
          ...(evt.resetsAt !== undefined && { resetsAt: evt.resetsAt }),
          reason: evt.message,
          affectedBotIds,
        });
      }
    },
  });
  const botBrainEngine = await createPiBrainAdapter({
    engineDbPath: join(stateDirectory, "pi-engine.sqlite"),
    providerRegistry,
    resolveBotModel: (botId, _configuredModel, slot) =>
      resolveBotBrainModelRef({
        botId,
        ...(slot !== undefined && { slot }),
        modelAccess,
        registry: providerRegistry,
      }),
    toolPacks: botToolPacks,
    capabilityGate: botCapabilityGate,
    toolIdempotency: botStore.toolIdempotency,
    compactionMirror: botStore.compactionMirror,
    recoverySeed: botStore.recoverySeed,
    onGateDecisionParked: async (info) => {
      if (
        info.kind === "guardrail" &&
        typeof info.payload["ruleId"] === "string" &&
        typeof info.payload["ruleLabel"] === "string" &&
        typeof info.payload["actionCommand"] === "string" &&
        typeof info.payload["detail"] === "string"
      ) {
        botsRef?.openDecisionCard({
          botId: info.botId,
          kind: "guardrail",
          intentKey: info.signalKey,
          payload: {
            title: `Approve ${info.toolName}`,
            ruleId: info.payload["ruleId"],
            ruleLabel: info.payload["ruleLabel"],
            actionCommand: info.payload["actionCommand"],
            detail: info.payload["detail"],
            signalKey: info.signalKey,
            toolName: info.toolName,
          },
          ...(info.expiresAt !== undefined && { expiresAt: info.expiresAt }),
        });
        return;
      }
      if (info.kind === "guardrail" && info.payload["effect"] === "external_send") {
        botsRef?.openDecisionCard({
          botId: info.botId,
          kind: "guardrail",
          intentKey: info.signalKey,
          payload: {
            title: `Approve ${info.toolName}`,
            ruleId: "external_send",
            ruleLabel: "External send requires human approval",
            actionCommand: `${info.toolName} ${JSON.stringify(info.payload["args"] ?? {})}`.slice(
              0,
              400,
            ),
            detail: "External actions always require explicit human approval.",
            signalKey: info.signalKey,
            toolName: info.toolName,
          },
          ...(info.expiresAt !== undefined && { expiresAt: info.expiresAt }),
        });
        return;
      }
      await skillsBridge.onGateDecisionParked(info);
    },
    onTurnTainted: (botId) => botsRef?.markTurnTainted(botId),
  });
  botBrainEngineRef = botBrainEngine;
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
      markRejectedCredential(modelAccess, input);
      return botTurnLog.describeTurnFailure(input);
    },
    onTurnStarted: (record) => botTurnLog.recordTurnStarted(record),
    onTurnSettled: (record) => botTurnLog.recordTurnSettled(record),
    modelReadiness: (botId) => modelAccess.botModelReadiness(botId),
    refreshModelReadiness: async () => {
      await modelAccess.refreshHostRuntimes();
    },
  });
  botsRef = bots;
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

type BotRuntime = Awaited<ReturnType<typeof createBotRuntime>>;

async function runHostDaemon(
  options: HostDaemonOptions,
  environmentId: string,
  lock: InstanceLock,
): Promise<HostDaemon> {
  const log = options.log ?? console.log;
  const { stateDirectory } = options;
  // Where the hook Sigo adds to Codex says which conversation it is in (ADR-0012); private to this user.
  const codexReports = join(stateDirectory, "codex-chat");
  // Where Chat bridges listen, one socket per bridge process (ADR-0012); private to this user.
  const chatBridges = join(stateDirectory, "chat-bridges");
  const fixedSockets = options.coreSockets && [...options.coreSockets];
  const coreSource = (readOnly?: boolean): Promise<CoreSource> =>
    fixedSockets
      ? Promise.resolve({ kind: "explicit", sockets: fixedSockets })
      : resolveCoreSource(stateDirectory, { readOnly: readOnly === true });
  // Local environment runtime state and structured diagnostic log (SIGO-165 / SIGO-257): receives phase diagnostic events directly from the local core session state machine.
  const coreLog = new CoreLog();
  const resolveProgram = await loadProgramResolver();
  const coreSessions = new CoreSessions(fixedSockets ?? coreSocketSource(stateDirectory), {
    persistent: true,
    environmentId,
    projection: { resolveProgram },
    onDiagnostic: (event) => coreLog.record(event),
    onIdentityChanged: () => abortCoreStreams(),
  });
  const identity = await loadRelayIdentity(stateDirectory);
  // BootstrapGrant accepts only the Service and Account currently linked to this environment; once unlinked, no grants are accepted (signing out on desktop clears only the login session, not the link).
  // One discovery cache for the linked Service: BootstrapGrant verification reads its JWKS, the Relay connector its Relay origin.
  const serviceDiscovery = new ServiceDiscovery();
  const access = new Access(
    stateDirectory,
    {
      environmentId,
      serviceDiscovery,
      environmentKey: identity.publicKey,
      linkedAccount() {
        const link = loadAccountLink(stateDirectory);
        return link && !link.unlinkedAt
          ? { service: link.service, accountId: link.accountId }
          : undefined;
      },
      readLinkStatus: (link, signal) => readAccountLinkStatus(link, environmentId, signal),
      onNewDevice(device) {
        log(newDeviceNotice(device));
      },
      onApprovalRequest(request) {
        log(approvalRequestNotice(request));
      },
      // Push registrations are deleted upon revocation; trigger the push loop to remove the device token from the gateway immediately.
      onDeviceRevoked: () => notifications.sync(),
    },
    [PUSH_REGISTRATION_CASCADE],
  );
  const directExpo = options.pushOrigin !== undefined || options.pushAccessToken !== undefined;
  const notifications = new Notifications(stateDirectory, {
    expoOrigin: options.pushOrigin,
    expoAccessToken: options.pushAccessToken,
    gateway: directExpo
      ? undefined
      : {
          environmentId,
          service() {
            const link = loadAccountLink(stateDirectory);
            return link && !link.unlinkedAt ? new URL(link.service) : undefined;
          },
          sign: (message) => signEnvironmentMessage(identity.signingKey, message),
        },
  });
  const projection = coreSessions.projection;
  if (!projection) throw new Error("Host daemon requires shared EnvironmentProjection.");
  const sharedProjection: NonNullable<CoreSessions["projection"]> = projection;
  const layoutWatches = new LayoutWatchHub(sharedProjection, coreSessions);
  const agents = new AgentProjection(coreSessions, environmentId, (core, signal) =>
    layoutWatches.placements(core, signal),
  );
  // Repository projection (ADR-0009): shared component with desktop main process; runs read-only git per Terminal cwd
  // to compute branch, Worktree, and behind count for each Space, sent to Trusted devices on layout reads (which require device proof). Cwd comes from the same Agent projection.
  const repositoryProjector = new RepositoryProjector();
  /** Keep one projector per machine under its current identity: replace in place when the key changes so stale caches are discarded (review M5). */
  const remoteProjectors = new Map<string, { key: string; projector: RemoteRepositoryProjector }>();
  const repositories = {
    cwds: (coreId: string) => agents.cwds(coreId),
    // Local core uses local git; `hc machine` targets run read-only git on the target machine via core (SIGO-200).
    projectorFor: (target: WorkbenchTarget) => {
      if (!target.machine) return repositoryProjector;
      // Key includes local core, remote ID, and local alias: after a core restart changes ID or `hc machine rename`,
      // the old projector's exec closure would keep targeting the old name/core and must be replaced (SIGO-200 review L2).
      const key = `${target.machine.sourceCoreId}:${target.machine.id}:${target.machine.name}`;
      const existing = remoteProjectors.get(target.machine.id);
      if (existing?.key === key) return existing.projector;
      const projector = new RemoteRepositoryProjector(target.machine);
      remoteProjectors.set(target.machine.id, { key, projector });
      return projector;
    },
  };
  // Handoff: look up Terminal name on departure (Agents use their Inbox title to match mobile Inbox rows); skip if the Terminal is already gone.
  const handoff = new HandoffTracker(environmentId, async (target, signal) => {
    const entry = agents
      .current()
      ?.inbox.entries.find(
        ({ reference }) =>
          reference.coreId === target.coreId && reference.address === target.address,
      );
    if (entry) return entry.title;
    const directory = await listTerminals(coreSessions, environmentId);
    signal.throwIfAborted();
    const terminal = directory.cores
      .find(({ coreId }) => coreId === target.coreId)
      ?.terminals.find(({ address, state }) => address === target.address && state === "live");
    return terminal && (terminal.name || terminal.title || terminal.address);
  });
  // Single TerminalControl per computer (ADR-0014): arbitrates Take control and Observe across desktop window, local browser, and devices.
  // Clear handoff when a device opens the target Terminal (via handoff card or elsewhere); Local owner opening it does not clear handoff.
  const terminalControl = new TerminalControl(coreSessions, environmentId, {
    onObserve: (target, viewer) => {
      if (viewer.kind === "device") handoff.opened(target);
    },
  });
  const reruns = new TerminalReruns(coreSessions, environmentId);
  const scratches = new ScratchTerminals(coreSessions, environmentId);
  // Terminal data channels (SIGO-284, ADR-0028): binary WebSocket on local listener multiplexing multiple Terminals.
  const dataChannels = new TerminalDataChannels({
    terminalControl,
    shuttingDown: () => shutdown.signal.aborted,
  });
  // Files channels (ADR-0038, SIGO-420): binary channel for read-only Environment file browsing over loopback, MessagePort, and Relay.
  const filesChannels = new FilesChannels({
    coreSessions,
    agents,
    environmentId,
    shuttingDown: () => shutdown.signal.aborted,
    ...(options.files && { overrides: options.files }),
  });
  // Chat channels (ADR-0012, SIGO-490): read-only Conversation stream over loopback and Relay.
  const conversationsChannels = new ConversationsChannels({
    coreSessions,
    environmentId,
    codexReports,
    chatBridges,
    terminalControl,
    shuttingDown: () => shutdown.signal.aborted,
  });
  /** Most recent away state reported by Local owner (desktop); undefined when never reported (CLI host), treated as away. */
  let desktopAway: boolean | undefined;
  /** Handoff reports (from Local owner via API): desktop's last focused Terminal and computer away state. */
  const handoffReports = {
    focus: (target: TerminalTarget | null, since: number) => handoff.focus(target, since),
    presence(away: boolean, at: number) {
      desktopAway = away;
      handoff.presence(away, at);
    },
  };
  const marks = new InboxMarks(stateDirectory, environmentId, {
    ...(options.inboxSnoozeMs !== undefined && { snoozeMs: options.inboxSnoozeMs }),
    onError: (error) => backgroundFailed("Inbox marks", error),
  });
  // Inbox list, Inbox stream, and push notifications all read from the marked projection.
  const inbox = marks.marked(agents);
  // Inbox list and Inbox stream also include handoff entries; push notifications ignore handoff.
  const inboxWithHandoff = handoff.attach(inbox);
  // Drop control records when Terminals exit: keep only Terminals still in Inbox (needed only for Quick reply and stale notices).
  agents.subscribe(() => {
    const projected = agents.current();
    if (projected)
      terminalControl.retainRecords(projected.inbox.entries.map(({ reference }) => reference));
  });
  const pendingApi = new Set<Promise<void>>();
  const shutdown = new AbortController();
  // Bot runtime (ADR-0049 decision 8): a Desktop-hosted Host daemon boots without it and builds it once, on the first
  // Bot/Skills/Connectors/Model access/Routines request or Relay webhook, or right after listening when an earlier run
  // left an enabled Bot or Routine (`botRuntimeNeededAtBoot`). A CLI Host daemon builds it during startup as before.
  const lazyBotRuntime = options.lazyBotRuntime ?? options.host === "desktop";
  const botPush = deferredBotPushSource();
  let botRuntime: BotRuntime | undefined;
  let botRuntimeLoading: Promise<BotRuntime> | undefined;
  let botRuntimeLoops: Promise<unknown>[] = [];
  /** Relay `sendFrame` once Relay is ready, replayed to a Bot runtime built later. */
  let relay: AbortController | undefined;
  let relayConnected: AbortSignal | undefined;
  let relaySend: ((frame: string) => void) | undefined;
  function loadBotRuntime(): Promise<BotRuntime> {
    botRuntimeLoading ??= (async () => {
      const runtime = await createBotRuntime({
        options,
        environmentId,
        coreSessions,
        projection: sharedProjection,
        identity,
        serviceOrigin,
      });
      if (shutdown.signal.aborted) {
        await runtime.close();
        throw new Error("Host daemon is stopping.");
      }
      botRuntimeLoops = [
        runtime.botRunSupervisor.start(shutdown.signal),
        runtime.codingPlanSignIn.start(shutdown.signal),
        runtime.routinesRuntime.startScheduler(shutdown.signal),
      ];
      botRuntime = runtime;
      botPush.attach(runtime.botPushSource);
      if (relaySend) {
        runtime.routinesRuntime.onRelayReady(relaySend);
        runtime.botSnapshots.schedulePublish();
      }
      return runtime;
    })();
    // A failed build is retried on the next use instead of leaving the subsystems unavailable until restart.
    botRuntimeLoading.catch(() => {
      if (!botRuntime) botRuntimeLoading = undefined;
    });
    return botRuntimeLoading;
  }
  /** Bot-runtime fields of the API options; only routes whose `lazySubsystemsFor` lists it read them, after loading. */
  function loadedBotRuntime(): BotRuntime {
    if (!botRuntime) throw new Error("Bot runtime is not loaded.");
    return botRuntime;
  }
  // The Create menu and the Chat bridge read the host runtime discovery Bot settings read (ADR-0057).
  const hostRuntimes = localHostRuntimes({
    loginShell: options.modelAccess?.loginShell ?? createLocalLoginShell(),
    modelAccess: () => botRuntime?.modelAccess,
  });
  // Agent limits share ADR-0032's quota record with Bots (ADR-0053). Reading limits never loads the Bot runtime:
  // without it no Bot is running, so there is nothing to pause.
  const agentLimits = createAgentLimitsReader({
    ...(options.modelAccess?.now !== undefined && { now: options.modelAccess.now }),
    quota: {
      exhaustion(agent) {
        const key = subscriptionKeyForCli(agent);
        const window = botRuntime?.modelAccess
          .getQuotaSnapshot()
          .windows.find((candidate) => candidate.subscriptionKey === key);
        if (window?.status !== "exhausted") return undefined;
        return {
          exhaustedAt: window.exhaustedAt ?? Date.now(),
          // A reset time Model Access estimated by backoff is not the vendor's; show it as unknown.
          resetsAt: window.probeCount === 0 ? window.resetsAt : null,
        };
      },
      report(agent, resetsAt) {
        const runtime = botRuntime;
        if (!runtime) return;
        const key = subscriptionKeyForCli(agent);
        const window = runtime.modelAccess
          .getQuotaSnapshot()
          .windows.find((candidate) => candidate.subscriptionKey === key);
        if (window?.status === "exhausted" && window.resetsAt === resetsAt) return;
        runtime.modelAccess.reportQuotaExhausted({
          subscriptionKey: key,
          resetsAt,
          reason: "Agent limit used up",
          affectedBotIds: findBotsUsingSubscription(runtime.bots, runtime.modelAccess, key, []),
        });
      },
    },
  });
  // Live Preview listener (ADR-0049 decision 8): built on the first Live Preview route, `/preview/` page, or tunneled
  // preview request, independently of the Bot runtime.
  let livePreview: LivePreviewBroker | undefined;
  let livePreviewLoading: Promise<LivePreviewBroker> | undefined;
  function loadLivePreview(): Promise<LivePreviewBroker> {
    livePreviewLoading ??= (async () => {
      const broker = createLivePreviewBroker();
      try {
        await broker.startIsolatedServer();
      } catch (error) {
        broker.close();
        throw error;
      }
      if (shutdown.signal.aborted) {
        broker.close();
        throw new Error("Host daemon is stopping.");
      }
      livePreview = broker;
      return broker;
    })();
    livePreviewLoading.catch(() => {
      if (!livePreview) livePreviewLoading = undefined;
    });
    return livePreviewLoading;
  }
  function loadedLivePreview(): LivePreviewBroker {
    if (!livePreview) throw new Error("Live Preview is not loaded.");
    return livePreview;
  }
  const loadSubsystem: Record<LazySubsystem, () => Promise<unknown>> = {
    botRuntime: loadBotRuntime,
    livePreview: loadLivePreview,
  };
  async function loadSubsystems(needs: readonly LazySubsystem[]): Promise<void> {
    await Promise.all(needs.map((subsystem) => loadSubsystem[subsystem]()));
  }
  // Requests with open core streams; aborted together on core switch or shutdown.
  const coreStreams = new Set<AbortController>();
  function watchCore(controller: AbortController) {
    if (shutdown.signal.aborted) controller.abort();
    else coreStreams.add(controller);
    return () => {
      coreStreams.delete(controller);
    };
  }
  function abortCoreStreams() {
    for (const controller of coreStreams) controller.abort();
    coreStreams.clear();
  }
  /** Core selection changed: abort streams to the old core, reset managed core sessions, and refresh Agent projection from the new source. */
  function switchCore() {
    abortCoreStreams();
    coreSessions.reset();
    agents.refresh();
  }
  // Local environment runtime state (SIGO-165): exposed to desktop window and local browser via Local owner API.
  const localRuntime: LocalRuntime = {
    core: new CoreChoice({
      stateDirectory,
      source: coreSource,
      onSelect(socket) {
        coreLog.selected(socket);
        switchCore();
      },
    }),
    coreLog,
    hostDaemon: lock.holder,
  };
  /** Record directory read outcome in the connection log; logging is best-effort and records "no sockets found" if source lookup fails. */
  function logDirectoryRead(result: { live: number } | { error: unknown }) {
    void coreSessions.sockets().then(
      (sockets) => record(sockets),
      () => record([]),
    );
    function record(sockets: readonly string[]) {
      if ("live" in result) coreLog.connected(sockets, result.live);
      else coreLog.unreachable(sockets, result.error);
    }
  }
  const protocol = environmentHello(options.appVersion ?? "0.0.0");
  let origin = new URL(`http://127.0.0.1:${options.port}`);
  // Local owner (ADR-0014): current round's credential is written to the state directory after listen starts; Relay tunnel requests are identified by the in-memory tunnel key.
  const localOwner = new LocalOwnerAuth(stateDirectory, options.localSecret);
  const tunnelKey = randomBytes(32).toString("base64url");
  const pageOrigins = readPageOrigins(options.pageOrigins);
  const assetsDirectory =
    options.webAssets ?? dirname(fileURLToPath(import.meta.resolve("@sigo/web/assets")));
  const assets = new WebAssets(assetsDirectory, {
    headers: pageHeaders(assetsDirectory),
    // Linked Account's Service changes upon linking, so read it dynamically on each shell serve.
    transformShell: (html) => markLocalEnvironment(html, environmentId, serviceOrigin()),
  });
  let port = options.port;
  // Reconnect Relay with the new link once linked to an account (refreshRelay is defined after listen starts and invoked via function hoisting).
  const accountLink = new AccountLinker({
    stateDirectory,
    name: environmentName(),
    signal: shutdown.signal,
    onLinked: () => refreshRelay(),
  });

  /** Local direct (non-Relay-tunnel) API caller: accepts only this instance's Local owner cookie. */
  function localCaller(request: IncomingMessage): ApiCaller | undefined {
    return localOwnerCaller(request.headers.cookie);
  }

  function localOwnerCaller(cookie: string | undefined) {
    const session = localOwner.session(cookie);
    return session
      ? { kind: "owner" as const, session, active: () => localOwner.has(session) }
      : undefined;
  }

  function track(handled: Promise<void>, response: ServerResponse) {
    const guarded = handled.catch((error: unknown) => {
      console.error(error);
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
    pendingApi.add(guarded);
    void guarded.then(() => pendingApi.delete(guarded));
  }

  function serve(request: IncomingMessage, response: ServerResponse) {
    const refusal = loopbackRefusal(
      { method: request.method, host: request.headers.host, origin: request.headers.origin },
      port,
      pageOrigins,
    );
    const path = request.url ?? "/";
    if (!path.startsWith("/api/")) {
      if (refusal) {
        for (const [name, value] of Object.entries(API_HEADERS)) response.setHeader(name, value);
        return refuse(response, 403, refusal);
      }
      if (request.method !== "GET" && request.method !== "HEAD") {
        for (const [name, value] of Object.entries(API_HEADERS)) response.setHeader(name, value);
        response.setHeader("Allow", "GET, HEAD");
        return refuse(response, 405, "method_not_allowed");
      }
      if (path.startsWith("/preview/")) {
        track(
          loadLivePreview().then((broker) => broker.handleMainOriginHttp(request, response)),
          response,
        );
        return;
      }
      const pathname = new URL(path, origin).pathname;
      track(
        assets.serve(pathname).then(async (reply) => {
          response.writeHead(reply.status, Object.fromEntries(reply.headers));
          if (request.method === "HEAD") response.end();
          else response.end(Buffer.from(await reply.arrayBuffer()));
        }),
        response,
      );
      return;
    }
    for (const [name, value] of Object.entries(API_HEADERS)) response.setHeader(name, value);
    if (refusal) return refuse(response, 403, refusal);
    let caller: ApiCaller | undefined;
    if (isTunnelRequest(request.headers[TUNNEL_HEADER], tunnelKey)) caller = { kind: "device" };
    else if (path === "/api/local/session") {
      track(handleLocalSession(request, response, localOwner), response);
      return;
    } else caller = localCaller(request);
    // Local direct request without a valid Local owner cookie: always 403. Trusted devices arrive via Relay tunnel only.
    if (!caller) {
      request.resume();
      return refuse(response, 403, "local_owner_required");
    }
    if (path === ENVIRONMENT_HELLO_PATH) {
      track(serveProtocolHello(request, response, protocol), response);
      return;
    }
    const apiCaller = caller;
    const handled = () =>
      handleApi(request, response, apiCaller, {
        access,
        notifications,
        inbox: inboxWithHandoff,
        marks,
        coreSessions,
        terminalControl,
        reruns,
        scratches,
        layoutWatches,
        environmentId,
        repositories,
        codexReports,
        ...(options.chatBridgeCommand && {
          chatBridge: { command: options.chatBridgeCommand, folder: chatBridges },
        }),
        hostRuntimes,
        agentLimits,
        origin,
        watchCore,
        handoff: handoffReports,
        accountLink,
        localRuntime,
        onDirectoryRead: logDirectoryRead,
        terminalDataChannels: dataChannels,
        issueTicket,
        get bots() {
          return loadedBotRuntime().bots;
        },
        get livePreview() {
          return loadedLivePreview();
        },
        get skills() {
          return loadedBotRuntime().skills;
        },
        get connectors() {
          return loadedBotRuntime().connectors;
        },
        get modelAccess() {
          return loadedBotRuntime().modelAccess;
        },
        get codingPlanSignIn() {
          return loadedBotRuntime().codingPlanSignIn;
        },
        get routines() {
          return loadedBotRuntime().routines;
        },
        get botSnapshots() {
          return loadedBotRuntime().botSnapshots;
        },
        runBotMigrationTransaction: (fn) => loadedBotRuntime().botsSqlite.transaction(fn),
      });
    const needs = lazySubsystemsFor(path);
    track(needs.length > 0 ? loadSubsystems(needs).then(handled) : handled(), response);
  }
  const streamChannels: readonly StreamChannelRegistration[] = [
    terminalRecordsChannel(dataChannels),
    filesChannelRegistration(filesChannels),
    conversationsChannelRegistration(conversationsChannels),
    ...(options.extraStreamChannels ?? []),
  ];
  const streamRoutes = streamChannels.map(({ route }) => route);
  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, serve);
  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) =>
    handleStreamUpgrade(request, socket, head, streamChannels, {
      api: { access, watchCore, origin },
      refusal: (upgrade) =>
        loopbackRefusal(
          // Validate Upgrade Origin as non-GET so cross-site pages cannot open a stream channel using local cookies.
          { method: "UPGRADE", host: upgrade.headers.host, origin: upgrade.headers.origin },
          port,
          pageOrigins,
        ),
      caller: (upgrade) =>
        isTunnelRequest(upgrade.headers[TUNNEL_HEADER], tunnelKey)
          ? { kind: "device" }
          : localCaller(upgrade),
    }),
  );
  function computeNextScheduledWakeAt(): number | null {
    if (!botRuntime) return null;
    const candidates = [
      botRuntime.botBrainEngine.getWakeState().nextWakeAt,
      botRuntime.routines.getNextScheduledWakeAt(),
      botRuntime.modelAccess.getNextWakeAt(),
    ].filter((value): value is number => typeof value === "number" && Number.isFinite(value));
    return candidates.length > 0 ? Math.min(...candidates) : null;
  }

  const cloudReporterEnabled =
    options.cloudReporter?.enabled ?? process.env["SIGO_CLOUD_ENVIRONMENT"] === "1";
  const cloudReporter: CloudReporter | undefined = cloudReporterEnabled
    ? createCloudReporter({
        environmentId,
        serviceOrigin,
        signEnvironmentMessage: (message) => signEnvironmentMessage(identity.signingKey, message),
        getNextScheduledWakeAt: computeNextScheduledWakeAt,
        onQuotaExhausted: async () => {
          await botRuntime?.botSnapshots.publishAllNow().catch(() => undefined);
          await options.cloudReporter?.onQuotaExhausted?.();
        },
        ...(options.cloudReporter?.intervalMs !== undefined && {
          intervalMs: options.cloudReporter.intervalMs,
        }),
        ...(options.cloudReporter?.fetchFn !== undefined && {
          fetchFn: options.cloudReporter.fetchFn,
        }),
        ...(options.cloudReporter?.now !== undefined && {
          now: options.cloudReporter.now,
        }),
      })
    : undefined;

  const projecting = agents
    .run(shutdown.signal)
    .catch((error: unknown) => backgroundFailed("Agent projection", error));
  const reportingCloud = cloudReporter?.start(shutdown.signal) ?? Promise.resolve();
  const marking = marks
    .run(agents, shutdown.signal)
    .catch((error: unknown) => backgroundFailed("Inbox marks loop", error));
  const notifying = notifications
    .run(
      inbox,
      () => access.trustedDeviceIds(),
      {
        viewing: (reference) => terminalControl.isObservedByDevice(reference),
        away: () => desktopAway !== false,
        tail: (reference, lines, signal) =>
          readTerminalTail(coreSessions, environmentId, reference, lines, signal),
        bots: botPush.source,
      },
      shutdown.signal,
    )
    .catch((error: unknown) => backgroundFailed("Push notifications", error));
  let stopProtocolSocket: (() => Promise<void>) | undefined;
  const closed = new Promise<void>((resolve) => server.once("close", resolve)).then(async () => {
    await stopProtocolSocket?.();
    // In-flight API calls may still inspect Access sessions after the socket closes.
    await Promise.allSettled([
      ...pendingApi,
      notifying,
      marking,
      projecting,
      reportingCloud,
      botRuntimeLoading,
      livePreviewLoading,
    ]);
    await Promise.allSettled(botRuntimeLoops);
    await botRuntime?.close();
    livePreview?.close();
    await cloudReporter?.reportHibernateNow().catch(() => false);
    notifications.close();
    marks.close();
    handoff.close();
    repositoryProjector.close();
    access.close();
    localOwner.close();
    lock.release();
  });

  function stop() {
    if (!shutdown.signal.aborted) {
      shutdown.abort();
      // Do not wait for core replies: immediately abort active Observe, document I/O, and managed core sessions so storage and lock release on time.
      abortCoreStreams();
      // Upgraded connections are outside the HTTP server's closeAllConnections; close them explicitly.
      dataChannels.closeAll("shutdown");
      filesChannels.closeAll("shutdown");
      conversationsChannels.closeAll("shutdown");
      coreSessions.close();
      server.close();
      server.closeAllConnections();
    }
    return closed;
  }

  try {
    port = await listenLoopback(server, options.port);
    if (!lazyBotRuntime) await loadBotRuntime();
    stopProtocolSocket = await startProtocolSocket(
      stateDirectory,
      protocol,
      lock.holder,
      readDiagnostics,
    );
  } catch (error) {
    await stop().catch(() => undefined);
    throw error;
  }
  origin = new URL(`http://127.0.0.1:${port}`);
  const credential = localOwner.publish(origin);
  log(`Listening at ${origin.origin}`);
  if (lazyBotRuntime && botRuntimeNeededAtBoot(stateDirectory)) {
    // An earlier run left an enabled Bot or Routine that must run: build it now, after the first screen is served.
    void loadBotRuntime().catch((error: unknown) => backgroundFailed("Bot runtime", error));
  }

  async function readDiagnostics(): Promise<HostDaemonDiagnostics> {
    const core = await readCoreDiagnostics();
    return {
      core,
      relay:
        relayConnected && !relayConnected.aborted
          ? "connected"
          : relay
            ? "disconnected"
            : "unconfigured",
    };
  }

  async function readCoreDiagnostics(): Promise<HostDaemonDiagnostics["core"]> {
    const signal = AbortSignal.timeout(900);
    try {
      const source = await coreSource(true);
      if (source.sockets.length === 0) return { state: "not_found", source: source.kind };
      try {
        const core = await reportCores(source, signal);
        return { state: core.state, source: source.kind };
      } catch (error) {
        if (!signal.aborted) throw error;
        return { state: "unreachable", source: source.kind };
      }
    } catch {
      return { state: "unknown", source: null };
    }
  }

  /** Service (API) origin: explicit configuration takes precedence, otherwise the linked Account's Service. */
  function serviceOrigin() {
    if (options.serviceOrigin) return options.serviceOrigin;
    const link = loadAccountLink(stateDirectory);
    return link && readRelayOrigin(link.service);
  }
  /** (Re)connect Relay based on the current account link: once at startup and once after linking; stays local-only if no Service is linked. */
  function refreshRelay() {
    relay?.abort();
    relay = undefined;
    if (shutdown.signal.aborted) return;
    const service = serviceOrigin();
    if (!service) return;
    const current = new AbortController();
    relay = current;
    const signal = AbortSignal.any([shutdown.signal, current.signal]);
    void runRelayConnector(
      {
        relay: (relaySignal) => serviceDiscovery.relay(service.origin, relaySignal),
        environmentId,
        identity,
        local: { port, origin, tunnelKey },
        streamRoutes,
        onReady: (sendFrame, connected) => {
          relayConnected = connected;
          relaySend = sendFrame;
          botRuntime?.routinesRuntime.onRelayReady(sendFrame);
          botRuntime?.botSnapshots.schedulePublish();
        },
        onControlFrame: (frame, sendFrame) => {
          if (frame.startsWith(RELAY_PREVIEW_REQUEST)) {
            const rawJson = frame.slice(RELAY_PREVIEW_REQUEST.length);
            let parsedJson: unknown;
            try {
              parsedJson = JSON.parse(rawJson);
            } catch {
              return true;
            }
            const parsed = previewProxyRequestSchema.safeParse(parsedJson);
            if (!parsed.success) return true;
            void loadLivePreview()
              .then((broker) => broker.handleTunneledRequest(parsed.data))
              .then((res) => {
                sendFrame(`${RELAY_PREVIEW_RESPONSE}${JSON.stringify(res)}`);
              })
              .catch(() => {
                sendFrame(
                  `${RELAY_PREVIEW_RESPONSE}${JSON.stringify({
                    requestId: parsed.data.requestId,
                    status: 502,
                    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
                    bodyBase64: Buffer.from(
                      JSON.stringify({ error: "preview_proxy_failed" }),
                    ).toString("base64"),
                  })}`,
                );
              });
            return true;
          }
          if (botRuntime) return botRuntime.routinesRuntime.onRelayControlFrame(frame, sendFrame);
          if (!frame.startsWith(RELAY_WEBHOOK_DELIVER)) return false;
          void loadBotRuntime()
            .then((runtime) => runtime.routinesRuntime.onRelayControlFrame(frame, sendFrame))
            .catch((error: unknown) => backgroundFailed("Bot runtime", error));
          return true;
        },
      },
      signal,
    ).catch((error: unknown) => {
      if (!signal.aborted) console.error(error);
    });
  }

  /** Verify account link on startup; print a local notice once if unlinked. */
  void checkAccountLink(stateDirectory, { signal: shutdown.signal })
    .then((state) => {
      if (state.kind === "unlinked")
        log(unlinkedNotice(state.link.service, access.trustedDeviceIds().length));
    })
    .catch((error: unknown) => {
      if (!shutdown.signal.aborted) console.error(error);
    });
  refreshRelay();

  /** "Add phone": issues an AddDeviceTicket locally with the environment identity and computer name needed for the QR code (called by Local owner via API). */
  async function issueTicket(): Promise<IssuedTicket> {
    const fingerprint = await environmentKeyFingerprint(identity.publicKey, (bytes) =>
      createHash("sha256").update(bytes).digest(),
    );
    return {
      ...access.issueTicket(),
      environmentId,
      fingerprint,
      computer: environmentName().slice(0, 256),
    };
  }

  return {
    port,
    livePreviewOrigin: () => livePreview?.isolatedOrigin(),
    localWorkbenchUrl: () => localWorkbenchUrl(credential, localOwner.issueToken()),
    core: async (signal) => reportCores(await coreSource(), signal),
    environmentId,
    getNextScheduledWakeAt: computeNextScheduledWakeAt,
    reportCloudHeartbeatNow: (delta) =>
      cloudReporter
        ? cloudReporter.reportHeartbeatNow(delta)
        : Promise.resolve({ sent: false, quotaExhausted: false, warning80: false }),
    reportCloudHibernateNow: () =>
      cloudReporter ? cloudReporter.reportHibernateNow() : Promise.resolve(false),
    publishBotSnapshotsNow: async () => (await loadBotRuntime()).botSnapshots.publishAllNow(),
    openLocalRecords(cookie, transport) {
      if (shutdown.signal.aborted) return undefined;
      const caller = localOwnerCaller(cookie);
      if (!caller) return undefined;
      const owner = ownerAccess(caller, { watchCore });
      if (dataChannels.authorize(owner, undefined)) return undefined;
      return dataChannels.open(owner, transport);
    },
    openLocalFiles(cookie, transport) {
      if (shutdown.signal.aborted) return undefined;
      const caller = localOwnerCaller(cookie);
      if (!caller) return undefined;
      const owner = ownerAccess(caller, { watchCore });
      if (filesChannels.authorize(owner, undefined)) return undefined;
      return filesChannels.open(owner, transport);
    },
    openLocalConversations(cookie, transport) {
      if (shutdown.signal.aborted) return undefined;
      const caller = localOwnerCaller(cookie);
      if (!caller) return undefined;
      const owner = ownerAccess(caller, { watchCore });
      if (conversationsChannels.authorize(owner, undefined)) return undefined;
      return conversationsChannels.open(owner, conversationsRecordTransport(transport));
    },
    stop,
  };
}

export type { OpenChannel, RecordTransport } from "./terminal-data-channel.ts";
