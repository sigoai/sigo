import type { CoreSessions } from "@sigo/environment/server";
import { subscriptionKeyForCli } from "@sigo/model-access/contract";

import { createAgentLimitsReader } from "./agent-limits.ts";
import type { deferredBotPushSource } from "./bot-push-alerts.ts";
import type { BotRuntime } from "./bot-runtime.ts";
import { createBotRuntime } from "./bot-runtime.ts";
import type { HostDaemonOptions } from "./daemon-contract.ts";
import { createLocalLoginShell, localHostRuntimes } from "./host-login-shell.ts";
import type { LazySubsystem } from "./http.ts";
import type { LazySubsystem as LazySubsystemName } from "./http.ts";
import { createLivePreviewBroker, type LivePreviewBroker } from "./live-preview.ts";
import { findBotsUsingSubscription } from "./model-access-runtime.ts";

export interface DaemonSubsystemLoaderOptions {
  readonly options: HostDaemonOptions;
  readonly environmentId: string;
  readonly stateDirectory: string;
  readonly coreSessions: CoreSessions;
  readonly sharedProjection: NonNullable<CoreSessions["projection"]>;
  readonly identity: Awaited<
    ReturnType<typeof import("@sigo/environment/server").loadRelayIdentity>
  >;
  readonly serviceOrigin: () => URL | undefined;
  readonly shutdown: AbortSignal;
  readonly botPush: ReturnType<typeof deferredBotPushSource>;
  readonly getRuntimeSupervisor: () =>
    | {
        exhausted(key: string): { exhaustedAt: number; resetsAt: number | null } | undefined;
        reportQuota(key: string, resetsAt: number | null): void;
      }
    | undefined;
  readonly getRelaySend: () => ((frame: string) => void) | undefined;
}

/** Lazily built Bot runtime and Live Preview listener (ADR-0049 decision 8). */
export interface DaemonSubsystemLoaders {
  loadBotRuntime(): Promise<BotRuntime>;
  loadedBotRuntime(): BotRuntime;
  getBotRuntime(): BotRuntime | undefined;
  loadLivePreview(): Promise<LivePreviewBroker>;
  loadedLivePreview(): LivePreviewBroker;
  getLivePreview(): LivePreviewBroker | undefined;
  loadSubsystems(needs: readonly LazySubsystemName[]): Promise<void>;
  readonly agentLimits: ReturnType<typeof import("./agent-limits.ts").createAgentLimitsReader>;
  readonly hostRuntimes: ReturnType<typeof import("./host-login-shell.ts").localHostRuntimes>;
  readonly botRuntimeLoops: () => Promise<unknown>[];
  getPendingLoads(): Promise<unknown>[];
}

export function createDaemonSubsystemLoaders(
  deps: DaemonSubsystemLoaderOptions,
): DaemonSubsystemLoaders {
  const {
    options,
    environmentId,
    coreSessions,
    sharedProjection,
    identity,
    serviceOrigin,
    botPush,
  } = deps;
  const shutdown = { signal: deps.shutdown };

  let botRuntime: BotRuntime | undefined;
  let botRuntimeLoading: Promise<BotRuntime> | undefined;
  let botRuntimeLoops: Promise<unknown>[] = [];
  /** Relay `sendFrame` once Relay is ready, replayed to a Bot runtime built later. */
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
      const relaySend = deps.getRelaySend();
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
        const supervisor = deps.getRuntimeSupervisor();
        if (supervisor) return supervisor.exhausted(key);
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
        const supervisor = deps.getRuntimeSupervisor();
        if (supervisor) {
          supervisor.reportQuota(subscriptionKeyForCli(agent), resetsAt);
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

  return {
    loadBotRuntime,
    loadedBotRuntime,
    getBotRuntime: () => botRuntime,
    loadLivePreview,
    loadedLivePreview,
    getLivePreview: () => livePreview,
    loadSubsystems,
    agentLimits,
    hostRuntimes,
    botRuntimeLoops: () => botRuntimeLoops,
    getPendingLoads() {
      const pending: Promise<unknown>[] = [];
      if (botRuntimeLoading) pending.push(botRuntimeLoading);
      if (livePreviewLoading) pending.push(livePreviewLoading);
      return pending;
    },
  };
}
