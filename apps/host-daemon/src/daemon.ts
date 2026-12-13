import { createHash, randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";

import {
  environmentKeyFingerprint,
  type IssuedTicket,
  type OwnerDeviceCommand,
  type OwnerDeviceResult,
} from "@sigo/access/contract";
import {
  Access,
  accessSessionCookie,
  localWorkbenchUrl,
  LocalOwnerAuth,
  ServiceDiscovery,
} from "@sigo/access/server";
import {
  previewProxyRequestSchema,
  RELAY_PREVIEW_REQUEST,
  RELAY_PREVIEW_RESPONSE,
  RELAY_WEBHOOK_DELIVER,
} from "@sigo/cloud-environments/contract";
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
  readEnvironmentChannelKeys,
  readAccountLinkStatus,
  RemoteRepositoryProjector,
  reportCores,
  RepositoryProjector,
  resolveCoreSource,
  runRelayConnector,
  type CoreReport,
  type CoreSource,
} from "@sigo/environment/server";
import { subscriptionKeyForCli } from "@sigo/model-access/contract";
import {
  type LoginShellPort,
  type HostLookupFn,
  type QuotaTimerScheduler,
} from "@sigo/model-access/server";
import {
  InboxMarks,
  Notifications,
  PUSH_REGISTRATION_CASCADE,
  writePushRegistration,
} from "@sigo/notifications/server";
import { type CliTurnDeadlines, type CliSubprocessPort } from "@sigo/pi-brain-adapter";
import {
  LOCAL_CHANNEL_FRAME_BYTES,
  LOCAL_CHANNEL_PATH,
  LOCAL_CHANNEL_PROTOCOL,
  readRelayOrigin,
} from "@sigo/relay/contract";
import type { Carrier } from "@sigo/secure-channel";
import { assertPrivateStateDirectory, openNodeSqliteStore } from "@sigo/sqlite-store";
import type { TerminalReference } from "@sigo/terminals/contract";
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

