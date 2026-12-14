// Runtime worker lifecycle: spawn, activation, publish, recovery, and queued relay/quota delivery.
import { setTimeout as delay } from "node:timers/promises";

import type { RuntimeSupervisorState } from "./runtime-supervisor-state.ts";
import type { RuntimeWorkerHandle } from "./runtime-upgrade.ts";
import { runtimeEventSchema } from "./runtime-worker-contract.ts";
import { prepareWorker } from "./worker-process.ts";
import { requestWorkerJson } from "./worker-transport.ts";
import type { WorkerConfig } from "./worker-transport.ts";

const MAX_PENDING_RELAY_FRAMES = 256;

export interface RuntimeWorkerPoolHooks {
  enqueue(operation: () => Promise<void>): Promise<void>;
  syncTimers(): void;
  wakeBackground(): void;
  inspectDemand(): {
    readonly wakeNow: boolean;
    readonly nextWakeAt: number | null;
  };
}

export interface RuntimeWorkerPoolOptions {
  readonly state: RuntimeSupervisorState;
  readonly config: WorkerConfig;
  readonly spawn: typeof prepareWorker;
  readonly hooks: RuntimeWorkerPoolHooks;
}

export interface RuntimeWorkerPool {
  readonly notifyIfActive: (path: string, body?: unknown) => void;
  readonly queueRelayFrame: (frame: string) => void;
  readonly flushPendingRelayFrames: (target: RuntimeWorkerHandle) => Promise<void>;
  readonly flushPendingQuotaReports: (target: RuntimeWorkerHandle) => Promise<void>;
  readonly prepare: (file: string) => Promise<RuntimeWorkerHandle>;
  readonly activateHandle: (candidate: RuntimeWorkerHandle) => Promise<void>;
  readonly publish: (next: RuntimeWorkerHandle) => void;
  readonly startWorker: (file: string) => Promise<RuntimeWorkerHandle>;
}

