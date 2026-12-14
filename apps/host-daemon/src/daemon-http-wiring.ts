import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Duplex } from "node:stream";

import type { Access } from "@sigo/access/server";
import { readEnvironmentChannelKeys, type loadRelayIdentity } from "@sigo/environment/server";
import {
  writePushRegistration,
  type InboxMarks,
  type Notifications,
} from "@sigo/notifications/server";
import {
  LOCAL_CHANNEL_FRAME_BYTES,
  LOCAL_CHANNEL_PATH,
  LOCAL_CHANNEL_PROTOCOL,
} from "@sigo/relay/contract";
import type { Carrier } from "@sigo/secure-channel";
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
import { createLocalChannelAcceptor, loopbackCarrier } from "./local-secure-channel.ts";
import { loopbackRefusal } from "./loopback.ts";
import type { OperationApprovals } from "./operation-approvals.ts";
import type { RuntimeSupervisor } from "./runtime-supervisor.ts";
import { createChannelAcceptor } from "./secure-channel.ts";
import type { StreamChannelRegistration } from "./stream-socket.ts";
import { channelUpgradeLimit, handleChannelUpgrade, handleStreamUpgrade } from "./stream-socket.ts";
import type { StreamsSupervisor } from "./streams-supervisor.ts";
import type { TerminalDataChannels } from "./terminal-data-channel.ts";
import { terminalRecordsChannel } from "./terminal-records-socket.ts";
import type { TerminalReruns } from "./terminal-rerun.ts";
import {
  acceptWebSocket,
  offeredProtocols,
  refuseUpgrade,
  upgradeRefusal,
} from "./websocket-server.ts";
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
  acceptChannel: (carrier: Carrier, signal: AbortSignal) => Promise<void>;
  openLocalChannel: (cookie: string | undefined, carrier: Carrier) => Promise<void>;
  closeChannels(): void;
  readonly pageOrigins: DaemonHttp["pageOrigins"];
  localCaller(request: IncomingMessage): import("./api-context.ts").OwnerCaller | undefined;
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
  const { pageOrigins, accountLink } = http;
  const localCaller = (request: IncomingMessage) => http.localOwnerCaller(request.headers.cookie);
  const streamChannels: readonly StreamChannelRegistration[] = [
    terminalRecordsChannel(dataChannels),
    cliTerminalRelayChannel(dataChannels, allowTerminalWrites),
    filesChannelRegistration(filesChannels),
    conversationsChannelRegistration(conversationsChannels),
    ...(options.extraStreamChannels ?? []),
  ];
  const streamRoutes = streamChannels.map(({ route }) => route);
  const channelAcceptor = createChannelAcceptor({
    environmentId,
    access,
    signal: shutdown.signal,
    readKeys: () =>
      readEnvironmentChannelKeys({ directory: stateDirectory, identity, environmentId }),
    dispatch: (request, response, caller) =>
      http.trackChannel(http.dispatchApi(request, response, caller)),
    upgradeLimit: (path) => channelUpgradeLimit(path, streamChannels),
    upgrade: (path, stream, caller) =>
      http.trackChannel(handleChannelUpgrade(path, stream, caller, streamChannels, { watchCore })),
  });
  const acceptLocalChannel = createLocalChannelAcceptor({
    signal: shutdown.signal,
    dispatch: (request, response, caller) =>
      http.trackChannel(http.dispatchApi(request, response, caller)),
    upgradeLimit: (path) => channelUpgradeLimit(path, streamChannels),
    upgrade: (path, stream, caller) =>
      http.trackChannel(handleChannelUpgrade(path, stream, caller, streamChannels, { watchCore })),
  });
  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, serve);
  const streamRefusal = (upgrade: IncomingMessage) =>
    loopbackRefusal(
      // Validate Upgrade Origin as non-GET so cross-site pages cannot open a channel using local cookies.
      { method: "UPGRADE", host: upgrade.headers.host, origin: upgrade.headers.origin },
      deps.local.port,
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
      const caller = http.localOwnerCaller(request.headers.cookie);
      if (!caller) return refuseUpgrade(socket, 403, "local_owner_required");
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
      api: { watchCore },
      delegate: streamsSupervisor?.forward,
      refusal: streamRefusal,
      caller: localCaller,
    }).catch(() => socket.destroy());
  });

  return {
    http,
    server,
    streamRoutes,
    localOwner: http.localOwner,
    accountLink: http.accountLink,
    acceptChannel: (carrier, signal) => channelAcceptor.accept(carrier, signal),
    async openLocalChannel(cookie, carrier) {
      const caller = http.localOwnerCaller(cookie);
      if (!caller) {
        carrier.close();
        return;
      }
      await acceptLocalChannel(carrier, caller);
    },
    closeChannels: () => channelAcceptor.closeChannels(),
    pageOrigins: http.pageOrigins,
    localCaller,
    origin: deps.local.origin,
    port: deps.local.port,
  };
}
