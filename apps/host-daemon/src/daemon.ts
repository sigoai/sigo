import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import { RELAY_WEBHOOK_DELIVER } from "@sigo/cloud-environments/contract";
import {
  CoreLog,
  coreSocketSource,
  CoreSessions,
  loadEnvironmentId,
  loadRelayIdentity,
  resolveCoreSource,
  type CoreSource,
} from "@sigo/environment/server";
import { assertPrivateStateDirectory } from "@sigo/sqlite-store";
import { loadProgramResolver } from "@sigo/terminals/server";

import { deferredBotPushSource } from "./bot-push-alerts.ts";
import { cliAgentProcedure } from "./cli-agent-remote.ts";
import { createCliAgent } from "./cli-agent.ts";
import { createCliTerminalWrite } from "./cli-terminal-write.ts";
import { createDaemonAccess } from "./daemon-access.ts";
import type { HostDaemon, HostDaemonOptions, HostDaemonStart } from "./daemon-contract.ts";
import { backgroundFailed } from "./daemon-contract.ts";
import { createHostDaemonFacade } from "./daemon-facade.ts";
import { createDaemonHttpWiring } from "./daemon-http-wiring.ts";
import { createDaemonLifecycle } from "./daemon-lifecycle.ts";
import { createNativeOperations } from "./daemon-native-operations.ts";
import { createDaemonPlatform } from "./daemon-platform.ts";
import { createDaemonProtocol } from "./daemon-protocol.ts";
import { createDaemonRelayLink, type DaemonRelayLink } from "./daemon-relay-link.ts";
import { createDaemonRuntimeState } from "./daemon-runtime-state.ts";
import { createDaemonSubsystemLoaders } from "./daemon-subsystem-loaders.ts";
import { createDaemonSupervisors } from "./daemon-supervisors.ts";
import { createDaemonWorkbenchServices } from "./daemon-workbench-services.ts";
import { acquireInstanceLock, type InstanceLock } from "./instance-lock.ts";

export type { HostDaemonOptions, HostDaemon, HostDaemonStart } from "./daemon-contract.ts";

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

