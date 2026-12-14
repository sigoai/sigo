import type { IncomingMessage, ServerResponse } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

import type { PreviewProxyRequest, PreviewProxyResponse } from "@sigo/cloud-environments/contract";
import type { BotPushSource } from "@sigo/notifications/server";

import type { AccessSupervisor } from "./access-supervisor.ts";
import type { ApiCaller, ApiOptions } from "./api-context.ts";
import type { BotScopeRoute } from "./bot-route-auth.ts";
import type { ApiRequest, ApiResponse } from "./http-io.ts";
import type { RelaySupervisor } from "./relay-supervisor.ts";
import { createRuntimeForwarding } from "./runtime-forwarding.ts";
import { createRuntimeDemandControl } from "./runtime-supervisor-demand.ts";
import { drainRuntimeWorker } from "./runtime-supervisor-drain.ts";
import type { RuntimeSupervisorState } from "./runtime-supervisor-state.ts";
import { createRuntimeWorkerPool } from "./runtime-supervisor-worker-pool.ts";
import { rollForwardWorkers, type RuntimeWorkerHandle } from "./runtime-upgrade.ts";
import { createRuntimeWakeScheduler } from "./runtime-wake-scheduler.ts";
import {
  runtimePreviewReplySchema,
  runtimeSnapshotReplySchema,
  type RuntimeDrainResult,
} from "./runtime-worker-contract.ts";
import type { StreamsSupervisor } from "./streams-supervisor.ts";
import { prepareWorker } from "./worker-process.ts";
import { requestWorkerJson, type WorkerConfig } from "./worker-transport.ts";
import { createReplicaSupervisor } from "./workspace-replica-supervisor.ts";

const DEFAULT_RUNTIME_IDLE_TIMEOUT_MS = 15_000;

export interface RuntimeSupervisorOptions {
  readonly executable: string;
  readonly replica?: boolean;
  readonly currentExecutable?: () => Promise<string | undefined>;
  readonly watchCurrent?: boolean;
  readonly idleTimeoutMs?: number;
  readonly now?: () => number;
  readonly spawnWorker?: typeof prepareWorker;
}

export interface RuntimeSupervisor {
  readonly pushSource: BotPushSource;
  nextWakeAt(): number | null;
  exhausted(
    subscriptionKey: string,
  ): { readonly exhaustedAt: number; readonly resetsAt: number | null } | undefined;
  reportQuota(subscriptionKey: string, resetsAt: number | null): void;
  publishSnapshots(): Promise<{
    readonly published: boolean;
    readonly presenceSeq: number | null;
    readonly botsPublished: number;
  }>;
  onCoreChanged(): void;
  onRelayReady(send: (frame: string) => void): void;
  onRelayFrame(frame: string): void;
  relayPreview(request: PreviewProxyRequest): Promise<PreviewProxyResponse>;
  previewHttp(request: IncomingMessage, response: ServerResponse): Promise<void>;
  serveRoute(
    request: ApiRequest,
    response: ApiResponse,
    route: BotScopeRoute,
    caller: ApiCaller,
    api: Pick<ApiOptions, "access" | "origin" | "watchCore">,
  ): Promise<void>;
  start(): Promise<void>;
  upgrade(): Promise<void>;
  drain(timeoutMs?: number): Promise<RuntimeDrainResult>;
  stop(): Promise<void>;
}

