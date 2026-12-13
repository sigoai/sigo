import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";

import type { PreviewProxyRequest, PreviewProxyResponse } from "@sigo/cloud-environments/contract";
import type { BotPushSource } from "@sigo/notifications/server";

import type { AccessSupervisor } from "./access-supervisor.ts";
import type { ApiCaller, ApiOptions } from "./api-context.ts";
import { authorizeBotRoute, type BotScopeRoute } from "./bot-route-auth.ts";
import { inspectBotRuntimeDemand, minWake } from "./bot-state.ts";
import { reject } from "./http-io.ts";
import type { RelaySupervisor } from "./relay-supervisor.ts";
import { rollForwardWorkers, type RuntimeWorkerHandle } from "./runtime-upgrade.ts";
import { createRuntimeWakeScheduler } from "./runtime-wake-scheduler.ts";
import {
  runtimeEventSchema,
  runtimeIdleCheckReplySchema,
  runtimePreviewReplySchema,
  runtimeSnapshotReplySchema,
  type RuntimeQuotaWindow,
} from "./runtime-worker-contract.ts";
import type { StreamsSupervisor } from "./streams-supervisor.ts";
import { MAX_WORKBENCH_BODY_BYTES } from "./workbench.ts";
import { prepareWorker } from "./worker-process.ts";
import { requestWorkerJson, workerRequest, type WorkerConfig } from "./worker-transport.ts";
import { createReplicaSupervisor } from "./workspace-replica-supervisor.ts";

const DEFAULT_RUNTIME_IDLE_TIMEOUT_MS = 15_000;
const MAX_PENDING_RELAY_FRAMES = 256;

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
    request: IncomingMessage,
    response: ServerResponse,
    route: BotScopeRoute,
    caller: ApiCaller,
    api: Pick<ApiOptions, "access" | "origin" | "watchCore">,
  ): Promise<void>;
  start(): Promise<void>;
  upgrade(): Promise<void>;
  stop(): Promise<void>;
}

function waitForPromise<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, rejectPromise) => {
    const onAbort = () => rejectPromise(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    void promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        rejectPromise(error);
      },
    );
  });
}

