import type { AccessRefusal, WaitingApproval } from "@sigo/access/client";
import type { ApprovalStatus } from "@sigo/access/contract";
import { createKeyedStore, createStore, offlineSnapshotTtl, type KeyedStore } from "@sigo/state";

import type {
  ClientTransportScope,
  EnvironmentProjectionState,
  EnvironmentStreamEvent,
  ProjectedTerminal,
} from "../contract.ts";
import { sameTopologyState, shareProjectionState, terminalStoreKey } from "./projection-index.ts";
import { EnvironmentUpdateRequired } from "./protocol-session.ts";
import {
  computeEnvironmentStreamRetryDelay,
  DEFAULT_APPROVAL_POLL_MS,
  pauseWithWake,
  reduceEnvironmentStreamEvent,
  type EnvironmentStreamRetryOptions,
} from "./stream-recovery.ts";

export type EnvironmentRefusal = AccessRefusal | "approval_denied";

export type EnvironmentProjectionStatus =
  | "connecting"
  | "ready"
  | "error"
  | "local_unauthorized"
  | "approval"
  | "refused"
  | "disconnected";

export interface EnvironmentApproval {
  readonly waiting: WaitingApproval;
  readonly environmentName: string;
}

export interface EnvironmentProjectionStoreState {
  readonly status: EnvironmentProjectionStatus;
  readonly transportScope: ClientTransportScope;
  readonly coreUnavailable: boolean;
  readonly projection: EnvironmentProjectionState | undefined;
  readonly approval: EnvironmentApproval | undefined;
  readonly refusal: EnvironmentRefusal | undefined;
  readonly updatedAt: number;
  readonly errorUpdatedAt: number;
  readonly disconnectedAt: number;
  readonly error: unknown;
  readonly streamDisconnected: boolean;
  readonly retryAttempt: number;
  readonly nextRetryAt: number | null;
  readonly recoveries: number;
  readonly renewing: boolean;
  readonly offlineSnapshotAt?: number;
}

export const INITIAL_ENVIRONMENT_PROJECTION: EnvironmentProjectionStoreState = {
  status: "connecting",
  transportScope: "reconnecting",
  coreUnavailable: false,
  projection: undefined,
  approval: undefined,
  refusal: undefined,
  updatedAt: 0,
  errorUpdatedAt: 0,
  disconnectedAt: 0,
  error: null,
  streamDisconnected: false,
  retryAttempt: 0,
  nextRetryAt: null,
  recoveries: 0,
  renewing: false,
};

type AccessOutcome =
  | { readonly kind: "joined" }
  | { readonly kind: "approval"; readonly approval: EnvironmentApproval }
  | { readonly kind: "refused"; readonly reason: EnvironmentRefusal };

export type ProjectionFailure =
  | Exclude<AccessOutcome, { kind: "joined" }>
  | {
      readonly kind: "unauthorized";
      readonly renew?: (signal: AbortSignal) => Promise<AccessOutcome>;
    }
  | { readonly kind: "core_unavailable" }
  | { readonly kind: "transport" }
  | { readonly kind: "update_required" };

export interface ProjectionTransport {
  readonly via: "local" | "relay";
  open(
    signal: AbortSignal,
  ): AsyncIterable<EnvironmentStreamEvent> | Promise<AsyncIterable<EnvironmentStreamEvent>>;
  loadSnapshot?(
    signal: AbortSignal,
  ): Promise<{ event: EnvironmentStreamEvent; savedAt: number } | undefined>;
  classify?(error: unknown): ProjectionFailure | Promise<ProjectionFailure>;
  pollApproval?(
    signal: AbortSignal,
    approval: EnvironmentApproval,
  ): Promise<ApprovalStatus | undefined>;
  probeAccess?(signal: AbortSignal): Promise<void>;
  onRefused?(reason: EnvironmentRefusal): void;
}

export interface StreamCoordinatorPort {
  start(handlers: {
    lead(signal: AbortSignal): void;
    receive(state: EnvironmentProjectionStoreState): void;
    reconnect(): void;
    current(): EnvironmentProjectionStoreState;
  }): StreamCoordinatorConnection;
}

interface StreamCoordinatorConnection {
  publish(state: EnvironmentProjectionStoreState): void;
  requestReconnect(): void;
  dispose(): void;
}

export interface EnvironmentProjectionStoreOptions {
  readonly transport: ProjectionTransport;
  readonly coordinator?: StreamCoordinatorPort;
  readonly retention?: {
    readonly graceMs?: number;
    readonly preserveSnapshot?: boolean;
  };
  readonly onFirstRetain?: () => void;
  readonly onDispose?: () => void;
  readonly retry?: EnvironmentStreamRetryOptions;
  readonly approvalPollMs?: number;
  readonly probeTimeoutMs?: number;
}

