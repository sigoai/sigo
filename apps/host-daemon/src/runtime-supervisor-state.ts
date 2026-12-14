// Shared mutable state for the on-demand Runtime supervisor and its worker-pool and demand modules.
import type { BotPushSource } from "@sigo/notifications/server";

import type { RuntimeWakeScheduler } from "./runtime-wake-scheduler.ts";
import type { RuntimeQuotaWindow, runtimeEventSchema } from "./runtime-worker-contract.ts";
import type { WorkerProcess } from "./worker-process.ts";

export interface RuntimeWorkerHandle {
  readonly process: WorkerProcess;
  forwardEvents(): void;
}

type RuntimeStateEvent = Extract<ReturnType<typeof runtimeEventSchema.parse>, { type: "state" }>;

/** Mutable state shared by the Runtime worker pool and demand control. */
export interface RuntimeSupervisorState {
  readonly shutdown: AbortController;
  readonly clock: () => number;
  readonly log: (message: string) => void;
  readonly timers: RuntimeWakeScheduler;
  readonly pendingRelayFrames: string[];
  readonly pendingQuotaReports: Map<string, number | null>;
  readonly expectedExits: WeakSet<RuntimeWorkerHandle>;
  readonly pushListeners: Set<() => void>;
  active: RuntimeWorkerHandle | undefined;
  quiescing: Promise<void> | undefined;
  executable: string;
  lastStorage: string | undefined;
  relaySend: ((frame: string) => void) | undefined;
  hasResetConditionBaselines: boolean;
  inFlightRequests: number;
  lastKnownNextWakeAt: number | null;
  alerts: ReturnType<BotPushSource["listAlerts"]>;
  activity: ReturnType<BotPushSource["liveActivity"]>;
  cachedExhausted: readonly RuntimeQuotaWindow[];
  runtimeState: RuntimeStateEvent | undefined;
  operations: Promise<void>;
}

/** Resolve `promise`, rejecting early when `signal` aborts. */
export function waitForPromise<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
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