async function runHostDaemon(
  options: HostDaemonOptions,
  environmentId: string,
  lock: InstanceLock,
): Promise<HostDaemon> {
  const log = options.log ?? console.log;
  const shutdown = new AbortController();
  const local = { port: options.port, origin: new URL(`http://127.0.0.1:${options.port}`) };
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
  const { access, accessSupervisor, localAccess, notifications, serviceDiscovery, directExpo } =
    createDaemonAccess({
      options,
      stateDirectory,
      environmentId,
      identity,
      shutdown: shutdown.signal,
      log,
      getStreamsSupervisor: () => streamsSupervisor,
      closeChannels: () => httpWiring.closeChannels(),
    });
  const platform = createDaemonPlatform({
    options,
    stateDirectory,
    environmentId,
    access,
    identity,
    shutdown: shutdown.signal,
    log,
  });
  const serviceOrigin = () => platform.serviceOrigin();
  const issueTicket = () => platform.issueTicket();
  const checkStartupLink = () => platform.checkStartupLink();
  const workbench = createDaemonWorkbenchServices({
    options,
    coreSessions,
    environmentId,
    shutdown: shutdown.signal,
    stateDirectory,
    codexReports,
    chatBridges,
  });
  const {
    sharedProjection,
    layoutWatches,
    agents,
    repositories,
    handoff,
    terminalControl,
    reruns,
    scratches,
    dataChannels,
    filesChannels,
    conversationsChannels,
    handoffReports,
    marks,
    inbox,
    operationApprovals,
    inboxWithHandoff,
  } = workbench;
  const isDesktopAway = () => workbench.isDesktopAway();
  const closeRepositories = () => workbench.closeRepositories();
  const runtimeState = createDaemonRuntimeState({
    coreSessions,
    shutdown: shutdown.signal,
    getRuntimeSupervisor: () => runtimeSupervisor,
    agents,
    coreLog,
    coreSource,
    holder: lock.holder,
    stateDirectory,
  });
  const watchCore = (controller: AbortController) => runtimeState.watchCore(controller);
  const abortCoreStreams = () => runtimeState.abortCoreStreams();
  const localRuntime = runtimeState.localRuntime;
  const logDirectoryRead = (result: { live: number } | { error: unknown }) =>
    runtimeState.logDirectoryRead(result);

  // Bot runtime (ADR-0049 decision 8): a Desktop-hosted Host daemon boots without it and builds it once, on the first
  // Bot/Skills/Connectors/Model access/Routines request or Relay webhook, or right after listening when an earlier run
  // left an enabled Bot or Routine (`botRuntimeNeededAtBoot`). A CLI Host daemon builds it during startup as before.
  const lazyBotRuntime = options.lazyBotRuntime ?? options.host === "desktop";
  const botPush = deferredBotPushSource();
  /** Relay became ready: hand the frame sender to supervisors and any Bot runtime built so far. */
  function onRelayReady(sendFrame: (frame: string) => void): void {
    runtimeSupervisor?.onRelayReady(sendFrame);
    const runtime = getBotRuntime();
    runtime?.routinesRuntime.onRelayReady(sendFrame);
    runtime?.botSnapshots.schedulePublish();
  }

  function handleRelayControl(frame: string, sendFrame: (frame: string) => void): boolean {
    return relayLink?.onControlFrame(frame, sendFrame) ?? false;
  }

  const { workerConfig, protocol, allowTerminalWrites, remoteComputer, ownerWorkbench } =
    createDaemonProtocol({
      options,
      environmentId,
      stateDirectory,
      coreSessions,
      identity,
      shutdown: shutdown.signal,
      fixedSockets,
    });
  const { ownerDevice, nativeRemoteComputer, needsMachineAdmission, ownerAttach, terminalWrite } =
    createNativeOperations({
      options,
      stateDirectory,
      environmentId,
      coreSessions,
      access,
      operationApprovals,
      dataChannels,
      terminalControl,
      remoteComputer,
      allowTerminalWrites,
      shutdown: shutdown.signal,
      watchCore,
    });
  const serveTerminalWrite = createCliTerminalWrite(coreSessions, environmentId, terminalControl);
  const serveAgent = createCliAgent({
    coreSessions,
    environmentId,
    control: terminalControl,
    inbox,
    watchCore,
  });

  const { streamsSupervisor, relaySupervisor, runtimeSupervisor } = createDaemonSupervisors({
    options,
    workerConfig,
    protocol,
    holder: lock.holder,
    accessSupervisor,
    botPush,
    log,
    native: { ownerDevice, nativeRemoteComputer, ownerAttach, terminalWrite, ownerWorkbench },
    getAgentCommand: () => agentCommand,
    readDiagnostics: () =>
      relayLink?.diagnostics() ??
      Promise.resolve({ core: { state: "unknown", source: null }, relay: "unconfigured" }),
    onRelayReady,
    onRelayControl: handleRelayControl,
    serviceOrigin,
    acceptChannel: (carrier, signal) => httpWiring.acceptChannel(carrier, signal),
  });
  if (runtimeSupervisor) botPush.attach(runtimeSupervisor.pushSource);
  let relayLink: DaemonRelayLink | undefined;
  const loaders = createDaemonSubsystemLoaders({
    options,
    environmentId,
    stateDirectory,
    coreSessions,
    sharedProjection,
    identity,
    serviceOrigin,
    shutdown: shutdown.signal,
    botPush,
    getRuntimeSupervisor: () => runtimeSupervisor,
    getRelaySend: () => relayLink?.sendFrame(),
  });
  const loadBotRuntime = () => loaders.loadBotRuntime();
  const loadedBotRuntime = () => loaders.loadedBotRuntime();
  const getBotRuntime = () => loaders.getBotRuntime();
  const loadLivePreview = () => loaders.loadLivePreview();
  const loadedLivePreview = () => loaders.loadedLivePreview();
  const getLivePreview = () => loaders.getLivePreview();
  const loadSubsystems = (needs: Parameters<typeof loaders.loadSubsystems>[0]) =>
    loaders.loadSubsystems(needs);
  const getBotRuntimeLoops = () => loaders.botRuntimeLoops();
  const getPendingLoads = () => loaders.getPendingLoads();
  const agentLimits = loaders.agentLimits;
  const hostRuntimes = loaders.hostRuntimes;

  const agentCommand = cliAgentProcedure(serveAgent, remoteComputer, {
    approvals: operationApprovals,
    allowWrites: allowTerminalWrites(),
    needsMachineAdmission,
  });
  const httpWiring = createDaemonHttpWiring({
    options,
    stateDirectory,
    environmentId,
    identity,
    shutdown: shutdown.signal,
    log,
    access,
    accessSupervisor,
    localAccess,
    directExpo,
    notifications,
    inboxWithHandoff,
    operationApprovals,
    marks,
    coreSessions,
    terminalControl,
    reruns,
    scratches,
    layoutWatches,
    repositories,
    codexReports,
    chatBridges,
    hostRuntimes,
    agentLimits,
    watchCore,
    handoffReports,
    localRuntime,
    logDirectoryRead,
    dataChannels,
    filesChannels,
    conversationsChannels,
    streamsSupervisor,
    allowTerminalWrites,
    loadLivePreview,
    loadSubsystems,
    getRuntimeSupervisor: () => runtimeSupervisor,
    refreshRelay: () => refreshRelay(),
    serviceOrigin,
    serveTerminalWrite,
    serveAgent,
    issueTicket: () => issueTicket(),
    local,
    protocol,
    loadedBotRuntime: () => loadedBotRuntime(),
    loadedLivePreview: () => loadedLivePreview(),
  });
  const { http, server, localOwner } = httpWiring;
  const lifecycle = await createDaemonLifecycle({
    options,
    environmentId,
    stateDirectory,
    shutdown,
    log,
    access,
    accessSupervisor,
    relaySupervisor,
    runtimeSupervisor,
    streamsSupervisor,
    coreSessions,
    agents,
    marks,
    handoff,
    notifications,
    inbox,
    terminalControl,
    botPush,
    dataChannels,
    filesChannels,
    conversationsChannels,
    localAccess,
    localOwner,
    http,
    server,
    abortCoreStreams,
    isDesktopAway,
    closeRepositories,
    getBotRuntime,
    getLivePreview,
    getBotRuntimeLoops,
    getPendingLoads,
    loadBotRuntime,
    lazyBotRuntime,
    identity,
    serviceOrigin: () => serviceOrigin(),
    protocol,
    holder: lock.holder,
    native: { ownerDevice, nativeRemoteComputer, ownerAttach, terminalWrite, ownerWorkbench },
    getAgentCommand: () => agentCommand,
    reruns,
    scratches,
    releaseLock: () => lock.release(),
    coreSource,
    local,
    readDiagnostics: () =>
      relayLink?.diagnostics() ??
      Promise.resolve({ core: { state: "unknown", source: null }, relay: "unconfigured" }),
  });
  const cloudReporter = lifecycle.cloudReporter;
  const stop = () => lifecycle.stop();
  const computeNextScheduledWakeAt = () => lifecycle.computeNextScheduledWakeAt();
  const readCoreDiagnostics = () => lifecycle.readCoreDiagnostics();
  const credential = lifecycle.credential;
  relayLink = createDaemonRelayLink({
    stateDirectory,
    environmentId,
    identity,
    shutdown: shutdown.signal,
    serviceDiscovery,
    serviceOrigin,
    acceptChannel: httpWiring.acceptChannel,
    relaySupervisor: () => relaySupervisor,
    coreDiagnostics: readCoreDiagnostics,
    onReady: onRelayReady,
    preview: (request) =>
      runtimeSupervisor
        ? runtimeSupervisor.relayPreview(request)
        : loadLivePreview().then((broker) => broker.handleTunneledRequest(request)),
    runtimeFrame(frame) {
      if (!runtimeSupervisor) return false;
      if (!frame.startsWith(RELAY_WEBHOOK_DELIVER)) return false;
      runtimeSupervisor.onRelayFrame(frame);
      return true;
    },
    hasRuntimeSupervisor: () => runtimeSupervisor !== undefined,
    botFrame(frame, sendFrame) {
      const runtime = getBotRuntime();
      if (runtime) return runtime.routinesRuntime.onRelayControlFrame(frame, sendFrame);
      if (!frame.startsWith(RELAY_WEBHOOK_DELIVER)) return false;
      void loadBotRuntime()
        .then((loaded) => loaded.routinesRuntime.onRelayControlFrame(frame, sendFrame))
        .catch((error: unknown) => backgroundFailed("Bot runtime", error));
      return true;
    },
  });
  const refreshRelay = () => relayLink?.refresh();

  void checkStartupLink();
  if (!relaySupervisor) refreshRelay();

  return createHostDaemonFacade({
    port: local.port,
    credential,
    getLivePreview,
    runtimeSupervisor,
    cloudReporter,
    computeNextScheduledWakeAt,
    coreSource,
    environmentId,
    loadBotRuntime,
    http,
    shutdown: shutdown.signal,
    watchCore,
    dataChannels,
    filesChannels,
    conversationsChannels,
    stop,
    acceptChannel: httpWiring.acceptChannel,
    openLocalChannel: httpWiring.openLocalChannel,
    issueToken: () => localOwner.issueToken(),
  });
}

export type { OpenChannel, RecordTransport } from "./terminal-data-channel.ts";