export interface ProjectionView {
  getState(): EnvironmentProjectionStoreState;
  getInitialState(): EnvironmentProjectionStoreState;
  subscribe(
    listener: (
      state: EnvironmentProjectionStoreState,
      previous: EnvironmentProjectionStoreState,
    ) => void,
  ): () => void;
}

/** Own one Environment's connection and its independently subscribed terminal metadata. */
export class EnvironmentProjectionStore {
  readonly #options: EnvironmentProjectionStoreOptions;
  readonly #view = createStore(() => INITIAL_ENVIRONMENT_PROJECTION);
  readonly #topology = createStore(() => INITIAL_ENVIRONMENT_PROJECTION);
  readonly #terminals = createKeyedStore<string, ProjectedTerminal>({ equals: Object.is });
  #state = INITIAL_ENVIRONMENT_PROJECTION;
  #retainers = 0;
  #snapshotExpiry: ReturnType<typeof setTimeout> | undefined;
  #releaseTimer: ReturnType<typeof setTimeout> | undefined;
  #controller: AbortController | undefined;
  #coordinator: StreamCoordinatorConnection | undefined;
  #cycle: AbortController | undefined;
  #wake: AbortController | undefined;
  #dialing = false;
  #wakePending = false;
  #blocked = false;
  #disposed = false;
  #retired = false;
  #firstRetained = false;
  #forceSnapshotReset = false;

  readonly view: ProjectionView = this.#view;
  readonly topology: ProjectionView = this.#topology;
  readonly terminals: Pick<KeyedStore<string, ProjectedTerminal>, "get" | "subscribe"> =
    this.#terminals;
  readonly getSnapshot = (): EnvironmentProjectionStoreState => this.#state;

  constructor(options: EnvironmentProjectionStoreOptions) {
    this.#options = options;
  }

