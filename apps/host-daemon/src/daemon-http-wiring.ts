import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Duplex } from "node:stream";

import type { Access } from "@sigo/access/server";
import type { loadRelayIdentity } from "@sigo/environment/server";
import {
  writePushRegistration,
  type InboxMarks,
  type Notifications,
} from "@sigo/notifications/server";
import type { ScratchTerminals, TerminalControl } from "@sigo/terminals/server";

import { AccessUnavailable, type AccessAuthority } from "./access-authority.ts";
import type { AccessSupervisor } from "./access-supervisor.ts";
import type { AgentLimitsReader } from "./agent-limits.ts";
import { cliTerminalRelayChannel } from "./cli-terminal-relay.ts";
import {
  conversationsChannelRegistration,
  type ConversationsChannels,
} from "./conversations-channel.ts";
import type { HostDaemonOptions } from "./daemon-contract.ts";
import { createDaemonHttp, type DaemonHttp } from "./daemon-http.ts";
import type { DaemonProtocol } from "./daemon-protocol.ts";
import type { FilesChannels } from "./files-channel.ts";
import { filesChannelRegistration } from "./files-channel.ts";
import { lazySubsystemsFor } from "./http.ts";
import type { LocalRuntime } from "./http.ts";
import type { LayoutWatchHub } from "./layout-watch.ts";
import type { LivePreviewBroker } from "./live-preview.ts";
import { isTunnelRequest, loopbackRefusal, TUNNEL_HEADER } from "./loopback.ts";
import type { OperationApprovals } from "./operation-approvals.ts";
import type { RuntimeSupervisor } from "./runtime-supervisor.ts";
import type { StreamChannelRegistration } from "./stream-socket.ts";
import { handleStreamUpgrade } from "./stream-socket.ts";
import type { StreamsSupervisor } from "./streams-supervisor.ts";
import type { TerminalDataChannels } from "./terminal-data-channel.ts";
import { terminalRecordsChannel } from "./terminal-records-socket.ts";
import type { TerminalReruns } from "./terminal-rerun.ts";
import type { WorkbenchRepositories } from "./workbench.ts";

export interface DaemonHttpWiringOptions {
  readonly options: HostDaemonOptions;
  readonly stateDirectory: string;
  readonly environmentId: string;
  readonly identity: Awaited<ReturnType<typeof loadRelayIdentity>>;
  readonly shutdown: AbortSignal;
  readonly log: (message: string) => void;
  readonly access: AccessAuthority;
  readonly accessSupervisor: AccessSupervisor | undefined;
  readonly localAccess: Access | undefined;
  readonly directExpo: boolean;
  readonly notifications: Notifications;
  readonly inboxWithHandoff: Parameters<OperationApprovals["attach"]>[0];
  readonly operationApprovals: OperationApprovals;
  readonly marks: InboxMarks;
  readonly coreSessions: import("@sigo/environment/server").CoreSessions;
  readonly terminalControl: TerminalControl;
  readonly reruns: TerminalReruns;
  readonly scratches: ScratchTerminals;
  readonly layoutWatches: LayoutWatchHub;
  readonly repositories: WorkbenchRepositories;
  readonly codexReports: string;
  readonly chatBridges: string;
  readonly hostRuntimes: import("./workbench.ts").LocalHostRuntimes;
  readonly agentLimits: AgentLimitsReader;
  readonly watchCore: (controller: AbortController) => () => void;
  readonly handoffReports: import("./workbench.ts").WorkbenchOptions["onDirectoryRead"] extends never
    ? never
    : { focus(target: unknown, since: number): void; presence(away: boolean, at: number): void };
  readonly localRuntime: LocalRuntime;
  readonly logDirectoryRead: (result: { live: number } | { error: unknown }) => void;
  readonly dataChannels: TerminalDataChannels;
  readonly filesChannels: FilesChannels;
  readonly conversationsChannels: ConversationsChannels;
  readonly streamsSupervisor: StreamsSupervisor | undefined;
  readonly allowTerminalWrites: () => boolean;
  readonly loadLivePreview: () => Promise<LivePreviewBroker>;
  readonly loadSubsystems: (needs: readonly import("./http.ts").LazySubsystem[]) => Promise<void>;
  readonly getRuntimeSupervisor: () => RuntimeSupervisor | undefined;
  readonly refreshRelay: () => void;
  readonly serviceOrigin: () => URL | undefined;
  readonly serveTerminalWrite: ReturnType<
    typeof import("./cli-terminal-write.ts").createCliTerminalWrite
  >;
  readonly serveAgent: ReturnType<typeof import("./cli-agent.ts").createCliAgent>;
  readonly issueTicket: () => Promise<import("@sigo/access/contract").IssuedTicket>;
  readonly local: { port: number; origin: URL };
  readonly protocol: DaemonProtocol["protocol"];
  readonly loadedBotRuntime: () => import("./bot-runtime.ts").BotRuntime;
  readonly loadedLivePreview: () => LivePreviewBroker;
}