export function createRuntimeSupervisor(
  options: RuntimeSupervisorOptions,
  config: WorkerConfig,
  log: (message: string) => void,
  streams?: StreamsSupervisor,
  access?: Pick<AccessSupervisor, "prepareUpgrade">,
  relay?: Pick<RelaySupervisor, "start" | "prepare">,
): RuntimeSupervisor {
  const shutdown = new AbortController();
  const clock = options.now ?? (() => Date.now());
  const idleTimeoutMs = Math.max(50, options.idleTimeoutMs ?? DEFAULT_RUNTIME_IDLE_TIMEOUT_MS);
  const spawn = options.spawnWorker ?? prepareWorker;

  let pendingUpgrade: Promise<void> | undefined;
  let watch: NodeJS.Timeout | undefined;

  const timers = createRuntimeWakeScheduler({
    now: clock,
    onWakeDue: () => {
      void enqueue(async () => {
        const current = state.active;
        if (current && !current.process.signal.aborted && !state.quiescing) {
          await requestWorkerJson(current.process.path, "/tick").catch(() => undefined);
          demand.syncTimers();
          return;
        }
        await demand.reconcileDemandLocked();
      }).catch(() => undefined);
    },
    onIdleDue: () => {
      void enqueue(() => demand.tryIdleExit()).catch(() => undefined);
    },
  });

  const state: RuntimeSupervisorState = {
    shutdown,
    clock,
    log,
    timers,
    pendingRelayFrames: [],
    pendingQuotaReports: new Map<string, number | null>(),
    expectedExits: new WeakSet<RuntimeWorkerHandle>(),
    pushListeners: new Set<() => void>(),
    active: undefined,
    cutover: undefined,
    quiescing: undefined,
    executable: options.executable,
    lastStorage: undefined,
    rejectedExecutable: undefined,
    relaySend: undefined,
    hasResetConditionBaselines: false,
    inFlightRequests: 0,
    lastKnownNextWakeAt: null,
    alerts: [],
    activity: { running: 0, waiting: 0 },
    cachedExhausted: [],
    runtimeState: undefined,
    operations: Promise.resolve(),
  };

  function enqueue(operation: () => Promise<void>): Promise<void> {
    const running = state.operations.then(() => {
      shutdown.signal.throwIfAborted();
      return operation();
    });
    state.operations = running.catch(() => undefined);
    return running;
  }

  const pool = createRuntimeWorkerPool({
    state,
    config,
    spawn,
    hooks: {
      enqueue: (operation) => enqueue(operation),
      syncTimers: () => demand.syncTimers(),
      wakeBackground: () => wakeBackground(),
      inspectDemand: () => demand.inspectDemand(),
    },
  });

  const demand = createRuntimeDemandControl({
    state,
    config,
    pool,
    idleTimeoutMs,
    hooks: {
      enqueue: (operation) => enqueue(operation),
      wakeBackground: () => wakeBackground(),
    },
  });

  const replica = options.replica
    ? createReplicaSupervisor({
        config,
        signal: shutdown.signal,
        log,
        onExit(process) {
          void enqueue(async () => {
            await process.stop();
            while (!shutdown.signal.aborted) {
              if (replica?.current) return;
              await delay(250, undefined, { signal: shutdown.signal });
              try {
                await startReplica(state.executable);
                return;
              } catch {
                // Retry replica worker startup after transient spawn or activation failure.
                log("Replica worker restart failed; retrying.");
                await delay(750, undefined, { signal: shutdown.signal });
              }
            }
          }).catch(() => undefined);
        },
      })
    : undefined;

  async function startReplica(file: string) {
    if (!replica) return;
    const candidate = await replica.prepare(file);
    try {
      await candidate.activate();
      replica.publish(candidate);
    } catch (error) {
      await candidate.stop();
      throw error;
    }
  }

  async function rollForward() {
    if (!streams || !access || !relay) return;
    const target = await options.currentExecutable?.();
    if (!target || target === state.executable || target === state.rejectedExecutable) return;
    const previous = state.active;
    if (previous) state.expectedExits.add(previous);
    await rollForwardWorkers({
      target,
      previous,
      lastStorage: state.lastStorage,
      currentExecutable: async () => options.currentExecutable?.(),
      prepareRuntime: pool.prepare,
      activateRuntime: pool.activateHandle,
      publishRuntime: pool.publish,
      detachActiveRuntime: () => {
        state.active = undefined;
        state.runtimeState = undefined;
        timers.cancelIdle();
      },
      startRuntimeFallback: async () => {
        await pool.startWorker(state.executable);
      },
      markExecutablePromoted: (promotedExecutable, storage) => {
        state.executable = promotedExecutable;
        state.lastStorage = storage;
      },
      markExecutableRejected: (rejected) => {
        state.rejectedExecutable = rejected;
      },
      clearRejectedExecutable: () => {
        state.rejectedExecutable = undefined;
      },
      setCutover: (nextCutover) => {
        state.cutover = nextCutover;
      },
      streams,
      access,
      relay,
      replica,
      log,
    });
    demand.syncTimers();
  }

  const forwarding = createRuntimeForwarding({
    shutdown: shutdown.signal,
    cutover: () => state.cutover,
    target: async (signal) => {
      const current = await demand.ensureActive(signal);
      return { path: current.process.path, signal: current.process.signal };
    },
    requestStarted: () => {
      state.inFlightRequests += 1;
      timers.cancelIdle();
    },
    requestFinished: () => {
      state.inFlightRequests = Math.max(0, state.inFlightRequests - 1);
      demand.syncTimers();
    },
    log,
  });

  function upgrade() {
    pendingUpgrade ??= enqueue(rollForward).finally(() => {
      pendingUpgrade = undefined;
    });
    return pendingUpgrade;
  }

  function wakeBackground() {
    void enqueue(() => demand.reconcileDemandLocked()).catch(() => undefined);
  }

  return {
    pushSource: {
      listAlerts: () => state.alerts,
      liveActivity: () => state.activity,
      subscribe(listener) {
        state.pushListeners.add(listener);
        return () => {
          state.pushListeners.delete(listener);
        };
      },
    },
    nextWakeAt() {
      if (state.active && state.runtimeState) return state.runtimeState.nextWakeAt;
      return demand.inspectDemand().nextWakeAt;
    },
    exhausted(subscriptionKey) {
      const windows =
        state.active && state.runtimeState
          ? state.runtimeState.exhausted
          : demand.inspectDemand().exhaustedQuotaWindows.length > 0
            ? demand.inspectDemand().exhaustedQuotaWindows
            : state.cachedExhausted;
      const window = windows.find((entry) => entry.subscriptionKey === subscriptionKey);
      if (!window) return undefined;
      return {
        exhaustedAt: window.exhaustedAt ?? clock(),
        resetsAt: window.probeCount === 0 ? window.resetsAt : null,
      };
    },
    reportQuota(subscriptionKey, resetsAt) {
      if (shutdown.signal.aborted) return;
      state.pendingQuotaReports.set(subscriptionKey, resetsAt);
      timers.cancelIdle();
      const current = state.active;
      if (current && !current.process.signal.aborted && !state.quiescing && !state.cutover) {
        void pool.flushPendingQuotaReports(current);
        return;
      }
      wakeBackground();
    },
    publishSnapshots: () =>
      demand.withDemand(async (current) =>
        runtimeSnapshotReplySchema.parse(
          await requestWorkerJson(current.process.path, "/publish-snapshots"),
        ),
      ),
    onCoreChanged: () => pool.notifyIfActive("/core-changed"),
    onRelayReady(send) {
      state.relaySend = send;
      if (state.active && !state.quiescing) {
        pool.notifyIfActive("/relay-ready");
        return;
      }
      if (state.quiescing) {
        void enqueue(async () => {
          const current = state.active;
          if (current && !current.process.signal.aborted) {
            await requestWorkerJson(current.process.path, "/relay-ready").catch(() => undefined);
            return;
          }
          const pending = demand.inspectDemand();
          if (
            pending.hasWebhookEndpoints ||
            pending.hasUnregisteredWebhookRoutes ||
            pending.wakeNow
          ) {
            await demand.ensureActiveLocked();
            return;
          }
          demand.syncTimers();
        }).catch(() => undefined);
        return;
      }
      const pending = demand.inspectDemand();
      if (pending.hasWebhookEndpoints || pending.hasUnregisteredWebhookRoutes || pending.wakeNow) {
        void enqueue(() => demand.ensureActiveLocked().then(() => undefined)).catch(
          () => undefined,
        );
        return;
      }
      demand.syncTimers();
    },
    onRelayFrame(frame) {
      timers.cancelIdle();
      const current = state.active;
      if (current && !current.process.signal.aborted && !state.quiescing && !state.cutover) {
        void requestWorkerJson(current.process.path, "/relay-frame", { frame }).catch(() => {
          pool.queueRelayFrame(frame);
          wakeBackground();
        });
        return;
      }
      pool.queueRelayFrame(frame);
      wakeBackground();
    },
    relayPreview: (request) =>
      demand.withDemand(async (current) =>
        runtimePreviewReplySchema.parse(
          await requestWorkerJson(current.process.path, "/preview-relay", request),
        ),
      ),
    previewHttp: (request, response) =>
      forwarding.forward("/preview-http", response, {
        url: request.url,
        method: request.method,
      }),
    serveRoute: (request, response, route, caller, api) =>
      forwarding.serveRoute(request, response, route, caller, api),
    async start() {
      await enqueue(async () => {
        await streams?.start(state.executable);
        await startReplica(state.executable);
        await relay?.start();
        await demand.reconcileDemandLocked();
      });
      if (options.watchCurrent) {
        await upgrade();
        watch = setInterval(() => void upgrade().catch(() => undefined), 1_000);
        watch.unref();
      }
    },
    upgrade,
    async drain(timeoutMs) {
      let result: RuntimeDrainResult = {
        drained: true,
        timedOut: false,
        interruptedTurns: 0,
        uncertainActionCount: 0,
      };
      await enqueue(async () => {
        result = await drainRuntimeWorker(state, timeoutMs);
      });
      return result;
    },
    async stop() {
      shutdown.abort();
      clearInterval(watch);
      timers.dispose();
      await state.operations;
      if (state.active) state.expectedExits.add(state.active);
      await Promise.all([state.active?.process.stop(), streams?.stop(), replica?.stop()]);
    },
  };
}