/** Spawn, activate, publish, and recover the Runtime worker process. */
export function createRuntimeWorkerPool(options: RuntimeWorkerPoolOptions): RuntimeWorkerPool {
  const { state, config, spawn, hooks } = options;

  function notifyIfActive(path: string, body?: unknown) {
    const current = state.active?.process;
    if (!current || current.signal.aborted || state.quiescing) return;
    void requestWorkerJson(current.path, path, body).catch(() => undefined);
  }

  function queueRelayFrame(frame: string) {
    if (state.pendingRelayFrames.length >= MAX_PENDING_RELAY_FRAMES) {
      state.pendingRelayFrames.shift();
    }
    state.pendingRelayFrames.push(frame);
  }

  async function flushPendingRelayFrames(target: RuntimeWorkerHandle) {
    state.inFlightRequests += 1;
    state.timers.cancelIdle();
    try {
      while (state.pendingRelayFrames.length > 0) {
        if (state.active !== target || state.quiescing || state.shutdown.signal.aborted) break;
        const frame = state.pendingRelayFrames.shift();
        if (frame === undefined) break;
        try {
          await requestWorkerJson(target.process.path, "/relay-frame", { frame });
        } catch {
          // Requeue undelivered frame when the worker disconnects mid-flush; next wake retries it.
          state.pendingRelayFrames.unshift(frame);
          break;
        }
      }
    } finally {
      state.inFlightRequests = Math.max(0, state.inFlightRequests - 1);
      hooks.syncTimers();
    }
  }

  async function flushPendingQuotaReports(target: RuntimeWorkerHandle) {
    state.inFlightRequests += 1;
    state.timers.cancelIdle();
    let requeued = false;
    try {
      while (state.pendingQuotaReports.size > 0) {
        if (state.active !== target || state.quiescing || state.shutdown.signal.aborted) break;
        const nextEntry = state.pendingQuotaReports.entries().next().value;
        if (!nextEntry) break;
        const [subscriptionKey, resetsAt] = nextEntry;
        state.pendingQuotaReports.delete(subscriptionKey);
        try {
          await requestWorkerJson(target.process.path, "/quota", { subscriptionKey, resetsAt });
        } catch {
          // Preserve quota exhaustion report when delivery fails so the next Runtime instance persists it.
          if (!state.pendingQuotaReports.has(subscriptionKey)) {
            state.pendingQuotaReports.set(subscriptionKey, resetsAt);
          }
          requeued = true;
          break;
        }
      }
    } finally {
      state.inFlightRequests = Math.max(0, state.inFlightRequests - 1);
      hooks.syncTimers();
    }
    if (requeued && !state.shutdown.signal.aborted) {
      hooks.wakeBackground();
    }
  }

  async function prepare(file: string): Promise<RuntimeWorkerHandle> {
    let current: RuntimeWorkerHandle | undefined;
    let pendingPush:
      | Extract<ReturnType<typeof runtimeEventSchema.parse>, { type: "push" }>
      | undefined;
    let pendingState:
      | Extract<ReturnType<typeof runtimeEventSchema.parse>, { type: "state" }>
      | undefined;
    const process = await spawn({
      executable: file,
      config,
      role: "runtime",
      signal: state.shutdown.signal,
      onMessage(message) {
        const event = runtimeEventSchema.safeParse(message);
        if (!event.success) return;
        switch (event.data.type) {
          case "push":
            pendingPush = event.data;
            break;
          case "state":
            pendingState = event.data;
            break;
          case "relay":
            if (current && current === state.active) state.relaySend?.(event.data.frame);
            return;
        }
        if (current && current === state.active) current.forwardEvents();
      },
    });
    current = {
      process,
      forwardEvents() {
        state.runtimeState = pendingState;
        if (pendingState) {
          state.lastKnownNextWakeAt = pendingState.nextWakeAt;
          state.cachedExhausted = pendingState.exhausted;
        }
        if (pendingPush) {
          state.alerts = pendingPush.alerts;
          state.activity = pendingPush.activity;
          pendingPush = undefined;
          for (const notify of state.pushListeners) notify();
        }
        hooks.syncTimers();
      },
    };
    return current;
  }

  async function activateHandle(candidate: RuntimeWorkerHandle): Promise<void> {
    const resetConditionBaselines = !state.hasResetConditionBaselines;
    await candidate.process.activate({ resetConditionBaselines });
    state.hasResetConditionBaselines = true;
    state.lastStorage = candidate.process.health.storage;
  }

  function publish(next: RuntimeWorkerHandle) {
    state.expectedExits.delete(next);
    state.active = next;
    state.executable = next.process.executable;
    state.lastStorage = next.process.health.storage;
    next.forwardEvents();
    state.log(`Runtime worker active (pid ${next.process.pid}).`);
    if (state.relaySend) notifyIfActive("/relay-ready");
    if (state.pendingRelayFrames.length > 0) {
      void flushPendingRelayFrames(next);
    }
    if (state.pendingQuotaReports.size > 0) {
      void flushPendingQuotaReports(next);
    }
    hooks.syncTimers();

    void next.process.exited.then((reason) => {
      if (state.expectedExits.has(next) || state.active !== next || state.shutdown.signal.aborted)
        return;
      state.active = undefined;
      state.runtimeState = undefined;
      state.timers.cancelIdle();
      void hooks
        .enqueue(async () => {
          await next.process.stop();
          const demand = hooks.inspectDemand();
          const needsRecovery =
            demand.wakeNow ||
            state.pendingRelayFrames.length > 0 ||
            state.pendingQuotaReports.size > 0 ||
            state.inFlightRequests > 0;
          if (!needsRecovery) {
            state.log(`Runtime worker exited (${reason}).`);
            hooks.syncTimers();
            return;
          }
          state.log(`Runtime worker exited (${reason}); restarting.`);
          while (!state.shutdown.signal.aborted) {
            await delay(250, undefined, { signal: state.shutdown.signal });
            if (state.active) return;
            const latest = hooks.inspectDemand();
            if (
              !latest.wakeNow &&
              state.pendingRelayFrames.length === 0 &&
              state.pendingQuotaReports.size === 0 &&
              state.inFlightRequests === 0
            ) {
              hooks.syncTimers();
              return;
            }
            try {
              await startWorker(state.executable);
              return;
            } catch {
              // Retry Runtime worker recovery after transient spawn or activation failure.
              state.log("Runtime worker restart failed; retrying.");
              await delay(750, undefined, { signal: state.shutdown.signal });
            }
          }
        })
        .catch(() => undefined);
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

  return {
    notifyIfActive: (path, body) => notifyIfActive(path, body),
    queueRelayFrame: (frame) => queueRelayFrame(frame),
    flushPendingRelayFrames: (target) => flushPendingRelayFrames(target),
    flushPendingQuotaReports: (target) => flushPendingQuotaReports(target),
    prepare: (file) => prepare(file),
    activateHandle: (candidate) => activateHandle(candidate),
    publish: (next) => publish(next),
    startWorker: (file) => startWorker(file),
  };
}