export function createRuntimeSupervisor(
  options: RuntimeSupervisorOptions,
  config: WorkerConfig,
  log: (message: string) => void,
  streams: StreamsSupervisor,
  access: Pick<AccessSupervisor, "prepareUpgrade">,
  relay: Pick<RelaySupervisor, "start" | "prepare">,
): RuntimeSupervisor {
  const shutdown = new AbortController();
  const clock = options.now ?? (() => Date.now());
  const idleTimeoutMs = Math.max(50, options.idleTimeoutMs ?? DEFAULT_RUNTIME_IDLE_TIMEOUT_MS);
  const spawn = options.spawnWorker ?? prepareWorker;

  let active: RuntimeWorkerHandle | undefined;
  let cutover: Promise<void> | undefined;
  let quiescing: Promise<void> | undefined;
  let executable = options.executable;
  let lastStorage: string | undefined;
  let operations = Promise.resolve();
  let rejectedExecutable: string | undefined;
  let pendingUpgrade: Promise<void> | undefined;
  let watch: NodeJS.Timeout | undefined;
  let relaySend: ((frame: string) => void) | undefined;
  let hasResetConditionBaselines = false;
  let inFlightRequests = 0;
  let lastKnownNextWakeAt: number | null = null;
  let alerts: ReturnType<BotPushSource["listAlerts"]> = [];
  let activity: ReturnType<BotPushSource["liveActivity"]> = { running: 0, waiting: 0 };
  let cachedExhausted: readonly RuntimeQuotaWindow[] = [];
  let runtimeState:
    | Extract<ReturnType<typeof runtimeEventSchema.parse>, { type: "state" }>
    | undefined;
  const pendingRelayFrames: string[] = [];
  const pendingQuotaReports = new Map<string, number | null>();
  const expectedExits = new WeakSet<RuntimeWorkerHandle>();
  const pushListeners = new Set<() => void>();

  function enqueue(operation: () => Promise<void>): Promise<void> {
    const running = operations.then(() => {
      shutdown.signal.throwIfAborted();
      return operation();
    });
    operations = running.catch(() => undefined);
    return running;
  }

  const timers = createRuntimeWakeScheduler({
    now: clock,
    onWakeDue: () => {
      void enqueue(async () => {
        if (active && !active.process.signal.aborted && !quiescing) {
          await requestWorkerJson(active.process.path, "/tick").catch(() => undefined);
          syncTimers();
          return;
        }
        await reconcileDemandLocked();
      }).catch(() => undefined);
    },
    onIdleDue: () => {
      void enqueue(tryIdleExit).catch(() => undefined);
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
                await startReplica(executable);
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

  function inspectDemand() {
    const nowMs = clock();
    const demand = inspectBotRuntimeDemand(config.stateDirectory, {
      now: nowMs,
      relayReady: relaySend !== undefined,
    });
    if (!active) {
      cachedExhausted = demand.exhaustedQuotaWindows;
    }
    const memoryDue = lastKnownNextWakeAt !== null && lastKnownNextWakeAt <= nowMs;
    const futureMemoryWake =
      lastKnownNextWakeAt !== null && lastKnownNextWakeAt > nowMs ? lastKnownNextWakeAt : null;
    return {
      ...demand,
      wakeNow: demand.wakeNow || memoryDue,
      nextWakeAt: minWake(demand.nextWakeAt, futureMemoryWake),
    };
  }

  function syncTimers() {
    if (shutdown.signal.aborted) return;
    if (active && !active.process.signal.aborted && !quiescing && !cutover) {
      const canIdle =
        inFlightRequests === 0 &&
        pendingRelayFrames.length === 0 &&
        pendingQuotaReports.size === 0 &&
        runtimeState !== undefined &&
        !runtimeState.busy;
      if (canIdle) timers.scheduleIdle(idleTimeoutMs);
      else timers.cancelIdle();
      timers.scheduleWake(runtimeState?.nextWakeAt ?? null);
      return;
    }
    timers.cancelIdle();
    if (!quiescing && !cutover) {
      const demand = inspectDemand();
      timers.scheduleWake(demand.nextWakeAt);
    }
  }

  function notifyIfActive(path: string, body?: unknown) {
    const current = active?.process;
    if (!current || current.signal.aborted || quiescing) return;
    void requestWorkerJson(current.path, path, body).catch(() => undefined);
  }

  function queueRelayFrame(frame: string) {
    if (pendingRelayFrames.length >= MAX_PENDING_RELAY_FRAMES) {
      pendingRelayFrames.shift();
    }
    pendingRelayFrames.push(frame);
  }

  async function flushPendingRelayFrames(target: RuntimeWorkerHandle) {
    inFlightRequests += 1;
    timers.cancelIdle();
    try {
      while (pendingRelayFrames.length > 0) {
        if (active !== target || quiescing || shutdown.signal.aborted) break;
        const frame = pendingRelayFrames.shift();
        if (frame === undefined) break;
        try {
          await requestWorkerJson(target.process.path, "/relay-frame", { frame });
        } catch {
          // Requeue undelivered frame when the worker disconnects mid-flush; next wake retries it.
          pendingRelayFrames.unshift(frame);
          break;
        }
      }
    } finally {
      inFlightRequests = Math.max(0, inFlightRequests - 1);
      syncTimers();
    }
  }

  async function flushPendingQuotaReports(target: RuntimeWorkerHandle) {
    inFlightRequests += 1;
    timers.cancelIdle();
    let requeued = false;
    try {
      while (pendingQuotaReports.size > 0) {
        if (active !== target || quiescing || shutdown.signal.aborted) break;
        const nextEntry = pendingQuotaReports.entries().next().value;
        if (!nextEntry) break;
        const [subscriptionKey, resetsAt] = nextEntry;
        pendingQuotaReports.delete(subscriptionKey);
        try {
          await requestWorkerJson(target.process.path, "/quota", { subscriptionKey, resetsAt });
        } catch {
          // Preserve quota exhaustion report when delivery fails so the next Runtime instance persists it.
          if (!pendingQuotaReports.has(subscriptionKey)) {
            pendingQuotaReports.set(subscriptionKey, resetsAt);
          }
          requeued = true;
          break;
        }
      }
    } finally {
      inFlightRequests = Math.max(0, inFlightRequests - 1);
      syncTimers();
    }
    if (requeued && !shutdown.signal.aborted) {
      wakeBackground();
    }
  }

  async function prepare(file: string): Promise<RuntimeWorkerHandle> {
    let current: RuntimeWorkerHandle | undefined;
    let push: Extract<ReturnType<typeof runtimeEventSchema.parse>, { type: "push" }> | undefined;
    let state: Extract<ReturnType<typeof runtimeEventSchema.parse>, { type: "state" }> | undefined;
    const process = await spawn({
      executable: file,
      config,
      role: "runtime",
      signal: shutdown.signal,
      onMessage(message) {
        const event = runtimeEventSchema.safeParse(message);
        if (!event.success) return;
        switch (event.data.type) {
          case "push":
            push = event.data;
            break;
          case "state":
            state = event.data;
            break;
          case "relay":
            if (current && current === active) relaySend?.(event.data.frame);
            return;
        }
        if (current && current === active) current.forwardEvents();
      },
    });
    current = {
      process,
      forwardEvents() {
        runtimeState = state;
        if (state) {
          lastKnownNextWakeAt = state.nextWakeAt;
          cachedExhausted = state.exhausted;
        }
        if (push) {
          alerts = push.alerts;
          activity = push.activity;
          push = undefined;
          for (const notify of pushListeners) notify();
        }
        syncTimers();
      },
    };
    return current;
  }

  async function activateHandle(candidate: RuntimeWorkerHandle): Promise<void> {
    const resetConditionBaselines = !hasResetConditionBaselines;
    await candidate.process.activate({ resetConditionBaselines });
    hasResetConditionBaselines = true;
    lastStorage = candidate.process.health.storage;
  }

  function publish(next: RuntimeWorkerHandle) {
    expectedExits.delete(next);
    active = next;
    executable = next.process.executable;
    lastStorage = next.process.health.storage;
    next.forwardEvents();
    log(`Runtime worker active (pid ${next.process.pid}).`);
    if (relaySend) notifyIfActive("/relay-ready");
    if (pendingRelayFrames.length > 0) {
      void flushPendingRelayFrames(next);
    }
    if (pendingQuotaReports.size > 0) {
      void flushPendingQuotaReports(next);
    }
    syncTimers();

    void next.process.exited.then((reason) => {
      if (expectedExits.has(next) || active !== next || shutdown.signal.aborted) return;
      active = undefined;
      runtimeState = undefined;
      timers.cancelIdle();
      void enqueue(async () => {
        await next.process.stop();
        const demand = inspectDemand();
        const needsRecovery =
          demand.wakeNow ||
          pendingRelayFrames.length > 0 ||
          pendingQuotaReports.size > 0 ||
          inFlightRequests > 0;
        if (!needsRecovery) {
          log(`Runtime worker exited (${reason}).`);
          syncTimers();
          return;
        }
        log(`Runtime worker exited (${reason}); restarting.`);
        while (!shutdown.signal.aborted) {
          await delay(250, undefined, { signal: shutdown.signal });
          if (active) return;
          const latest = inspectDemand();
          if (
            !latest.wakeNow &&
            pendingRelayFrames.length === 0 &&
            pendingQuotaReports.size === 0 &&
            inFlightRequests === 0
          ) {
            syncTimers();
            return;
          }
          try {
            await startWorker(executable);
            return;
          } catch {
            // Retry Runtime worker recovery after transient spawn or activation failure.
            log("Runtime worker restart failed; retrying.");
            await delay(750, undefined, { signal: shutdown.signal });
          }
        }
      }).catch(() => undefined);
    });
  }

  async function startWorker(file: string): Promise<RuntimeWorkerHandle> {
    const candidate = await prepare(file);
    try {
      await activateHandle(candidate);
      publish(candidate);
      return candidate;
    } catch (error) {
      await candidate.process.stop();
      throw error;
    }
  }

  async function ensureActiveLocked(): Promise<RuntimeWorkerHandle> {
    if (active && !active.process.signal.aborted) {
      timers.cancelIdle();
      return active;
    }
    return startWorker(executable);
  }

  async function reconcileDemandLocked(): Promise<void> {
    if (shutdown.signal.aborted) return;
    if (active) {
      if (!active.process.signal.aborted) {
        if (pendingRelayFrames.length > 0) void flushPendingRelayFrames(active);
        if (pendingQuotaReports.size > 0) void flushPendingQuotaReports(active);
      }
      syncTimers();
      return;
    }
    const demand = inspectDemand();
    if (
      demand.wakeNow ||
      pendingRelayFrames.length > 0 ||
      pendingQuotaReports.size > 0 ||
      inFlightRequests > 0
    ) {
      await ensureActiveLocked();
      return;
    }
    timers.scheduleWake(demand.nextWakeAt);
  }

  async function ensureActive(signal?: AbortSignal): Promise<RuntimeWorkerHandle> {
    timers.cancelIdle();
    const pendingQuiesce = quiescing;
    if (pendingQuiesce) {
      await waitForPromise(pendingQuiesce, signal);
    }
    if (active && !active.process.signal.aborted && !quiescing && !cutover) {
      return active;
    }
    const waking = enqueue(async () => {
      await ensureActiveLocked();
    });
    await waitForPromise(waking, signal);
    const current = active;
    if (!current || current.process.signal.aborted) {
      throw new Error("Runtime worker is unavailable.");
    }
    return current;
  }

  async function tryIdleExit(): Promise<void> {
    if (
      shutdown.signal.aborted ||
      !active ||
      quiescing ||
      cutover ||
      inFlightRequests > 0 ||
      pendingRelayFrames.length > 0 ||
      pendingQuotaReports.size > 0 ||
      runtimeState?.busy
    ) {
      syncTimers();
      return;
    }
    const target = active;
    let releaseQuiescing!: () => void;
    quiescing = new Promise<void>((resolve) => {
      releaseQuiescing = resolve;
    });
    timers.cancelIdle();

    let reply: ReturnType<typeof runtimeIdleCheckReplySchema.safeParse> | undefined;
    try {
      const raw = await requestWorkerJson(
        target.process.path,
        "/idle-check",
        undefined,
        AbortSignal.any([shutdown.signal, target.process.signal, AbortSignal.timeout(5_000)]),
      );
      reply = runtimeIdleCheckReplySchema.safeParse(raw);
    } catch {
      // Transport failure or timeout leaves the worker's accepting flag unknown; tear it down below.
      reply = undefined;
    }

    if (reply?.success && !reply.data.idle) {
      lastKnownNextWakeAt = reply.data.nextWakeAt;
      quiescing = undefined;
      releaseQuiescing();
      await reconcileDemandLocked();
      return;
    }

    expectedExits.add(target);
    if (active === target) {
      active = undefined;
      runtimeState = undefined;
    }
    if (reply?.success) {
      lastKnownNextWakeAt = reply.data.nextWakeAt;
    }
    try {
      if (reply?.success) {
        await target.process.quiesce().catch(() => {
          // Worker may exit early during quiesce; stop() below guarantees teardown.
        });
        await target.process.stop();
        log(`Runtime worker idle; stopped (pid ${target.process.pid}).`);
      } else {
        await target.process.stop();
        log(`Runtime worker idle-check failed; stopped (pid ${target.process.pid}).`);
      }
    } finally {
      quiescing = undefined;
      releaseQuiescing();
    }
    await reconcileDemandLocked();
  }

  async function withDemand<T>(fn: (current: RuntimeWorkerHandle) => Promise<T>): Promise<T> {
    inFlightRequests += 1;
    timers.cancelIdle();
    try {
      const current = await ensureActive(shutdown.signal);
      return await fn(current);
    } finally {
      inFlightRequests = Math.max(0, inFlightRequests - 1);
      syncTimers();
    }
  }

  async function rollForward() {
    const target = await options.currentExecutable?.();
    if (!target || target === executable || target === rejectedExecutable) return;
    const previous = active;
    if (previous) expectedExits.add(previous);
    await rollForwardWorkers({
      target,
      previous,
      lastStorage,
      currentExecutable: async () => options.currentExecutable?.(),
      prepareRuntime: prepare,
      activateRuntime: activateHandle,
      publishRuntime: publish,
      detachActiveRuntime: () => {
        active = undefined;
        runtimeState = undefined;
        timers.cancelIdle();
      },
      startRuntimeFallback: async () => {
        await startWorker(executable);
      },
      markExecutablePromoted: (promotedExecutable, storage) => {
        executable = promotedExecutable;
        lastStorage = storage;
      },
      markExecutableRejected: (rejected) => {
        rejectedExecutable = rejected;
      },
      clearRejectedExecutable: () => {
        rejectedExecutable = undefined;
      },
      setCutover: (nextCutover) => {
        cutover = nextCutover;
      },
      streams,
      access,
      relay,
      replica,
      log,
    });
    syncTimers();
  }

  async function forward(
    path: string,
    response: ServerResponse,
    body: unknown,
    authorization?: { readonly signal: AbortSignal; readonly active: () => boolean },
  ) {
    const closed = new AbortController();
    const abort = () => closed.abort();
    response.once("close", abort);
    if (response.destroyed) abort();
    const signal = AbortSignal.any([
      closed.signal,
      shutdown.signal,
      ...(authorization ? [authorization.signal] : []),
    ]);
    inFlightRequests += 1;
    timers.cancelIdle();
    try {
      if (authorization && cutover) {
        // Wait only before first dispatch. The Access watch and the final check fence any request
        // whose session is revoked while the old Runtime releases its writer.
        await Promise.race([cutover, delay(1500, undefined, { signal, ref: false })]);
      }
      signal.throwIfAborted();
      if (authorization && !authorization.active()) {
        return reject(response, 401, "session_required");
      }
      const current = await ensureActive(signal);
      signal.throwIfAborted();
      if (authorization && !authorization.active()) {
        return reject(response, 401, "session_required");
      }
      const upstream = await workerRequest(current.process.path, path, {
        body,
        signal: AbortSignal.any([signal, current.process.signal]),
      }).response;
      response.writeHead(upstream.statusCode ?? 502, upstream.headers);
      await pipeline(upstream, response);
    } catch {
      // Upstream disconnect, abort, or Runtime unavailability maps to 503 before headers are sent.
      if (!response.headersSent && !response.destroyed) {
        reject(response, 503, "runtime_unavailable");
      } else {
        response.destroy();
      }
    } finally {
      response.off("close", abort);
      inFlightRequests = Math.max(0, inFlightRequests - 1);
      syncTimers();
    }
  }

  function upgrade() {
    pendingUpgrade ??= enqueue(rollForward).finally(() => {
      pendingUpgrade = undefined;
    });
    return pendingUpgrade;
  }

  function wakeBackground() {
    void enqueue(reconcileDemandLocked).catch(() => undefined);
  }

  return {
    pushSource: {
      listAlerts: () => alerts,
      liveActivity: () => activity,
      subscribe(listener) {
        pushListeners.add(listener);
        return () => {
          pushListeners.delete(listener);
        };
      },
    },
    nextWakeAt() {
      if (active && runtimeState) return runtimeState.nextWakeAt;
      return inspectDemand().nextWakeAt;
    },
    exhausted(subscriptionKey) {
      const windows =
        active && runtimeState
          ? runtimeState.exhausted
          : inspectDemand().exhaustedQuotaWindows.length > 0
            ? inspectDemand().exhaustedQuotaWindows
            : cachedExhausted;
      const window = windows.find((entry) => entry.subscriptionKey === subscriptionKey);
      if (!window) return undefined;
      return {
        exhaustedAt: window.exhaustedAt ?? clock(),
        resetsAt: window.probeCount === 0 ? window.resetsAt : null,
      };
    },
    reportQuota(subscriptionKey, resetsAt) {
      if (shutdown.signal.aborted) return;
      pendingQuotaReports.set(subscriptionKey, resetsAt);
      timers.cancelIdle();
      const current = active;
      if (current && !current.process.signal.aborted && !quiescing && !cutover) {
        void flushPendingQuotaReports(current);
        return;
      }
      wakeBackground();
    },
    publishSnapshots: () =>
      withDemand(async (current) =>
        runtimeSnapshotReplySchema.parse(
          await requestWorkerJson(current.process.path, "/publish-snapshots"),
        ),
      ),
    onCoreChanged: () => notifyIfActive("/core-changed"),
    onRelayReady(send) {
      relaySend = send;
      if (active && !quiescing) {
        notifyIfActive("/relay-ready");
        return;
      }
      if (quiescing) {
        void enqueue(async () => {
          if (active && !active.process.signal.aborted) {
            await requestWorkerJson(active.process.path, "/relay-ready").catch(() => undefined);
            return;
          }
          const demand = inspectDemand();
          if (demand.hasWebhookEndpoints || demand.hasUnregisteredWebhookRoutes || demand.wakeNow) {
            await ensureActiveLocked();
            return;
          }
          syncTimers();
        }).catch(() => undefined);
        return;
      }
      const demand = inspectDemand();
      if (demand.hasWebhookEndpoints || demand.hasUnregisteredWebhookRoutes || demand.wakeNow) {
        void enqueue(() => ensureActiveLocked().then(() => undefined)).catch(() => undefined);
        return;
      }
      syncTimers();
    },
    onRelayFrame(frame) {
      timers.cancelIdle();
      const current = active;
      if (current && !current.process.signal.aborted && !quiescing && !cutover) {
        void requestWorkerJson(current.process.path, "/relay-frame", { frame }).catch(() => {
          queueRelayFrame(frame);
          wakeBackground();
        });
        return;
      }
      queueRelayFrame(frame);
      wakeBackground();
    },
    relayPreview: (request) =>
      withDemand(async (current) =>
        runtimePreviewReplySchema.parse(
          await requestWorkerJson(current.process.path, "/preview-relay", request),
        ),
      ),
    previewHttp: (request, response) =>
      forward("/preview-http", response, { url: request.url, method: request.method }),
    async serveRoute(request, response, route, caller, api) {
      if (request.method !== "POST") {
        response.setHeader("Allow", "POST");
        return reject(response, 405, "method_not_allowed");
      }
      if (
        Number(request.headers["content-length"]) > (route.maxBodyBytes ?? MAX_WORKBENCH_BODY_BYTES)
      ) {
        request.resume();
        return reject(response, 413, "payload_too_large");
      }
      const authorized = await authorizeBotRoute(
        request,
        response,
        api,
        caller,
        route.maxBodyBytes,
      );
      if (!authorized) return;
      const { access: sessionAccess, body } = authorized;
      const lifetime = new AbortController();
      const unwatch = sessionAccess.watch(lifetime);
      if (!sessionAccess.active()) lifetime.abort();
      try {
        await forward(
          request.url ?? "/",
          response,
          { actorId: sessionAccess.actorId, actorLabel: sessionAccess.actorLabel, body },
          { signal: lifetime.signal, active: () => sessionAccess.active() },
        );
      } finally {
        unwatch();
      }
    },
    async start() {
      await enqueue(async () => {
        await streams.start(executable);
        await startReplica(executable);
        await relay.start();
        await reconcileDemandLocked();
      });
      if (options.watchCurrent) {
        await upgrade();
        watch = setInterval(() => void upgrade().catch(() => undefined), 1_000);
        watch.unref();
      }
    },
    upgrade,
    async stop() {
      shutdown.abort();
      clearInterval(watch);
      timers.dispose();
      await operations;
      if (active) expectedExits.add(active);
      await Promise.all([active?.process.stop(), streams.stop(), replica?.stop()]);
    },
  };
}
