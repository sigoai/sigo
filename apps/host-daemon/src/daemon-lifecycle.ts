import type { Server } from "node:http";

import type { LocalOwnerAuth } from "@sigo/access/server";
import type { HostDaemonDiagnostics } from "@sigo/environment/contract";
import type { HostDaemonHolder } from "@sigo/environment/contract";
import { reportCores } from "@sigo/environment/server";
import type { CoreSessions } from "@sigo/environment/server";
import type { CoreSource } from "@sigo/environment/server";
import type { InboxMarks, Notifications } from "@sigo/notifications/server";
import { readTerminalTail } from "@sigo/terminals/server";
import type { AgentProjection } from "@sigo/terminals/server";
import type { TerminalControl } from "@sigo/terminals/server";
import type { HandoffTracker } from "@sigo/terminals/server";
import type { ScratchTerminals } from "@sigo/terminals/server";

import type { AccessAuthority } from "./access-authority.ts";
import type { AccessSupervisor } from "./access-supervisor.ts";
import { signEnvironmentMessage } from "./bot-runtime.ts";
import { botRuntimeNeededAtBoot } from "./bot-state.ts";
import { createCloudReporter, type CloudReporter } from "./cloud-reporter.ts";
import type { ConversationsChannels } from "./conversations-channel.ts";
import type { HostDaemonOptions } from "./daemon-contract.ts";
import { backgroundFailed, listenLoopback } from "./daemon-contract.ts";
import type { DaemonHttp } from "./daemon-http.ts";
import type { NativeOperations } from "./daemon-native-operations.ts";
import type { DaemonProtocol } from "./daemon-protocol.ts";
import type { FilesChannels } from "./files-channel.ts";
import { startProtocolSocket } from "./protocol-socket.ts";
import type { TerminalDataChannels } from "./terminal-data-channel.ts";
import type { TerminalReruns } from "./terminal-rerun.ts";

export interface DaemonLifecycleOptions {
  readonly options: HostDaemonOptions;
  readonly environmentId: string;
  readonly stateDirectory: string;
  readonly shutdown: AbortController;
  readonly log: (message: string) => void;
  readonly access: AccessAuthority;
  readonly accessSupervisor: AccessSupervisor | undefined;
  readonly relaySupervisor: import("./relay-supervisor.ts").RelaySupervisor | undefined;
  readonly runtimeSupervisor: import("./runtime-supervisor.ts").RuntimeSupervisor | undefined;
  readonly streamsSupervisor: import("./streams-supervisor.ts").StreamsSupervisor | undefined;
  readonly coreSessions: CoreSessions;
  readonly agents: AgentProjection;
  readonly marks: InboxMarks;
  readonly handoff: HandoffTracker;
  readonly notifications: Notifications;
  readonly inbox: Parameters<Notifications["run"]>[0];
  readonly terminalControl: TerminalControl;
  readonly reruns: TerminalReruns;
  readonly scratches: ScratchTerminals;
  readonly botPush: { readonly source: Parameters<Notifications["run"]>[2]["bots"] };
  readonly dataChannels: TerminalDataChannels;
  readonly filesChannels: FilesChannels;
  readonly conversationsChannels: ConversationsChannels;
  readonly localAccess: { close(): void } | undefined;
  readonly localOwner: LocalOwnerAuth;
  readonly http: DaemonHttp;
  readonly server: Server;
  readonly abortCoreStreams: () => void;
  readonly isDesktopAway: () => boolean | undefined;
  readonly closeRepositories: () => void;
  readonly getBotRuntime: () => import("./bot-runtime.ts").BotRuntime | undefined;
  readonly getLivePreview: () => { close(): void } | undefined;
  readonly getBotRuntimeLoops: () => Promise<unknown>[];
  readonly getPendingLoads: () => Promise<unknown>[];
  readonly loadBotRuntime: () => Promise<unknown>;
  readonly lazyBotRuntime: boolean;
  readonly identity: Awaited<
    ReturnType<typeof import("@sigo/environment/server").loadRelayIdentity>
  >;
  readonly serviceOrigin: () => URL | undefined;
  readonly protocol: DaemonProtocol["protocol"];
  readonly holder: HostDaemonHolder;
  readonly releaseLock: () => void;
  readonly local: { port: number; origin: URL };
  readonly coreSource: (readOnly?: boolean) => Promise<CoreSource>;
  readonly readDiagnostics: () => Promise<HostDaemonDiagnostics>;
  readonly native: Pick<
    NativeOperations,
    "ownerDevice" | "nativeRemoteComputer" | "ownerAttach" | "terminalWrite"
  > &
    Pick<DaemonProtocol, "ownerWorkbench">;
  readonly getAgentCommand: () => NonNullable<
    import("./protocol-socket.ts").NativeProcedures["agentCommand"]
  >;
}