import { AccessUnavailable, type AccessAuthority } from "./access-authority.ts";
import { createAccessSupervisor } from "./access-supervisor.ts";
import { AccountLinker } from "./account-link.ts";
import { classifyNativeCaller } from "./agent-context.ts";
import { createAgentLimitsReader } from "./agent-limits.ts";
import { ownerAccess } from "./api-context.ts";
import { deferredBotPushSource } from "./bot-push-alerts.ts";
import { botRuntimeRoute } from "./bot-runtime-routes.ts";
import { createBotRuntime, signEnvironmentMessage, type BotRuntime } from "./bot-runtime.ts";
import { botRuntimeNeededAtBoot } from "./bot-state.ts";
import { cacheLocalAgents } from "./cli-agent-cache.ts";
import {
  CLI_AGENT_FEATURE,
  CLI_AGENT_READ_PATH,
  CLI_AGENT_WRITE_PATH,
  REMOTE_AGENT_ADMISSION_FEATURE,
} from "./cli-agent-contract.ts";
import { cliAgentProcedure, serveCliAgentTarget } from "./cli-agent-remote.ts";
import { createCliAgent } from "./cli-agent.ts";
import { mutateAccountComputer } from "./cli-computer-mutation.ts";
import {
  CLI_TERMINAL_ATTACH_FEATURE,
  CLI_TERMINAL_ATTACH_WRITE_FEATURE,
} from "./cli-terminal-attach-contract.ts";
import { createCliTerminalAttach } from "./cli-terminal-attach.ts";
import { cliTerminalRelayChannel } from "./cli-terminal-relay.ts";
import {
  CLI_TERMINAL_WRITE_FEATURE,
  CLI_TERMINAL_WRITE_PATH,
} from "./cli-terminal-write-contract.ts";
import {
  createTerminalWriteProcedure,
  serveCliTerminalWriteTarget,
} from "./cli-terminal-write-remote.ts";
import { createCliTerminalWrite } from "./cli-terminal-write.ts";
import { CLI_WORKBENCH_FEATURE, type CliWorkbenchOperation } from "./cli-workbench-contract.ts";
import { readCliWorkbench } from "./cli-workbench.ts";
import {
  createCloudReporter,
  type CloudHeartbeatReportResult,
  type CloudReporter,
} from "./cloud-reporter.ts";
import {
  conversationsChannelRegistration,
  ConversationsChannels,
  conversationsRecordTransport,
} from "./conversations-channel.ts";
import {
  filesChannelRegistration,
  FilesChannels,
  type FilesChannelsTestOverrides,
} from "./files-channel.ts";
import { createLocalLoginShell, localHostRuntimes } from "./host-login-shell.ts";
import { readJson, reject, send, type ApiRequest, type ApiResponse } from "./http-io.ts";
import {
  channelMayDispatch,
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
import { createLocalChannelAcceptor, loopbackCarrier } from "./local-secure-channel.ts";
import {
  API_HEADERS,
  isTunnelRequest,
  loopbackRefusal,
  pageHeaders,
  readPageOrigins,
  TUNNEL_HEADER,
} from "./loopback.ts";
import { findBotsUsingSubscription } from "./model-access-runtime.ts";
import type { NativeCaller } from "./native-caller.ts";
import { approvalRequestNotice, newDeviceNotice, unlinkedNotice } from "./notices.ts";
import { OperationApprovals } from "./operation-approvals.ts";
import { serveProtocolHello } from "./protocol-http.ts";
import { startProtocolSocket } from "./protocol-socket.ts";
import { createRelaySupervisor } from "./relay-supervisor.ts";
import type { RemoteComputerCommand, RemoteComputerResult } from "./remote-computer-contract.ts";
import {
  REMOTE_RUNTIME_UPDATE_FEATURE,
  REMOTE_RUNTIME_UPDATE_PATH,
  remoteRuntimeUpdateRequestSchema,
} from "./remote-computer-contract.ts";
import { createRemoteComputers } from "./remote-computer.ts";
import { type HostDaemonRoutinesTestOptions } from "./routines-runtime.ts";
import { createRuntimeSupervisor, type RuntimeSupervisorOptions } from "./runtime-supervisor.ts";
import { createChannelAcceptor } from "./secure-channel.ts";
import {
  channelUpgradeLimit,
  handleChannelUpgrade,
  handleStreamUpgrade,
  type StreamChannelRegistration,
} from "./stream-socket.ts";
import { createStreamsSupervisor } from "./streams-supervisor.ts";
import {
  TerminalDataChannels,
  type OpenChannel,
  type RecordTransport,
} from "./terminal-data-channel.ts";
import { terminalRecordsChannel } from "./terminal-records-socket.ts";
import { TerminalReruns } from "./terminal-rerun.ts";
import { markLocalEnvironment, WebAssets } from "./web-assets.ts";
import {
  acceptWebSocket,
  offeredProtocols,
  refuseUpgrade,
  upgradeRefusal,
} from "./websocket-server.ts";
import type { WorkbenchTarget } from "./workbench.ts";

export interface HostDaemonOptions {
  /** Use the packaged executable for independently supervised workers. */
  workers?: RuntimeSupervisorOptions;
  /** Host kind, recorded in the single-instance lock for `sigo status` and later callers to display; Host daemon does not alter behavior based on it. */
  host: HostDaemonLauncher;
  appVersion?: string;
  /** Remote writes require an explicit setting in the daemon process. */
  allowRemoteWrites?: boolean;
  /** Host-specific signed updater, available only with packaged release trust. */
  updateRuntime?: () => Promise<unknown>;
  /**
   * Build the Bot runtime (Bots, Pi engine, Skills sync, CLI agent detection, Live Preview listener) on first use instead of
   * during startup (ADR-0049 decision 8). Defaults to on for a Desktop-hosted Host daemon.
   */
  lazyBotRuntime?: boolean;
  stateDirectory: string;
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
  /** Authenticate and serve one Secure channel on a paired carrier. */
  acceptChannel(carrier: Carrier, signal: AbortSignal): Promise<void>;
  openLocalChannel(cookie: string | undefined, carrier: Carrier): Promise<void>;
  /** Stop listeners and Relay connection, abort in-flight core requests, and close local storage once active API calls finish. */
  stop(): Promise<void>;
  upgradeWorkers?(): Promise<void>;
}

/**
 * Start result. Only one Host daemon may run per state directory at a time: returns `already_running` with the
 * existing live holder if active, or takes over a stale lock if the previous holder process is gone.
 */
export type HostDaemonStart =
  | { kind: "started"; hostDaemon: HostDaemon }
  | { kind: "already_running"; holder: HostDaemonHolder };

/** Rejection reply (JSON error code) for the local listener entrypoint. */
function refuse(response: ServerResponse, status: number, error: string) {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify({ error }));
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

async function runHostDaemon(
  options: HostDaemonOptions,
  environmentId: string,
  lock: InstanceLock,
): Promise<HostDaemon> {
  const log = options.log ?? console.log;
  const shutdown = new AbortController();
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
  const directExpo = options.pushOrigin !== undefined || options.pushAccessToken !== undefined;
  const notifications = new Notifications(stateDirectory, {
    expoOrigin: options.pushOrigin,
    expoAccessToken: options.pushAccessToken,
    accessPrunesRegistrations: options.workers !== undefined,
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
  const accessSupervisor =
    options.workers &&
    createAccessSupervisor({
      executable: options.workers.executable,
      config: { stateDirectory, environmentId },
      activation: { environmentKey: identity.publicKey, gatewayCredentials: !directExpo },
      signal: shutdown.signal,
      log,
      onEvent(event) {
        switch (event.type) {
          case "new_device":
            log(newDeviceNotice({ id: event.id, label: event.label }));
            break;
          case "approval_request":
            log(approvalRequestNotice(event.request));
            break;
          case "push_changed":
            notifications.sync();
            break;
        }
      },
      onUnavailable() {
        streamsSupervisor?.dropRemote();
        channelAcceptor.closeChannels();
      },
    });

  const localAccess = accessSupervisor ? undefined : createLocalAccess();
  const resolvedAccess = accessSupervisor?.access ?? localAccess;
  if (!resolvedAccess) throw new Error("Missing Access authority.");
  const access: AccessAuthority = resolvedAccess;
  function createLocalAccess(): Access {
    return new Access(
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
  }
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
  cacheLocalAgents(stateDirectory, inbox, shutdown.signal);
  // Inbox list and Inbox stream also include handoff entries; push notifications ignore handoff.
  const operationApprovals = new OperationApprovals(
    environmentName,
    (caller, signal) => classifyNativeCaller(caller, coreSessions, environmentId, signal),
    shutdown.signal,
    () => {
      const link = loadAccountLink(stateDirectory);
      return link
        ? JSON.stringify([link.service, link.accountId, link.linkedAt.getTime(), link.unlinkedAt])
        : "";
    },
  );
  const inboxWithHandoff = operationApprovals.attach(handoff.attach(inbox));
  // Drop control records when Terminals exit: keep only Terminals still in Inbox (needed only for Quick reply and stale notices).
  agents.subscribe(() => {
    const projected = agents.current();
    if (projected)
      terminalControl.retainRecords(projected.inbox.entries.map(({ reference }) => reference));
  });
  const pendingApi = new Set<Promise<void>>();
  // Bot runtime (ADR-0049 decision 8): a Desktop-hosted Host daemon boots without it and builds it once, on the first
  // Bot/Skills/Connectors/Model access/Routines request or Relay webhook, or right after listening when an earlier run
  // left an enabled Bot or Routine (`botRuntimeNeededAtBoot`). A CLI Host daemon builds it during startup as before.
  const lazyBotRuntime = options.lazyBotRuntime ?? options.host === "desktop";
  const botPush = deferredBotPushSource();
  const workerConfig = {
    stateDirectory,
    environmentId,
    ...(fixedSockets && { coreSockets: fixedSockets }),
    ...(options.serviceOrigin && { serviceOrigin: options.serviceOrigin.href }),
  };
  const protocol = environmentHello(options.appVersion ?? "0.0.0");
  protocol.features.push(CLI_WORKBENCH_FEATURE);
  const ownerWorkbench = (operation: CliWorkbenchOperation, signal: AbortSignal) =>
    readCliWorkbench(
      coreSessions,
      environmentId,
      operation,
      AbortSignal.any([signal, shutdown.signal]),
      true,
    );
  protocol.features.push(
    CLI_AGENT_FEATURE,
    REMOTE_AGENT_ADMISSION_FEATURE,
    CLI_TERMINAL_ATTACH_FEATURE,
    CLI_TERMINAL_WRITE_FEATURE,
  );
  const allowTerminalWrites = () => options.allowRemoteWrites === true;
  if (allowTerminalWrites()) protocol.features.push(CLI_TERMINAL_ATTACH_WRITE_FEATURE);
  if (options.updateRuntime) protocol.features.push(REMOTE_RUNTIME_UPDATE_FEATURE);
  const remoteComputer = createRemoteComputers({
    stateDirectory,
    environmentId,
    identity,
    version: () =>
      streamsSupervisor
        ? (streamsSupervisor.appVersion ?? protocol.appVersion)
        : protocol.appVersion,
    allowWrites: options.allowRemoteWrites === true,
    shutdown: shutdown.signal,
  });
  async function ownerDevice(
    command: OwnerDeviceCommand,
    caller: NativeCaller,
  ): Promise<OwnerDeviceResult> {
    if (command.action === "list" || (command.action === "policy" && command.policy === "approve"))
      return access.runOwnerDeviceCommand(command);
    const labels = {
      policy: "Allow new devices automatically",
      approve: "Approve new device",
      confirm: "Confirm device",
      deny: "Decline new device",
      restore: "Restore device access",
      revoke: "Revoke device access",
    };
    const state = await access.ownerDevices();
    const deviceId = "deviceId" in command ? command.deviceId : undefined;
    const name = deviceId
      ? (state.devices.find(({ id }) => id === deviceId)?.name ??
        state.approvals.find((entry) => entry.deviceId === deviceId)?.name)
      : undefined;
    const target = deviceId
      ? name
        ? `${name} (${deviceId.slice(0, 8)})`
        : deviceId
      : environmentName();
    return operationApprovals.run(
      caller,
      { action: labels[command.action], target },
      async (signal) => {
        signal.throwIfAborted();
        return access.runOwnerDeviceCommand(command);
      },
      undefined,
      (result) => result.kind === "applied",
    );
  }

  function nativeRemoteComputer(
    command: RemoteComputerCommand,
    caller: NativeCaller,
  ): Promise<RemoteComputerResult> {
    if (command.action === "rename" || command.action === "unlink") {
      const local = command.id === environmentId;
      const execute = (signal: AbortSignal) =>
        mutateAccountComputer(
          stateDirectory,
          environmentId,
          command,
          AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
        );
      if (local && command.action === "rename") return execute(shutdown.signal);
      if (!local && !options.allowRemoteWrites)
        return Promise.resolve({ kind: "error", code: "remote_write_disabled" });
      return operationApprovals.run(
        caller,
        {
          action:
            command.action === "rename" ? `Rename Computer to ${command.name}` : "Unlink Computer",
          target: command.id,
        },
        execute,
        undefined,
        (result) => {
          if (result.kind === "error" && result.code === "unconfirmed")
            throw new Error("The Computer change outcome is unknown.");
          return result.kind === "renamed" || result.kind === "unlinked";
        },
      );
    }
    if (command.action !== "update") return remoteComputer(command);
    if (!options.allowRemoteWrites)
      return Promise.resolve({ kind: "error", code: "remote_write_disabled" });
    return operationApprovals.run(
      caller,
      { action: "Update Sigo", target: command.id },
      (signal) => remoteComputer(command, signal),
      undefined,
      (result) => {
        if (result.kind === "error" && result.code === "unconfirmed")
          throw new Error("The signed update outcome is unknown.");
        return result.kind === "update_started";
      },
    );
  }

  async function needsMachineAdmission(reference: TerminalReference, signal: AbortSignal) {
    if (reference.address.includes("/")) return true;
    const targets = await coreSessions.list(signal);
    return targets.some(
      ({ coreId, machine }) => coreId === reference.coreId && machine !== undefined,
    );
  }

  const ownerAttach = createCliTerminalAttach({
    dataChannels,
    environmentId,
    remote: remoteComputer,
    allowWrites: allowTerminalWrites,
    needsMachineAdmission,
    admit: (caller, target, take, signal) =>
      operationApprovals.run(
        caller,
        {
          action: "Take control of Terminal",
          target: `${target.environmentId} / ${target.coreId} / ${target.address}`,
        },
        take,
        signal,
        (taken) => taken,
      ),
    watchCore,
    shutdown: shutdown.signal,
  });
  const serveTerminalWrite = createCliTerminalWrite(coreSessions, environmentId, terminalControl);
  const terminalWrite = createTerminalWriteProcedure({
    serve: serveTerminalWrite,
    coreSessions,
    environmentId,
    remote: remoteComputer,
    allowWrites: options.allowRemoteWrites === true,
    shutdown: shutdown.signal,
    admit: (caller, facts, execute, signal) =>
      operationApprovals.run(caller, facts, execute, signal, (result) => {
        if (result.kind === "terminal_error" && result.code === "outcome_unknown")
          throw new Error("Terminal write outcome is unknown.");
        return result.kind === "sent" || result.kind === "executed";
      }),
  });
  const streamsSupervisor =
    options.workers &&
    createStreamsSupervisor({
      config: workerConfig,
      protocol,
      holder: lock.holder,
      diagnostics: readDiagnostics,
      ownerDevice,
      remoteComputer: nativeRemoteComputer,
      ownerWorkbench,
      ownerAttach,
      terminalWrite,
      agentCommand: (call, signal, caller) => agentCommand(call, signal, caller),
      log,
    });
  const relaySupervisor =
    options.workers &&
    createRelaySupervisor({
      executable: options.workers.executable,
      config: workerConfig,
      activation: () => ({
        service: serviceOrigin()?.origin,
        port,
        tunnelKey,
        streamRoutes,
      }),
      log,
      onReady: onRelayReady,
      onFrame: handleRelayControl,
      acceptChannel: (carrier, signal) => channelAcceptor.accept(carrier, signal),
    });
  const runtimeSupervisor =
    options.workers &&
    streamsSupervisor &&
    accessSupervisor &&
    relaySupervisor &&
    createRuntimeSupervisor(
      options.workers,
      workerConfig,
      log,
      streamsSupervisor,
      accessSupervisor,
      relaySupervisor,
    );
  if (runtimeSupervisor) botPush.attach(runtimeSupervisor.pushSource);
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
        if (runtimeSupervisor) return runtimeSupervisor.exhausted(key);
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
        if (runtimeSupervisor) {
          runtimeSupervisor.reportQuota(subscriptionKeyForCli(agent), resetsAt);
          return;
        }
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
  const serveAgent = createCliAgent({
    coreSessions,
    environmentId,
    control: terminalControl,
    inbox,
    watchCore,
  });
  const agentCommand = cliAgentProcedure(serveAgent, remoteComputer, {
    approvals: operationApprovals,
    allowWrites: allowTerminalWrites(),
    needsMachineAdmission,
  });

  function abortCoreStreams() {
    for (const controller of coreStreams) controller.abort();
    coreStreams.clear();
  }
  /** Core selection changed: abort streams to the old core, reset managed core sessions, and refresh Agent projection from the new source. */
  function switchCore() {
    abortCoreStreams();
    coreSessions.reset();
    runtimeSupervisor?.onCoreChanged();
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
      if (error instanceof AccessUnavailable) {
        if (!response.headersSent) return refuse(response, 503, "access_unavailable");
        response.destroy();
        return;
      }
      console.error(error);
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
    pendingApi.add(guarded);
    void guarded.then(() => pendingApi.delete(guarded));
  }

  let updateInFlight: Promise<unknown> | undefined;

  async function serveRemoteUpdate(request: IncomingMessage, response: ServerResponse) {
    if (request.method !== "POST") return refuse(response, 405, "method_not_allowed");
    const session = accessSessionCookie(origin).read(request.headers.cookie);
    if (!session || !access.hasSession(session)) return refuse(response, 401, "session_required");
    const parsed = remoteRuntimeUpdateRequestSchema.safeParse(await readJson(request, 4096));
    if (!parsed.success) return refuse(response, 400, "invalid_request");
    if (!(await access.authorizeSession("runtime-update", session, parsed.data)))
      return refuse(response, 403, "invalid_proof");
    if (!options.allowRemoteWrites) return refuse(response, 403, "remote_write_disabled");
    const update = options.updateRuntime;
    if (!update) return refuse(response, 404, "update_unavailable");
    const link = loadAccountLink(stateDirectory);
    const { key, source, generation } = parsed.data;
    if (!link || link.unlinkedAt || source.id === environmentId)
      return refuse(response, 409, "link_changed");
    const publicKey = Buffer.concat([
      Buffer.from([4]),
      Buffer.from(key.x, "base64url"),
      Buffer.from(key.y, "base64url"),
    ]).toString("base64url");
    const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(4_000)]);
    const [destination, caller] = await Promise.all([
      readAccountLinkStatus(link, environmentId, signal, identity.publicKey),
      readAccountLinkStatus(link, source.id, signal, publicKey),
    ]);
    const current = loadAccountLink(stateDirectory);
    if (
      !destination?.active ||
      !destination.keyMatches ||
      destination.generation !== generation ||
      !caller?.active ||
      !caller.keyMatches ||
      caller.generation !== source.generation ||
      !current ||
      current.unlinkedAt ||
      current.service !== link.service ||
      current.accountId !== link.accountId ||
      current.linkedAt.getTime() !== link.linkedAt.getTime()
    )
      return refuse(response, 409, "link_changed");
    if (response.destroyed || signal.aborted) return;
    if (!access.hasSession(session)) return refuse(response, 401, "session_required");
    if (!updateInFlight) {
      updateInFlight = Promise.resolve()
        .then(update)
        .catch(() => log("Signed remote runtime update failed."))
        .finally(() => {
          updateInFlight = undefined;
        });
    }
    send(response, 202, { started: true });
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
          runtimeSupervisor
            ? runtimeSupervisor.previewHttp(request, response)
            : loadLivePreview().then((broker) => broker.handleMainOriginHttp(request, response)),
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
    if (path === LOCAL_CHANNEL_PATH && caller.kind === "owner") {
      if (request.method !== "POST") return refuse(response, 405, "method_not_allowed");
      request.resume();
      response.writeHead(204).end();
      return;
    }
    if (path === ENVIRONMENT_HELLO_PATH) {
      track(
        serveProtocolHello(request, response, {
          ...protocol,
          appVersion: streamsSupervisor?.appVersion ?? protocol.appVersion,
        }),
        response,
      );
      return;
    }
    if (path === CLI_TERMINAL_WRITE_PATH) {
      if (caller.kind !== "device") return refuse(response, 403, "device_only");
      track(
        serveCliTerminalWriteTarget(request, response, origin, {
          stateDirectory,
          environmentId,
          environmentKey: identity.publicKey,
          access,
          allowWrites: options.allowRemoteWrites === true,
          shutdown: shutdown.signal,
          serve: serveTerminalWrite,
        }),
        response,
      );
      return;
    }
    if (path === CLI_AGENT_READ_PATH || path === CLI_AGENT_WRITE_PATH) {
      if (caller.kind !== "device") return refuse(response, 403, "device_only");
      track(
        serveCliAgentTarget(request, response, origin, {
          stateDirectory,
          environmentId,
          environmentKey: identity.publicKey,
          access,
          allowWrites: options.allowRemoteWrites === true,
          shutdown: shutdown.signal,
          serve: serveAgent,
          recordReplied: (device, answered) => notifications.recordReplied(device, answered),
        }),
        response,
      );
      return;
    }
    if (path === REMOTE_RUNTIME_UPDATE_PATH) {
      if (caller.kind !== "device") return refuse(response, 403, "device_only");
      track(serveRemoteUpdate(request, response), response);
      return;
    }
    track(dispatchApi(request, response, caller), response);
  }

  async function dispatchApi(request: ApiRequest, response: ApiResponse, caller: ApiCaller) {
    const path = request.url ?? "/";
    if (caller.kind === "channel" && !channelMayDispatch(caller, path))
      return reject(response, 401, "session_required");
    const workerRoute = runtimeSupervisor && botRuntimeRoute(path);
    if (runtimeSupervisor && workerRoute) {
      return runtimeSupervisor.serveRoute(request, response, workerRoute, caller, {
        access,
        origin,
        watchCore,
      });
    }
    const needs = lazySubsystemsFor(path);
    if (needs.length > 0) await loadSubsystems(needs);
    return handleApi(request, response, caller, {
      access,
      notifications,
      registerPush(session, proof, registration) {
        if (accessSupervisor) return accessSupervisor.registerPush(session, proof, registration);
        if (!localAccess) throw new AccessUnavailable();
        const registered = localAccess.registerNotificationDevice(
          session,
          proof,
          (database, device) =>
            writePushRegistration(database, "notifications", device, registration, !directExpo),
        );
        if (registered) notifications.sync();
        return registered;
      },
      registerChannelPush(deviceId, registration) {
        if (accessSupervisor) return accessSupervisor.registerChannelPush(deviceId, registration);
        if (!localAccess) throw new AccessUnavailable();
        const registered = localAccess.registerChannelNotificationDevice(
          deviceId,
          (database, device) =>
            writePushRegistration(database, "notifications", device, registration, !directExpo),
        );
        if (registered) notifications.sync();
        return registered;
      },
      inbox: inboxWithHandoff,
      operationApprovals,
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
  }
  const streamChannels: readonly StreamChannelRegistration[] = [
    terminalRecordsChannel(dataChannels),
    cliTerminalRelayChannel(dataChannels, allowTerminalWrites),
    filesChannelRegistration(filesChannels),
    conversationsChannelRegistration(conversationsChannels),
    ...(options.extraStreamChannels ?? []),
  ];
  function trackChannel(work: Promise<void>): Promise<void> {
    pendingApi.add(work);
    return work.finally(() => pendingApi.delete(work));
  }

  const channelAcceptor = createChannelAcceptor({
    environmentId,
    access,
    signal: shutdown.signal,
    readKeys: () =>
      readEnvironmentChannelKeys({ directory: stateDirectory, identity, environmentId }),
    dispatch: (request, response, caller) => trackChannel(dispatchApi(request, response, caller)),
    upgradeLimit: (path) => channelUpgradeLimit(path, streamChannels),
    upgrade: (path, stream, caller) =>
      trackChannel(handleChannelUpgrade(path, stream, caller, streamChannels, { watchCore })),
  });
  const acceptLocalChannel = createLocalChannelAcceptor({
    signal: shutdown.signal,
    dispatch: (request, response, caller) => trackChannel(dispatchApi(request, response, caller)),
    upgradeLimit: (path) => channelUpgradeLimit(path, streamChannels),
    upgrade: (path, stream, caller) =>
      trackChannel(handleChannelUpgrade(path, stream, caller, streamChannels, { watchCore })),
  });
  const streamRoutes = streamChannels.map(({ route }) => route);
  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, serve);
  const streamRefusal = (upgrade: IncomingMessage) =>
    loopbackRefusal(
      // Validate Upgrade Origin as non-GET so cross-site pages cannot open a channel using local cookies.
      { method: "UPGRADE", host: upgrade.headers.host, origin: upgrade.headers.origin },
      port,
      pageOrigins,
    );
  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (request.url === LOCAL_CHANNEL_PATH) {
      socket.on("error", () => socket.destroy());
      socket.once("end", () => socket.destroy());
      const invalid = upgradeRefusal(request);
      if (invalid) return refuseUpgrade(socket, 400, invalid);
      const refusal = streamRefusal(request);
      if (refusal) return refuseUpgrade(socket, 403, refusal);
      const caller = localOwnerCaller(request.headers.cookie);
      if (!caller || isTunnelRequest(request.headers[TUNNEL_HEADER], tunnelKey))
        return refuseUpgrade(socket, 403, "local_owner_required");
      if (!offeredProtocols(request).includes(LOCAL_CHANNEL_PROTOCOL))
        return refuseUpgrade(socket, 426, "stream_protocol_mismatch");
      acceptWebSocket(
        request,
        socket,
        head,
        LOCAL_CHANNEL_PROTOCOL,
        LOCAL_CHANNEL_FRAME_BYTES,
        (ws) => {
          const { carrier, handlers } = loopbackCarrier(ws);
          void acceptLocalChannel(carrier, caller).catch(() => carrier.close());
          return handlers;
        },
      );
      return;
    }
    void handleStreamUpgrade(request, socket, head, streamChannels, {
      api: { access, watchCore, origin },
      delegate: streamsSupervisor?.forward,
      refusal: streamRefusal,
      caller: (upgrade) =>
        isTunnelRequest(upgrade.headers[TUNNEL_HEADER], tunnelKey)
          ? { kind: "device" }
          : localCaller(upgrade),
    }).catch(() => socket.destroy());
  });
  function computeNextScheduledWakeAt(): number | null {
    if (runtimeSupervisor) return runtimeSupervisor.nextWakeAt();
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
          await (
            runtimeSupervisor?.publishSnapshots() ?? botRuntime?.botSnapshots.publishAllNow()
          )?.catch(() => undefined);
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
  let notifying: Promise<void> | undefined;
  let stopProtocolSocket: (() => Promise<void>) | undefined;
  const closed = new Promise<void>((resolve) => server.once("close", resolve)).then(async () => {
    for (const stopped of await Promise.allSettled([
      stopProtocolSocket?.(),
      relaySupervisor?.stop(),
      runtimeSupervisor?.stop(),
    ])) {
      if (stopped.status === "rejected") backgroundFailed("Host daemon shutdown", stopped.reason);
    }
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
    await accessSupervisor?.stop();
    localAccess?.close();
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
    await accessSupervisor?.start();
    notifying = notifications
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
    port = await listenLoopback(server, options.port);
    origin = new URL(`http://127.0.0.1:${port}`);
    if (runtimeSupervisor) await runtimeSupervisor.start();
    else if (!lazyBotRuntime) await loadBotRuntime();
    // The native CLI Unix domain socket endpoint is POSIX-only; Windows Desktop uses loopback HTTP and MessagePort.
    if (!streamsSupervisor && typeof process.getuid === "function")
      stopProtocolSocket = await startProtocolSocket(stateDirectory, protocol, lock.holder, {
        diagnostics: readDiagnostics,
        ownerDevice,
        remoteComputer: nativeRemoteComputer,
        ownerWorkbench,
        ownerAttach,
        terminalWrite,
        agentCommand,
      });
  } catch (error) {
    await stop().catch(() => undefined);
    throw error;
  }
  const credential = localOwner.publish(origin);
  log(`Listening at ${origin.origin}`);
  if (!runtimeSupervisor && lazyBotRuntime && botRuntimeNeededAtBoot(stateDirectory)) {
    // An earlier run left an enabled Bot or Routine that must run: build it now, after the first screen is served.
    void loadBotRuntime().catch((error: unknown) => backgroundFailed("Bot runtime", error));
  }

  async function readDiagnostics(): Promise<HostDaemonDiagnostics> {
    const relayStatus = relaySupervisor?.connectionStatus();
    const [core, connection] = await Promise.all([readCoreDiagnostics(), relayStatus]);
    return {
      core,
      relay:
        connection ??
        (relayConnected && !relayConnected.aborted
          ? "connected"
          : relay
            ? "disconnected"
            : "unconfigured"),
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
    if (relaySupervisor) {
      relaySupervisor.refresh();
      return;
    }
    relay?.abort();
    relay = undefined;
    if (shutdown.signal.aborted) return;
    const service = serviceOrigin();
    if (!service) return;
    const current = new AbortController();
    relay = current;
    const signal = AbortSignal.any([shutdown.signal, current.signal]);
    const channel = {
      acceptChannel: (carrier: Carrier, signal: AbortSignal) =>
        channelAcceptor.accept(carrier, signal),
    };
    void runRelayConnector(
      {
        ...channel,
        relay: (relaySignal) => serviceDiscovery.relay(service.origin, relaySignal),
        environmentId,
        identity,
        channelKeyPublication: { service, directory: stateDirectory },
        local: { port, origin, tunnelKey },
        streamRoutes,
        onReady(sendFrame, connected) {
          relayConnected = connected;
          onRelayReady(sendFrame);
        },
        onControlFrame: handleRelayControl,
      },
      signal,
    ).catch((error: unknown) => {
      if (!signal.aborted) console.error(error);
    });
  }

  function onRelayReady(sendFrame: (frame: string) => void) {
    relaySend = sendFrame;
    runtimeSupervisor?.onRelayReady(sendFrame);
    botRuntime?.routinesRuntime.onRelayReady(sendFrame);
    botRuntime?.botSnapshots.schedulePublish();
  }

  function handleRelayControl(frame: string, sendFrame: (frame: string) => void): boolean {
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
      const preview = runtimeSupervisor
        ? runtimeSupervisor.relayPreview(parsed.data)
        : loadLivePreview().then((broker) => broker.handleTunneledRequest(parsed.data));
      void preview
        .then((res) => {
          sendFrame(`${RELAY_PREVIEW_RESPONSE}${JSON.stringify(res)}`);
        })
        .catch(() => {
          sendFrame(
            `${RELAY_PREVIEW_RESPONSE}${JSON.stringify({
              requestId: parsed.data.requestId,
              status: 502,
              headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
              bodyBase64: Buffer.from(JSON.stringify({ error: "preview_proxy_failed" })).toString(
                "base64",
              ),
            })}`,
          );
        });
      return true;
    }
    if (runtimeSupervisor) {
      if (!frame.startsWith(RELAY_WEBHOOK_DELIVER)) return false;
      runtimeSupervisor.onRelayFrame(frame);
      return true;
    }
    if (botRuntime) return botRuntime.routinesRuntime.onRelayControlFrame(frame, sendFrame);
    if (!frame.startsWith(RELAY_WEBHOOK_DELIVER)) return false;
    void loadBotRuntime()
      .then((runtime) => runtime.routinesRuntime.onRelayControlFrame(frame, sendFrame))
      .catch((error: unknown) => backgroundFailed("Bot runtime", error));
    return true;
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
  if (!relaySupervisor) refreshRelay();

  /** "Add phone": issues an AddDeviceTicket locally with the environment identity and computer name needed for the QR code (called by Local owner via API). */
  async function issueTicket(): Promise<IssuedTicket> {
    const fingerprint = await environmentKeyFingerprint(identity.publicKey, (bytes) =>
      createHash("sha256").update(bytes).digest(),
    );
    return {
      ...(await access.issueTicket()),
      environmentId,
      fingerprint,
      computer: environmentName().slice(0, 256),
    };
  }

  return {
    port,
    acceptChannel: (carrier, signal) => channelAcceptor.accept(carrier, signal),
    livePreviewOrigin: () => livePreview?.isolatedOrigin(),
    openLocalChannel(cookie, carrier) {
      const caller = localOwnerCaller(cookie);
      if (caller) return acceptLocalChannel(carrier, caller);
      carrier.close(new Error("Local owner credentials required."));
      return Promise.resolve();
    },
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
    publishBotSnapshotsNow: async () =>
      runtimeSupervisor?.publishSnapshots() ??
      (await loadBotRuntime()).botSnapshots.publishAllNow(),
    ...(runtimeSupervisor && { upgradeWorkers: () => runtimeSupervisor.upgrade() }),
    openLocalRecords(cookie, transport) {
      if (shutdown.signal.aborted) return undefined;
      const caller = localOwnerCaller(cookie);
      if (!caller) return undefined;
      const owner = ownerAccess(caller, { watchCore });
      if (!owner.active()) return undefined;
      return dataChannels.open(owner, transport);
    },
    openLocalFiles(cookie, transport) {
      if (shutdown.signal.aborted) return undefined;
      const caller = localOwnerCaller(cookie);
      if (!caller) return undefined;
      const owner = ownerAccess(caller, { watchCore });
      if (!owner.active()) return undefined;
      return filesChannels.open(owner, transport);
    },
    openLocalConversations(cookie, transport) {
      if (shutdown.signal.aborted) return undefined;
      const caller = localOwnerCaller(cookie);
      if (!caller) return undefined;
      const owner = ownerAccess(caller, { watchCore });
      if (!owner.active()) return undefined;
      return conversationsChannels.open(owner, conversationsRecordTransport(transport));
    },
    stop,
  };
}

export type { OpenChannel, RecordTransport } from "./terminal-data-channel.ts";
