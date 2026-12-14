// Runtime demand control: wake scheduling, lazy worker start, and idle exit for the Runtime supervisor.
import { inspectBotRuntimeDemand, minWake } from "./bot-state.ts";
import type { RuntimeSupervisorState } from "./runtime-supervisor-state.ts";
import { waitForPromise } from "./runtime-supervisor-state.ts";
import type { RuntimeWorkerPool } from "./runtime-supervisor-worker-pool.ts";
import type { RuntimeWorkerHandle } from "./runtime-upgrade.ts";
import { runtimeIdleCheckReplySchema } from "./runtime-worker-contract.ts";
import { requestWorkerJson } from "./worker-transport.ts";
import type { WorkerConfig } from "./worker-transport.ts";

export interface RuntimeDemandHooks {
  /** Serialize a demand reconciliation on the supervisor operation queue. */
  enqueue(operation: () => Promise<void>): Promise<void>;
  /** Restart a background wake when a queued delivery could not be sent. */
  wakeBackground(): void;
}

/** Ignition demand plus the supervisor's memory wake floor. */
export type RuntimeDemandSnapshot = ReturnType<typeof inspectBotRuntimeDemand> & {
  readonly wakeNow: boolean;
  readonly nextWakeAt: number | null;
};

export interface RuntimeDemandControl {
  readonly inspectDemand: () => RuntimeDemandSnapshot;
  readonly syncTimers: () => void;
  readonly ensureActiveLocked: () => Promise<RuntimeWorkerHandle>;
  readonly reconcileDemandLocked: () => Promise<void>;
  readonly ensureActive: (signal?: AbortSignal) => Promise<RuntimeWorkerHandle>;
  readonly tryIdleExit: () => Promise<void>;
  readonly withDemand: <T>(fn: (current: RuntimeWorkerHandle) => Promise<T>) => Promise<T>;
}

export interface RuntimeDemandOptions {
  readonly state: RuntimeSupervisorState;
  readonly config: WorkerConfig;
  readonly pool: RuntimeWorkerPool;
  readonly idleTimeoutMs: number;
  readonly hooks: RuntimeDemandHooks;
}