export interface DaemonHttpWiring {
  readonly http: DaemonHttp;
  readonly server: Server;
  readonly streamRoutes: readonly StreamChannelRegistration["route"][];
  readonly localOwner: DaemonHttp["localOwner"];
  readonly accountLink: DaemonHttp["accountLink"];
  readonly tunnelKey: string;
  readonly pageOrigins: DaemonHttp["pageOrigins"];
  localCaller(request: IncomingMessage): import("./http.ts").ApiCaller | undefined;
  readonly origin: URL;
  readonly port: number;
}

export function createDaemonHttpWiring(deps: DaemonHttpWiringOptions): DaemonHttpWiring {
  const shutdown = { signal: deps.shutdown };
  const {
    options,
    stateDirectory,
    environmentId,
    identity,
    notifications,
    log,
    access,
    accessSupervisor,
    localAccess,
    directExpo,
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
    refreshRelay,
    serviceOrigin,
    serveTerminalWrite,
    serveAgent,
    issueTicket,
    protocol,
    loadedBotRuntime,
    loadedLivePreview,
  } = deps;
  const getRuntimeSupervisor = deps.getRuntimeSupervisor;
  const http = createDaemonHttp({
    options,
    stateDirectory,
    environmentId,
    identity,
    shutdown: shutdown.signal,
    access,
    notifications,
    log,
    port: () => deps.local.port,
    origin: () => deps.local.origin,
    protocol: () => ({
      ...protocol,
      appVersion: streamsSupervisor?.appVersion ?? protocol.appVersion,
    }),
    getRuntimeSupervisor,
    loadLivePreview,
    lazySubsystemsFor,
    loadSubsystems,
    apiOptions: () => ({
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
      origin: deps.local.origin,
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
    }),
    watchCore,
    onLinked: () => refreshRelay(),
    serviceOrigin,
    serveTerminalWrite,
    serveAgent,
  });
  const serve = (request: IncomingMessage, response: Parameters<typeof http.serve>[1]) =>
    http.serve(request, response);
  const { tunnelKey, pageOrigins, accountLink } = http;
  const localCaller = (request: IncomingMessage) => http.localOwnerCaller(request.headers.cookie);
  const streamChannels: readonly StreamChannelRegistration[] = [
    terminalRecordsChannel(dataChannels),
    cliTerminalRelayChannel(dataChannels, allowTerminalWrites),
    filesChannelRegistration(filesChannels),
    conversationsChannelRegistration(conversationsChannels),
    ...(options.extraStreamChannels ?? []),
  ];
  const streamRoutes = streamChannels.map(({ route }) => route);
  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, serve);
  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    void handleStreamUpgrade(request, socket, head, streamChannels, {
      api: { access, watchCore, origin: deps.local.origin },
      delegate: streamsSupervisor?.forward,
      refusal: (upgrade) =>
        loopbackRefusal(
          // Validate Upgrade Origin as non-GET so cross-site pages cannot open a stream channel using local cookies.
          { method: "UPGRADE", host: upgrade.headers.host, origin: upgrade.headers.origin },
          deps.local.port,
          pageOrigins,
        ),
      caller: (upgrade) =>
        isTunnelRequest(upgrade.headers[TUNNEL_HEADER], tunnelKey)
          ? { kind: "device" }
          : localCaller(upgrade),
    }).catch(() => socket.destroy());
  });

  return {
    http,
    server,
    streamRoutes,
    localOwner: http.localOwner,
    accountLink: http.accountLink,
    tunnelKey: http.tunnelKey,
    pageOrigins: http.pageOrigins,
    localCaller,
    origin: deps.local.origin,
    port: deps.local.port,
  };
}
