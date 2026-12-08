import type { ApprovalStatus } from "@sigo/access/contract";
import {
  computeEnvironmentStreamRetryDelay,
  DEFAULT_APPROVAL_POLL_MS,
  DEFAULT_ENVIRONMENT_STREAM_RETRY_MAX_MS,
  DEFAULT_ENVIRONMENT_STREAM_RETRY_MIN_MS,
  pauseWithWake,
  reduceEnvironmentStreamEvent,
} from "@sigo/environment/client";
import type {
  ClientTransportScope,
  EnvironmentProjectionState,
  EnvironmentStreamEvent,
} from "@sigo/environment/contract";

import { readApprovalStatus, subscribeEnvironment } from "../environment-api.ts";
import { EnvironmentError, type EnvironmentConnection } from "./connection.ts";
import { AccessRefused, ApprovalPending, type WaitingApproval } from "./join.ts";
import type { ComputerRefusal } from "./open-computer.ts";

// Mobile unified environment projection stream core Store (React-free, SIGO-263):
// - Subscribes to Companion's `POST /api/environment/stream` over the Relay E2E encrypted tunnel (initial snapshot + incremental delta/status/heartbeat).
// - Recovers from a fresh snapshot on lag or reconnect, eliminating steady-state 5s polling of `/api/terminals`.
// - Keeps `APPROVAL_POLL_MS` polling while waiting for device approval; upon device authorization revocation
//   (401/403 or stream EOF probe refusal), immediately stops the stream, clears protected directories, and stays in `refused` without reconnecting.
// - The Spaces screen and terminal screen for the same computer share one store and a single projection stream; when all subscribers release
//   (e.g. backgrounding), safely aborts the stream to save battery, and immediately reconnects on foregrounding or network recovery.

/** Poll interval while waiting for approval: auto-opens once approved. */
export const APPROVAL_POLL_MS = DEFAULT_APPROVAL_POLL_MS;
/** Timeout for lightweight access probe on clean stream EOF to detect device revocation promptly. */
const ACCESS_PROBE_TIMEOUT_MS = 4_000;

export type MobileEnvironmentPhase = "loading" | "ready" | "waiting" | "refused" | "failed";

export interface MobileEnvironmentProjectionState {
  readonly phase: MobileEnvironmentPhase;
  readonly projection: EnvironmentProjectionState | undefined;
  readonly waiting: WaitingApproval | undefined;
  readonly refusal: ComputerRefusal | undefined;
  readonly transport: ClientTransportScope;
  /** Companion is reachable but the local core is unavailable (503 `core_unavailable`); attribute to `local_core` and keep retrying with backoff. */
  readonly coreUnavailable: boolean;
  readonly updatedAt: number;
  readonly disconnectedAt: number | undefined;
  readonly recoveries: number;
}

const INITIAL_STATE: MobileEnvironmentProjectionState = {
  phase: "loading",
  projection: undefined,
  waiting: undefined,
  refusal: undefined,
  transport: "reconnecting",
  coreUnavailable: false,
  updatedAt: 0,
  disconnectedAt: undefined,
  recoveries: 0,
};

export interface EnvironmentProjectionStoreOptions {
  subscribe?: (
    connection: EnvironmentConnection,
    signal: AbortSignal,
  ) => AsyncIterable<EnvironmentStreamEvent>;
  readApproval?: (
    connection: EnvironmentConnection,
    signal: AbortSignal,
  ) => Promise<ApprovalStatus>;
  approvalPollMs?: number;
  retryMinMs?: number;
  retryMaxMs?: number;
  probeTimeoutMs?: number;
}

function isCoreUnavailableError(error: unknown): boolean {
  return (
    error instanceof EnvironmentError && error.status === 503 && error.code === "core_unavailable"
  );
}