  retain(): () => void {
    if (this.#disposed) return () => undefined;
    this.#retainers += 1;
    if (!this.#firstRetained) {
      this.#firstRetained = true;
      this.#options.onFirstRetain?.();
    }
    clearTimeout(this.#releaseTimer);
    this.#releaseTimer = undefined;
    this.#start();
    let retained = true;
    return () => {
      if (!retained || this.#disposed) return;
      retained = false;
      if (--this.#retainers !== 0) return;
      if (this.#retired) {
        this.dispose();
        return;
      }
      const graceMs = this.#options.retention?.graceMs ?? 0;
      if (graceMs > 0) this.#releaseTimer = setTimeout(() => this.#release(), graceMs);
      else this.#release();
    };
  }

  reconnect(options: { force?: boolean; probe?: boolean } = {}): void {
    if (this.#disposed || this.#blocked || (!options.force && this.#isRefused())) return;
    if (options.force && this.#isRefused()) this.#publish(INITIAL_ENVIRONMENT_PROJECTION);
    if (options.probe) {
      const { streamDisconnected, status, coreUnavailable } = this.#state;
      if (!streamDisconnected && !coreUnavailable && status !== "error") return;
    }
    if (this.#coordinator) this.#coordinator.requestReconnect();
    else this.#wakeOrStart(options);
  }

  retry(): void {
    if (this.#disposed || this.#blocked) return;
    this.#stop();
    this.#forceSnapshotReset = true;
    const { projection, updatedAt, recoveries, offlineSnapshotAt } = this.#state;
    this.#publish({
      ...INITIAL_ENVIRONMENT_PROJECTION,
      ...(projection && { status: "ready", projection, updatedAt, recoveries, offlineSnapshotAt }),
    });
    if (this.#retainers > 0) this.#start();
  }

  signOut(refusal?: EnvironmentRefusal): void {
    this.#blocked = true;
    this.#stop();
    this.#publish({
      ...INITIAL_ENVIRONMENT_PROJECTION,
      status: refusal ? "refused" : "disconnected",
      refusal,
      transportScope: "unauthorized",
      streamDisconnected: true,
    });
  }

  clearSignOut(): void {
    this.#blocked = false;
    this.#publish(INITIAL_ENVIRONMENT_PROJECTION);
  }

  /** A committed owner has replaced this generation. Existing readers release it on unmount. */
  retire(): void {
    this.#retired = true;
    if (this.#retainers === 0) this.dispose();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    clearTimeout(this.#releaseTimer);
    this.#stop();
    this.#publish(INITIAL_ENVIRONMENT_PROJECTION);
    this.#view.dispose();
    this.#topology.dispose();
    this.#options.onDispose?.();
  }

  #release(): void {
    this.#releaseTimer = undefined;
    this.#stop();
    if (!this.#options.retention?.preserveSnapshot && !this.#blocked && !this.#isRefused()) {
      this.#publish(INITIAL_ENVIRONMENT_PROJECTION);
    }
  }

  #isRefused(): boolean {
    return this.#state.status === "refused" || this.#state.status === "local_unauthorized";
  }

  #start(): void {
    if (this.#blocked || this.#isRefused() || this.#controller || this.#coordinator) return;
    if (this.#options.coordinator) {
      this.#coordinator = this.#options.coordinator.start({
        lead: (signal) => this.#startFollowing(signal),
        receive: (state) => {
          if (!this.#blocked && !this.#disposed) this.#publish(state, false);
        },
        reconnect: () => {
          if (this.#isRefused()) this.#publish(INITIAL_ENVIRONMENT_PROJECTION);
          this.#wakeOrStart();
        },
        current: this.getSnapshot,
      });
    } else {
      this.#startFollowing();
    }
  }

  loadOfflineSnapshot(signal: AbortSignal): void {
    if (this.#disposed || this.#blocked || this.#state.projection || this.#isRefused()) return;
    void this.#options.transport
      .loadSnapshot?.(signal)
      .then((cached) => {
        if (cached && !signal.aborted) this.applyOfflineSnapshot(cached.event, cached.savedAt);
      })
      .catch(() => {});
  }

  /** Seed an authorized cached projection before starting its live subscription. */
  applyOfflineSnapshot(event: EnvironmentStreamEvent, savedAt: number): void {
    if (
      this.#disposed ||
      this.#blocked ||
      this.#state.projection ||
      this.#isRefused() ||
      this.#state.status === "approval" ||
      this.#state.status === "disconnected" ||
      savedAt + offlineSnapshotTtl <= Date.now()
    )
      return;
    const applied = reduceEnvironmentStreamEvent(undefined, event);
    if (applied.kind === "resync") return;
    this.#publish({
      ...this.#state,
      status: "ready",
      projection: applied.state,
      offlineSnapshotAt: savedAt,
      updatedAt: savedAt,
      transportScope: "reconnecting",
      streamDisconnected: true,
    });
  }

  #startFollowing(leader?: AbortSignal): void {
    this.#controller?.abort();
    const controller = new AbortController();
    this.#controller = controller;
    const signal = leader ? AbortSignal.any([controller.signal, leader]) : controller.signal;
    this.loadOfflineSnapshot(signal);
    void this.#follow(signal).finally(() => {
      if (this.#controller === controller) this.#controller = undefined;
    });
  }

  #stop(): void {
    this.#coordinator?.dispose();
    this.#coordinator = undefined;
    this.#controller?.abort();
    this.#controller = undefined;
    this.#wake?.abort();
    this.#wake = undefined;
    this.#cycle = undefined;
    this.#dialing = false;
    this.#wakePending = false;
  }