/** Background loops, cloud reporting, listener startup, and the shutdown sequence. */
export interface DaemonLifecycle {
  readonly cloudReporter: CloudReporter | undefined;
  readonly closed: Promise<void>;
  stop(options?: { readonly drainMs?: number | undefined }): Promise<void>;
  readonly local: { port: number; origin: URL };
  readonly credential: ReturnType<LocalOwnerAuth["publish"]>;
  computeNextScheduledWakeAt(): number | null;
  readCoreDiagnostics(): Promise<HostDaemonDiagnostics["core"]>;
}

export async function createDaemonLifecycle(
  deps: DaemonLifecycleOptions,
): Promise<DaemonLifecycle> {
  function computeNextScheduledWakeAt(): number | null {
    const supervisor = deps.runtimeSupervisor;
    if (supervisor) return supervisor.nextWakeAt();
    const runtime = deps.getBotRuntime();
    if (!runtime) return null;
    const candidates = [
      runtime.botBrainEngine.getWakeState().nextWakeAt,
      runtime.routines.getNextScheduledWakeAt(),
      runtime.modelAccess.getNextWakeAt(),
    ].filter((value): value is number => typeof value === "number" && Number.isFinite(value));
    return candidates.length > 0 ? Math.min(...candidates) : null;
  }

  const cloudReporterEnabled =
    deps.options.cloudReporter?.enabled ?? process.env["SIGO_CLOUD_ENVIRONMENT"] === "1";
  const cloudReporter: CloudReporter | undefined = cloudReporterEnabled
    ? createCloudReporter({
        environmentId: deps.environmentId,
        serviceOrigin: deps.serviceOrigin,
        signEnvironmentMessage: (message) =>
          signEnvironmentMessage(deps.identity.signingKey, message),
        getNextScheduledWakeAt: computeNextScheduledWakeAt,
        onQuotaExhausted: async () => {
          await (
            deps.runtimeSupervisor?.publishSnapshots() ??
            deps.getBotRuntime()?.botSnapshots.publishAllNow()
          )?.catch(() => undefined);
          await deps.options.cloudReporter?.onQuotaExhausted?.();
        },
        ...(deps.options.cloudReporter?.intervalMs !== undefined && {
          intervalMs: deps.options.cloudReporter.intervalMs,
        }),
        ...(deps.options.cloudReporter?.fetchFn !== undefined && {
          fetchFn: deps.options.cloudReporter.fetchFn,
        }),
        ...(deps.options.cloudReporter?.now !== undefined && {
          now: deps.options.cloudReporter.now,
        }),
      })
    : undefined;

  const projecting = deps.agents
    .run(deps.shutdown.signal)
    .catch((error: unknown) => backgroundFailed("Agent projection", error));
  const reportingCloud = cloudReporter?.start(deps.shutdown.signal) ?? Promise.resolve();
  const marking = deps.marks
    .run(deps.agents, deps.shutdown.signal)
    .catch((error: unknown) => backgroundFailed("Inbox marks loop", error));
  let notifying: Promise<void> | undefined;
  let stopProtocolSocket: (() => Promise<void>) | undefined;
  let replica: { stop(): Promise<void> } | undefined;
  const closed = new Promise<void>((resolve) => deps.server.once("close", resolve)).then(
    async () => {
      for (const stopped of await Promise.allSettled([
        stopProtocolSocket?.(),
        replica?.stop(),
        deps.relaySupervisor?.stop(),
        deps.runtimeSupervisor?.stop(),
      ])) {
        if (stopped.status === "rejected") backgroundFailed("Host daemon shutdown", stopped.reason);
      }
      // In-flight API calls may still inspect Access sessions after the socket closes.
      await Promise.allSettled([
        ...deps.http.pendingApis(),
        notifying,
        marking,
        projecting,
        reportingCloud,
        ...deps.getPendingLoads(),
      ]);
      await Promise.allSettled(deps.getBotRuntimeLoops());
      await deps.getBotRuntime()?.close();
      deps.getLivePreview()?.close();
      await cloudReporter?.reportHibernateNow().catch(() => false);
      deps.notifications.close();
      deps.marks.close();
      deps.handoff.close();
      deps.closeRepositories();
      await deps.accessSupervisor?.stop();
      deps.localAccess?.close();
      deps.localOwner.close();
      deps.releaseLock();
    },
  );

  let stopping: Promise<void> | undefined;

  function stop(stopOptions?: { readonly drainMs?: number | undefined }) {
    if (stopping) return stopping;
    stopping = (async () => {
      const drainMs = stopOptions?.drainMs;
      if (drainMs !== undefined && drainMs > 0 && !deps.shutdown.signal.aborted) {
        if (deps.runtimeSupervisor) {
          await deps.runtimeSupervisor.drain(drainMs).catch(() => undefined);
        } else {
          await deps
            .getBotRuntime()
            ?.bots.drainForUpgrade(drainMs)
            .catch(() => undefined);
        }
      }
      if (!deps.shutdown.signal.aborted) {
        deps.shutdown.abort();
        // Do not wait for core replies: immediately abort active Observe, document I/O, and managed core sessions so storage and lock release on time.
        deps.abortCoreStreams();
        // Upgraded connections are outside the HTTP server's closeAllConnections; close them explicitly.
        deps.dataChannels.closeAll("shutdown");
        deps.filesChannels.closeAll("shutdown");
        deps.conversationsChannels.closeAll("shutdown");
        deps.coreSessions.close();
        deps.server.close();
        deps.server.closeAllConnections();
      }
      await closed;
    })();
    return stopping;
  }

  try {
    await deps.accessSupervisor?.start();
    notifying = deps.notifications
      .run(
        deps.inbox,
        () => deps.access.trustedDeviceIds(),
        {
          viewing: (reference) => deps.terminalControl.isObservedByDevice(reference),
          away: () => deps.isDesktopAway() !== false,
          tail: (reference, lines, signal) =>
            readTerminalTail(deps.coreSessions, deps.environmentId, reference, lines, signal),
          bots: deps.botPush.source,
        },
        deps.shutdown.signal,
      )
      .catch((error: unknown) => backgroundFailed("Push notifications", error));
    deps.local.port = await listenLoopback(deps.server, deps.options.port);
    deps.local.origin = new URL(`http://127.0.0.1:${deps.local.port}`);
    if (deps.runtimeSupervisor) await deps.runtimeSupervisor.start();
    else if (!deps.lazyBotRuntime) await deps.loadBotRuntime();
    if (deps.options.startReplica) {
      try {
        replica = await deps.options.startReplica(deps.stateDirectory);
        if (replica && deps.shutdown.signal.aborted) {
          await replica.stop().catch(() => undefined);
          replica = undefined;
        }
      } catch (error: unknown) {
        deps.log(
          `Workspace replica failed to start; Workspace sync is unavailable: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    // The native CLI Unix domain socket endpoint is POSIX-only; Windows Desktop uses loopback HTTP and MessagePort.
    if (!deps.streamsSupervisor && typeof process.getuid === "function")
      stopProtocolSocket = await startProtocolSocket(
        deps.stateDirectory,
        deps.protocol,
        deps.holder,
        {
          diagnostics: deps.readDiagnostics,
          ownerDevice: deps.native.ownerDevice,
          remoteComputer: deps.native.nativeRemoteComputer,
          ownerWorkbench: deps.native.ownerWorkbench,
          ownerAttach: deps.native.ownerAttach,
          terminalWrite: deps.native.terminalWrite,
          agentCommand: deps.getAgentCommand(),
        },
      );
  } catch (error) {
    await stop().catch(() => undefined);
    throw error;
  }
  const credential = deps.localOwner.publish(deps.local.origin);
  deps.log(`Listening at ${deps.local.origin.origin}`);
  if (
    !deps.runtimeSupervisor &&
    deps.lazyBotRuntime &&
    botRuntimeNeededAtBoot(deps.stateDirectory)
  ) {
    // An earlier run left an enabled Bot or Routine that must run: build it now, after the first screen is served.
    void deps.loadBotRuntime().catch((error: unknown) => backgroundFailed("Bot runtime", error));
  }

  async function readCoreDiagnostics(): Promise<HostDaemonDiagnostics["core"]> {
    const signal = AbortSignal.timeout(900);
    try {
      const source = await deps.coreSource(true);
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

  return {
    cloudReporter,
    closed,
    stop,
    credential,
    local: deps.local,
    computeNextScheduledWakeAt,
    readCoreDiagnostics,
  };
}