function classifyAccessError(error: unknown): ComputerRefusal | undefined {
  if (error instanceof AccessRefused) return error.reason;
  if (error instanceof EnvironmentError && (error.status === 401 || error.status === 403)) {
    return "grant_rejected";
  }
  return undefined;
}

export class MobileEnvironmentProjectionStore {
  readonly #connection: EnvironmentConnection;
  readonly #subscribe: (
    connection: EnvironmentConnection,
    signal: AbortSignal,
  ) => AsyncIterable<EnvironmentStreamEvent>;
  readonly #readApproval: (
    connection: EnvironmentConnection,
    signal: AbortSignal,
  ) => Promise<ApprovalStatus>;
  readonly #approvalPollMs: number;
  readonly #retryMinMs: number;
  readonly #retryMaxMs: number;
  readonly #probeTimeoutMs: number;

  readonly #listeners = new Set<() => void>();
  #state: MobileEnvironmentProjectionState = INITIAL_STATE;
  #retainers = 0;
  #controller: AbortController | undefined;
  #wake: AbortController | undefined;
  #forceSnapshotReset = false;

  constructor(connection: EnvironmentConnection, options: EnvironmentProjectionStoreOptions = {}) {
    this.#connection = connection;
    this.#subscribe = options.subscribe ?? subscribeEnvironment;
    this.#readApproval = options.readApproval ?? readApprovalStatus;
    this.#approvalPollMs = options.approvalPollMs ?? APPROVAL_POLL_MS;
    this.#retryMinMs = options.retryMinMs ?? DEFAULT_ENVIRONMENT_STREAM_RETRY_MIN_MS;
    this.#retryMaxMs = options.retryMaxMs ?? DEFAULT_ENVIRONMENT_STREAM_RETRY_MAX_MS;
    this.#probeTimeoutMs = options.probeTimeoutMs ?? ACCESS_PROBE_TIMEOUT_MS;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  getSnapshot = (): MobileEnvironmentProjectionState => this.#state;

  /**
   * Declare an active consumer (e.g. screen visible and app in foreground).
   * Starts the projection stream when the first active consumer enters; immediately aborts the stream
   * to save battery when all consumers leave (e.g. backgrounding), while retaining the latest snapshot.
   */
  retain(): () => void {
    this.#retainers += 1;
    let released = false;
    if (this.#retainers === 1 && !this.#controller) {
      if (this.#state.phase !== "refused" && this.#state.phase !== "failed") {
        this.#start();
      }
    }
    return () => {
      if (released) return;
      released = true;
      this.#retainers = Math.max(0, this.#retainers - 1);
      if (this.#retainers === 0) {
        this.#stop();
      }
    };
  }

  /** On network recovery or user trigger: immediately wake backoff wait and reconnect to sync snapshot; refused state never auto-reconnects. */
  reconnectNow(): void {
    if (this.#retainers === 0) return;
    if (this.#state.phase === "refused") return;
    if (this.#state.phase === "failed") {
      this.retry();
      return;
    }
    if (this.#controller) {
      this.#wake?.abort();
    } else {
      this.#start();
    }
  }

  /** Explicit user tap on "Retry": clear failed/refused state and re-establish connection. */
  retry(): void {
    this.#stop();
    this.#forceSnapshotReset = true;
    this.#setState({
      ...INITIAL_STATE,
      ...(this.#state.projection !== undefined &&
        this.#state.phase !== "refused" && {
          phase: "ready" as const,
          projection: this.#state.projection,
          updatedAt: this.#state.updatedAt,
          recoveries: this.#state.recoveries,
        }),
    });
    if (this.#retainers > 0) {
      this.#start();
    }
  }

  /** Test or sign-out cleanup: immediately abort any lingering stream and reset to initial state. */
  dispose(): void {
    this.#retainers = 0;
    this.#stop();
    this.#forceSnapshotReset = false;
    this.#setState(INITIAL_STATE);
  }

  #start(): void {
    if (this.#controller) return;
    const controller = new AbortController();
    this.#controller = controller;
    void this.#run(controller);
  }

  #stop(): void {
    this.#wake?.abort();
    this.#wake = undefined;
    this.#controller?.abort();
    this.#controller = undefined;
  }

  #setState(next: MobileEnvironmentProjectionState): void {
    if (next === this.#state) return;
    this.#state = next;
    for (const listener of this.#listeners) listener();
  }

  #enterRefused(reason: ComputerRefusal): void {
    this.#forceSnapshotReset = false;
    this.#setState({
      phase: "refused",
      projection: undefined,
      waiting: undefined,
      refusal: reason,
      transport: "unauthorized",
      coreUnavailable: false,
      updatedAt: this.#state.updatedAt,
      disconnectedAt: Date.now(),
      recoveries: this.#state.recoveries,
    });
  }

  async #pollWaitingApproval(
    waiting: WaitingApproval,
    signal: AbortSignal,
  ): Promise<"retry_stream" | "refused"> {
    let current = waiting;
    this.#setState({
      phase: "waiting",
      projection: undefined,
      waiting: current,
      refusal: undefined,
      transport: "reconnecting",
      coreUnavailable: false,
      updatedAt: Date.now(),
      disconnectedAt: undefined,
      recoveries: this.#state.recoveries,
    });

    while (!signal.aborted) {
      const waitWake = new AbortController();
      this.#wake = waitWake;
      await pauseWithWake(this.#approvalPollMs, signal, waitWake.signal);
      if (this.#wake === waitWake) this.#wake = undefined;
      if (signal.aborted) return "retry_stream";

      try {
        const status = await this.#readApproval(this.#connection, signal);
        if (signal.aborted) return "retry_stream";
        if (status.state === "pending") {
          current = { code: current.code, expiresAt: status.expiresAt };
          this.#setState({
            ...this.#state,
            phase: "waiting",
            waiting: current,
            updatedAt: Date.now(),
          });
          continue;
        }
        if (status.state === "denied") {
          this.#enterRefused("approval_denied");
          return "refused";
        }
        return "retry_stream";
      } catch (error) {
        if (signal.aborted) return "retry_stream";
        if (error instanceof EnvironmentError && error.status === 401) {
          return "retry_stream";
        }
        const refusal = classifyAccessError(error);
        if (refusal) {
          this.#enterRefused(refusal);
          return "refused";
        }
      }
    }
    return "retry_stream";
  }

  async #probeAccessOnStreamEnd(
    signal: AbortSignal,
  ): Promise<
    | { kind: "ok" }
    | { kind: "waiting"; waiting: WaitingApproval }
    | { kind: "refused"; reason: ComputerRefusal }
  > {
    try {
      await this.#connection.join(
        AbortSignal.any([signal, AbortSignal.timeout(this.#probeTimeoutMs)]),
      );
      return { kind: "ok" };
    } catch (error) {
      if (signal.aborted) return { kind: "ok" };
      if (error instanceof ApprovalPending) {
        return { kind: "waiting", waiting: error.waiting };
      }
      const refusal = classifyAccessError(error);
      if (refusal) {
        return { kind: "refused", reason: refusal };
      }
      return { kind: "ok" };
    }
  }

  async #run(controller: AbortController): Promise<void> {
    const { signal } = controller;
    let attempt = 0;

    try {
      while (!signal.aborted) {
        let resyncImmediate = false;

        try {
          for await (const event of this.#subscribe(this.#connection, signal)) {
            if (signal.aborted) return;
            attempt = 0;
            const current = this.#state;
            const reduced = reduceEnvironmentStreamEvent(current.projection, event, {
              forceReset: this.#forceSnapshotReset,
              hadDisconnection: current.transport !== "connected" || current.coreUnavailable,
            });
            if (reduced.kind === "resync") {
              this.#forceSnapshotReset = true;
              resyncImmediate = true;
              break;
            }
            const nextProjection = reduced.state;
            this.#forceSnapshotReset = false;

            const recovered = reduced.recovered && current.projection !== undefined;
            this.#setState({
              phase: "ready",
              projection: nextProjection,
              waiting: undefined,
              refusal: undefined,
              transport: "connected",
              coreUnavailable: false,
              updatedAt: Date.now(),
              disconnectedAt: undefined,
              recoveries: recovered ? current.recoveries + 1 : current.recoveries,
            });
          }

          if (signal.aborted) return;
          if (resyncImmediate) {
            attempt = 0;
            continue;
          }

          const probe = await this.#probeAccessOnStreamEnd(signal);
          if (signal.aborted) return;
          if (probe.kind === "refused") {
            this.#enterRefused(probe.reason);
            return;
          }
          if (probe.kind === "waiting") {
            const outcome = await this.#pollWaitingApproval(probe.waiting, signal);
            if (outcome === "refused" || signal.aborted) return;
            attempt = 0;
            continue;
          }

          this.#markTransportDisconnected();
        } catch (error) {
          if (signal.aborted) return;
          if (error instanceof ApprovalPending) {
            const outcome = await this.#pollWaitingApproval(error.waiting, signal);
            if (outcome === "refused" || signal.aborted) return;
            attempt = 0;
            continue;
          }
          const refusal = classifyAccessError(error);
          if (refusal) {
            this.#enterRefused(refusal);
            return;
          }
          if (isCoreUnavailableError(error)) {
            // Companion is reachable but local core is not yet available (503 core_unavailable):
            // attribute to local_core disconnection rather than Relay drop, and keep retrying with backoff until recovered.
            this.#markCoreUnavailable();
          } else if (this.#state.projection === undefined) {
            this.#setState({
              phase: "failed",
              projection: undefined,
              waiting: undefined,
              refusal: undefined,
              transport: "relay_disconnected",
              coreUnavailable: false,
              updatedAt: this.#state.updatedAt,
              disconnectedAt: Date.now(),
              recoveries: this.#state.recoveries,
            });
            return;
          } else {
            this.#markTransportDisconnected();
          }
        }

        if (signal.aborted) return;
        const delay = computeEnvironmentStreamRetryDelay(attempt, {
          minMs: this.#retryMinMs,
          maxMs: this.#retryMaxMs,
        });
        attempt += 1;
        const waitWake = new AbortController();
        this.#wake = waitWake;
        await pauseWithWake(delay, signal, waitWake.signal);
        if (this.#wake === waitWake) this.#wake = undefined;
      }
    } finally {
      if (this.#controller === controller) {
        this.#controller = undefined;
      }
    }
  }

  #markCoreUnavailable(): void {
    const current = this.#state;
    this.#setState({
      ...current,
      phase: current.projection ? "ready" : "loading",
      transport: "connected",
      coreUnavailable: true,
      disconnectedAt: current.disconnectedAt ?? Date.now(),
    });
  }

  #markTransportDisconnected(): void {
    const current = this.#state;
    this.#setState({
      ...current,
      phase: current.projection ? "ready" : "loading",
      transport: "reconnecting",
      coreUnavailable: false,
      disconnectedAt: current.disconnectedAt ?? Date.now(),
    });
  }
}

const stores = new Map<string, MobileEnvironmentProjectionStore>();

/** Share a single projection store per connection identity (service + environment ID), reusing one stream across Spaces and terminal views. */
export function getEnvironmentProjectionStore(
  connection: EnvironmentConnection,
): MobileEnvironmentProjectionStore {
  let store = stores.get(connection.id);
  if (!store) {
    store = new MobileEnvironmentProjectionStore(connection);
    stores.set(connection.id, store);
  }
  return store;
}

/** Sign-out or unit test cleanup: dispose all shared projection stores and abort streams. */
export function resetEnvironmentProjectionStores(): void {
  for (const store of stores.values()) {
    store.dispose();
  }
  stores.clear();
}