  #wakeOrStart(options: { force?: boolean } = {}): void {
    if (this.#wake) this.#wake.abort();
    else if (this.#controller) {
      if (options.force && !this.#dialing) this.#cycle?.abort();
      this.#wakePending = true;
    } else if (this.#retainers > 0) {
      if (this.#coordinator) this.#startFollowing();
      else this.#start();
    }
  }

  #publish(raw: EnvironmentProjectionStoreState, broadcast = true): void {
    const current = this.#state;
    const projection = shareProjectionState(current.projection, raw.projection, (key) =>
      this.#terminals.get(key),
    );
    const next = projection === raw.projection ? raw : { ...raw, projection };
    this.#state = next;
    if (next.offlineSnapshotAt !== current.offlineSnapshotAt) {
      clearTimeout(this.#snapshotExpiry);
      this.#snapshotExpiry = undefined;
      if (next.offlineSnapshotAt !== undefined) {
        this.#snapshotExpiry = setTimeout(
          () => {
            this.#publish({
              ...INITIAL_ENVIRONMENT_PROJECTION,
              transportScope: this.#state.transportScope,
              streamDisconnected: true,
            });
          },
          Math.max(0, next.offlineSnapshotAt + offlineSnapshotTtl - Date.now()),
        );
      }
    }
    const topologyChanged = !sameTopologyState(this.#topology.getState(), next);
    this.#terminals.batch(() => {
      this.#indexTerminals(current.projection, projection);
      if (topologyChanged) this.#topology.setState(next, true);
      if (
        topologyChanged ||
        current.projection?.directory !== projection?.directory ||
        current.projection?.machines !== projection?.machines
      ) {
        this.#view.setState(next, true);
      }
    });
    if (broadcast) this.#coordinator?.publish(next);
  }

  #indexTerminals(
    previous: EnvironmentProjectionState | undefined,
    next: EnvironmentProjectionState | undefined,
  ): void {
    if (previous?.directory === next?.directory) return;
    if (!next) {
      this.#terminals.clear();
      return;
    }
    const previousCores = new Map(previous?.directory.cores.map((core) => [core.coreId, core]));
    for (const core of next.directory.cores) {
      const old = previousCores.get(core.coreId);
      previousCores.delete(core.coreId);
      if (old?.terminals === core.terminals) continue;
      const removed = new Set(old?.terminals.map(({ address }) => address));
      for (const terminal of core.terminals) {
        removed.delete(terminal.address);
        this.#terminals.set(terminalStoreKey(core.coreId, terminal.address), terminal);
      }
      for (const address of removed) this.#terminals.delete(terminalStoreKey(core.coreId, address));
    }
    for (const core of previousCores.values()) {
      for (const terminal of core.terminals)
        this.#terminals.delete(terminalStoreKey(core.coreId, terminal.address));
    }
  }

  async #follow(signal: AbortSignal): Promise<void> {
    let attempt = 0;
    let justJoined = false;
    let immediateEofProbe = false;
    while (!signal.aborted) {
      const cycle = new AbortController();
      this.#cycle = cycle;
      const reading = AbortSignal.any([signal, cycle.signal]);
      let failure: unknown;
      let kind: ProjectionFailure;
      let hasFrame = false;
      let reachedEnd = false;
      try {
        this.#dialing = true;
        const stream = await this.#options.transport.open(reading);
        this.#dialing = false;
        let resync = false;
        for await (const event of stream) {
          if (reading.aborted) break;
          attempt = 0;
          justJoined = false;
          immediateEofProbe = false;
          hasFrame = true;
          if (!this.#apply(event)) {
            resync = true;
            break;
          }
        }
        if (cycle.signal.aborted || resync) {
          attempt = 0;
          continue;
        }
        if (signal.aborted) return;
        reachedEnd = true;
        if (!this.#options.transport.probeAccess && !immediateEofProbe) {
          // Reopening the stream with the last lease checks authorization on clients without a separate probe.
          immediateEofProbe = true;
          continue;
        }
        kind = { kind: "transport" };
      } catch (error) {
        this.#dialing = false;
        if (reading.aborted) continue;
        failure = error;
        kind = await this.#classify(error);
      }
      if (reading.aborted) continue;
      if (reachedEnd || (hasFrame && kind.kind === "transport")) {
        const access = await this.#probeAccess(reading);
        if (reading.aborted) continue;
        if (access) {
          kind = access.kind;
          failure = access.error;
        }
      }

      if (kind.kind === "unauthorized" && kind.renew && !justJoined) {
        this.#publish({ ...this.#state, renewing: true });
        try {
          const outcome = await kind.renew(reading);
          if (reading.aborted) continue;
          if (outcome.kind === "joined") {
            justJoined = true;
            attempt = 0;
            continue;
          }
          kind = outcome;
        } catch (error) {
          failure = error;
          kind = await this.#classify(error);
          if (reading.aborted) continue;
        }
      }
      if (kind.kind === "refused" || kind.kind === "unauthorized") {
        this.#refuse(kind.kind === "refused" ? kind.reason : undefined, failure);
        return;
      }
      if (kind.kind === "approval") {
        const outcome = await this.#pollApproval(kind.approval, reading);
        if (reading.aborted) continue;
        if (outcome instanceof EnvironmentUpdateRequired) {
          this.#disconnect(false, outcome, ++attempt, null);
          return;
        }
        if (outcome) {
          this.#refuse(outcome, null);
          return;
        }
        attempt = 0;
        continue;
      }

      if (kind.kind === "update_required") {
        this.#disconnect(false, failure, ++attempt, null);
        return;
      }
      const delay = computeEnvironmentStreamRetryDelay(attempt, this.#options.retry);
      this.#disconnect(kind.kind === "core_unavailable", failure, ++attempt, delay);
      const woken = await this.#wait(delay, reading);
      if (woken) attempt = 0;
    }
  }

  #apply(event: EnvironmentStreamEvent): boolean {
    const current = this.#state;
    const result = reduceEnvironmentStreamEvent(current.projection, event, {
      forceReset: this.#forceSnapshotReset,
      hadDisconnection: current.streamDisconnected || current.coreUnavailable,
    });
    if (result.kind === "resync") {
      this.#forceSnapshotReset = true;
      return false;
    }
    this.#forceSnapshotReset = false;
    this.#publish({
      ...INITIAL_ENVIRONMENT_PROJECTION,
      status: "ready",
      transportScope: "connected",
      projection: result.state,
      updatedAt: Date.now(),
      errorUpdatedAt: current.errorUpdatedAt,
      recoveries: current.recoveries + Number(result.recovered && current.projection !== undefined),
    });
    return true;
  }

  async #probeAccess(
    signal: AbortSignal,
  ): Promise<{ kind: ProjectionFailure; error: unknown } | undefined> {
    try {
      await this.#options.transport.probeAccess?.(
        AbortSignal.any([signal, AbortSignal.timeout(this.#options.probeTimeoutMs ?? 4_000)]),
      );
      return undefined;
    } catch (error) {
      return { kind: await this.#classify(error), error };
    }
  }

  async #classify(error: unknown): Promise<ProjectionFailure> {
    if (error instanceof EnvironmentUpdateRequired) return { kind: "update_required" };
    return (await this.#options.transport.classify?.(error)) ?? { kind: "transport" };
  }

  async #pollApproval(
    approval: EnvironmentApproval,
    signal: AbortSignal,
  ): Promise<EnvironmentRefusal | EnvironmentUpdateRequired | undefined> {
    let expiresAt = approval.waiting.expiresAt;
    while (!signal.aborted) {
      this.#publish({
        ...INITIAL_ENVIRONMENT_PROJECTION,
        status: "approval",
        transportScope: "unauthorized",
        approval: { ...approval, waiting: { ...approval.waiting, expiresAt } },
        updatedAt: Date.now(),
        streamDisconnected: true,
        recoveries: this.#state.recoveries,
      });
      await this.#wait(this.#options.approvalPollMs ?? DEFAULT_APPROVAL_POLL_MS, signal);
      if (signal.aborted) return undefined;
      try {
        const status = await this.#options.transport.pollApproval?.(signal, approval);
        if (!status || status.state === "approved" || status.state === "expired") return undefined;
        if (status.state === "denied") return "approval_denied";
        expiresAt = status.expiresAt;
      } catch (error) {
        if (error instanceof EnvironmentUpdateRequired) return error;
        const result = await this.#classify(error);
        if (result.kind === "unauthorized") return "grant_rejected";
        if (result.kind === "refused") return result.reason;
      }
    }
    return undefined;
  }

  #refuse(reason: EnvironmentRefusal | undefined, error: unknown): void {
    const via = this.#options.transport.via;
    const refusal = reason ?? (via === "relay" ? "grant_rejected" : undefined);
    this.#publish({
      ...INITIAL_ENVIRONMENT_PROJECTION,
      status: refusal ? "refused" : "local_unauthorized",
      transportScope: "unauthorized",
      refusal,
      error,
      errorUpdatedAt: Date.now(),
      disconnectedAt: Date.now(),
      streamDisconnected: true,
      recoveries: this.#state.recoveries,
    });
    if (refusal) this.#options.transport.onRefused?.(refusal);
  }

  #disconnect(
    coreUnavailable: boolean,
    error: unknown,
    attempt: number,
    delay: number | null,
  ): void {
    const current = this.#state;
    const now = Date.now();
    this.#publish({
      ...current,
      status: current.projection ? "ready" : coreUnavailable ? "connecting" : "error",
      transportScope: coreUnavailable
        ? "connected"
        : this.#options.transport.via === "local"
          ? "host_daemon_unavailable"
          : "relay_disconnected",
      coreUnavailable,
      error,
      errorUpdatedAt: now,
      disconnectedAt: current.disconnectedAt || now,
      streamDisconnected: !coreUnavailable,
      retryAttempt: attempt,
      nextRetryAt: delay === null ? null : now + delay,
      renewing: false,
    });
  }

  async #wait(delay: number, signal: AbortSignal): Promise<boolean> {
    if (this.#wakePending) {
      this.#wakePending = false;
      return true;
    }
    const wake = new AbortController();
    this.#wake = wake;
    await pauseWithWake(delay, signal, wake.signal);
    if (this.#wake === wake) this.#wake = undefined;
    return wake.signal.aborted;
  }
}

export function createEnvironmentProjectionStore(
  options: EnvironmentProjectionStoreOptions,
): EnvironmentProjectionStore {
  return new EnvironmentProjectionStore(options);
}