/** Idle-exit and wake-demand policy for the on-demand Runtime worker. */
export function createRuntimeDemandControl(options: RuntimeDemandOptions): RuntimeDemandControl {
  const { state, config, pool, idleTimeoutMs, hooks } = options;

  function inspectDemand(): RuntimeDemandSnapshot {
    const nowMs = state.clock();
    const demand = inspectBotRuntimeDemand(config.stateDirectory, {
      now: nowMs,
      relayReady: state.relaySend !== undefined,
    });
    if (!state.active) {
      state.cachedExhausted = demand.exhaustedQuotaWindows;
    }
    const memoryDue = state.lastKnownNextWakeAt !== null && state.lastKnownNextWakeAt <= nowMs;
    const futureMemoryWake =
      state.lastKnownNextWakeAt !== null && state.lastKnownNextWakeAt > nowMs
        ? state.lastKnownNextWakeAt
        : null;
    return {
      ...demand,
      wakeNow: demand.wakeNow || memoryDue,
      nextWakeAt: minWake(demand.nextWakeAt, futureMemoryWake),
    };
  }

  function syncTimers() {
    if (state.shutdown.signal.aborted) return;
    if (
      state.active &&
      !state.active.process.signal.aborted &&
      !state.quiescing &&
      !state.cutover
    ) {
      const canIdle =
        state.inFlightRequests === 0 &&
        state.pendingRelayFrames.length === 0 &&
        state.pendingQuotaReports.size === 0 &&
        state.runtimeState !== undefined &&
        !state.runtimeState.busy;
      if (canIdle) state.timers.scheduleIdle(idleTimeoutMs);
      else state.timers.cancelIdle();
      state.timers.scheduleWake(state.runtimeState?.nextWakeAt ?? null);
      return;
    }
    state.timers.cancelIdle();
    if (!state.quiescing && !state.cutover) {
      const demand = inspectDemand();
      state.timers.scheduleWake(demand.nextWakeAt);
    }
  }

  async function ensureActiveLocked(): Promise<RuntimeWorkerHandle> {
    if (state.active && !state.active.process.signal.aborted) {
      state.timers.cancelIdle();
      return state.active;
    }
    return pool.startWorker(state.executable);
  }

  async function reconcileDemandLocked(): Promise<void> {
    if (state.shutdown.signal.aborted) return;
    if (state.active) {
      if (!state.active.process.signal.aborted) {
        if (state.pendingRelayFrames.length > 0) void pool.flushPendingRelayFrames(state.active);
        if (state.pendingQuotaReports.size > 0) void pool.flushPendingQuotaReports(state.active);
      }
      syncTimers();
      return;
    }
    const demand = inspectDemand();
    if (
      demand.wakeNow ||
      state.pendingRelayFrames.length > 0 ||
      state.pendingQuotaReports.size > 0 ||
      state.inFlightRequests > 0
    ) {
      await ensureActiveLocked();
      return;
    }
    state.timers.scheduleWake(demand.nextWakeAt);
  }

  async function ensureActive(signal?: AbortSignal): Promise<RuntimeWorkerHandle> {
    state.timers.cancelIdle();
    const pendingQuiesce = state.quiescing;
    if (pendingQuiesce) {
      await waitForPromise(pendingQuiesce, signal);
    }
    if (
      state.active &&
      !state.active.process.signal.aborted &&
      !state.quiescing &&
      !state.cutover
    ) {
      return state.active;
    }
    const waking = hooks.enqueue(async () => {
      await ensureActiveLocked();
    });
    await waitForPromise(waking, signal);
    const current = state.active;
    if (!current || current.process.signal.aborted) {
      throw new Error("Runtime worker is unavailable.");
    }
    return current;
  }

  async function tryIdleExit(): Promise<void> {
    if (
      state.shutdown.signal.aborted ||
      !state.active ||
      state.quiescing ||
      state.cutover ||
      state.inFlightRequests > 0 ||
      state.pendingRelayFrames.length > 0 ||
      state.pendingQuotaReports.size > 0 ||
      state.runtimeState?.busy
    ) {
      syncTimers();
      return;
    }
    const target = state.active;
    let releaseQuiescing!: () => void;
    state.quiescing = new Promise<void>((resolve) => {
      releaseQuiescing = resolve;
    });
    state.timers.cancelIdle();

    let reply: ReturnType<typeof runtimeIdleCheckReplySchema.safeParse> | undefined;
    try {
      const raw = await requestWorkerJson(
        target.process.path,
        "/idle-check",
        undefined,
        AbortSignal.any([state.shutdown.signal, target.process.signal, AbortSignal.timeout(5_000)]),
      );
      reply = runtimeIdleCheckReplySchema.safeParse(raw);
    } catch {
      // Transport failure or timeout leaves the worker's accepting flag unknown; tear it down below.
      reply = undefined;
    }

    if (reply?.success && !reply.data.idle) {
      state.lastKnownNextWakeAt = reply.data.nextWakeAt;
      state.quiescing = undefined;
      releaseQuiescing();
      await reconcileDemandLocked();
      return;
    }

    state.expectedExits.add(target);
    if (state.active === target) {
      state.active = undefined;
      state.runtimeState = undefined;
    }
    if (reply?.success) {
      state.lastKnownNextWakeAt = reply.data.nextWakeAt;
    }
    try {
      if (reply?.success) {
        await target.process.quiesce().catch(() => {
          // Worker may exit early during quiesce; stop() below guarantees teardown.
        });
        await target.process.stop();
        state.log(`Runtime worker idle; stopped (pid ${target.process.pid}).`);
      } else {
        await target.process.stop();
        state.log(`Runtime worker idle-check failed; stopped (pid ${target.process.pid}).`);
      }
    } finally {
      state.quiescing = undefined;
      releaseQuiescing();
    }
    await reconcileDemandLocked();
  }

  async function withDemand<T>(fn: (current: RuntimeWorkerHandle) => Promise<T>): Promise<T> {
    state.inFlightRequests += 1;
    state.timers.cancelIdle();
    try {
      const current = await ensureActive(state.shutdown.signal);
      return await fn(current);
    } finally {
      state.inFlightRequests = Math.max(0, state.inFlightRequests - 1);
      syncTimers();
    }
  }

  return {
    inspectDemand: () => inspectDemand(),
    syncTimers: () => syncTimers(),
    ensureActiveLocked: () => ensureActiveLocked(),
    reconcileDemandLocked: () => reconcileDemandLocked(),
    ensureActive: (signal) => ensureActive(signal),
    tryIdleExit: () => tryIdleExit(),
    withDemand: (fn) => withDemand(fn),
  };
}
