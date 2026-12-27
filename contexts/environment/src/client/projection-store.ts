import { createKeyedStore, createStore, type KeyedStore } from "@sigo/state";

import type { EnvironmentStreamEvent, ProjectedTerminal } from "../contract.ts";
import { pollProjectionApproval } from "./projection-approval.ts";
import { sameTopologyState, shareProjectionState } from "./projection-index.ts";
import {
  applyStreamEvent,
  disconnectedState,
  indexTerminals,
  hasUnseededProjection,
  isProjectionRefused,
  offlineProjectionState,
  expiredProjectionState,
  scheduleOfflineExpiry,
  retryingProjectionState,
  signedOutProjectionState,
  refusedState,
} from "./projection-store-transitions.ts";
import {
  INITIAL_ENVIRONMENT_PROJECTION,
  type EnvironmentProjectionStoreOptions,
  type EnvironmentProjectionStoreState,
  type EnvironmentRefusal,
  type ProjectionFailure,
  type ProjectionView,
  type StreamCoordinatorConnection,
} from "./projection-store-types.ts";
import { EnvironmentUpdateRequired, updateRecheckDelay } from "./protocol-session.ts";
import { computeEnvironmentStreamRetryDelay, pauseWithWake } from "./stream-recovery.ts";

export * from "./projection-store-types.ts";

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
    if (this.#disposed || this.#blocked || (!options.force && isProjectionRefused(this.#state)))
      return;
    if (options.force && isProjectionRefused(this.#state))
      this.#publish(INITIAL_ENVIRONMENT_PROJECTION);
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
    this.#publish(retryingProjectionState(this.#state));
    if (this.#retainers > 0) this.#start();
  }

  signOut(refusal?: EnvironmentRefusal): void {
    this.#blocked = true;
    this.#stop();
    this.#publish(signedOutProjectionState(refusal));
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
    if (
      !this.#options.retention?.preserveSnapshot &&
      !this.#blocked &&
      !isProjectionRefused(this.#state)
    ) {
      this.#publish(INITIAL_ENVIRONMENT_PROJECTION);
    }
  }

  #start(): void {
    if (this.#blocked || isProjectionRefused(this.#state) || this.#controller || this.#coordinator)
      return;
    if (this.#options.coordinator) {
      this.#coordinator = this.#options.coordinator.start({
        lead: (signal) => this.#startFollowing(signal),
        receive: (state) => {
          if (!this.#blocked && !this.#disposed) this.#publish(state, false);
        },
        reconnect: () => {
          if (isProjectionRefused(this.#state)) this.#publish(INITIAL_ENVIRONMENT_PROJECTION);
          this.#wakeOrStart();
        },
        current: this.getSnapshot,
      });
    } else {
      this.#startFollowing();
    }
  }

  loadOfflineSnapshot(signal: AbortSignal): void {
    if (this.#disposed || this.#blocked || !hasUnseededProjection(this.#state)) return;
    void this.#options.transport
      .loadSnapshot?.(signal)
      .then((cached) => {
        if (cached && !signal.aborted) this.applyOfflineSnapshot(cached.event, cached.savedAt);
      })
      .catch(() => {});
  }

  /** Seed an authorized cached projection before starting its live subscription. */
  applyOfflineSnapshot(event: EnvironmentStreamEvent, savedAt: number): void {
    if (this.#disposed || this.#blocked || !hasUnseededProjection(this.#state)) return;
    const state = offlineProjectionState(this.#state, event, savedAt);
    if (state) this.#publish(state);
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
      this.#snapshotExpiry = scheduleOfflineExpiry(next.offlineSnapshotAt, () =>
        this.#publish(expiredProjectionState(this.#state)),
      );
    }
    const topologyChanged = !sameTopologyState(this.#topology.getState(), next);
    this.#terminals.batch(() => {
      indexTerminals(this.#terminals, current.projection, projection);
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
        const outcome = await pollProjectionApproval(kind.approval, reading, {
          transport: this.#options.transport,
          interval: this.#options.approvalPollMs,
          publish: (state) => this.#publish({ ...state, recoveries: this.#state.recoveries }),
          wait: (delay, signal) => this.#wait(delay, signal),
          classify: (error) => this.#classify(error),
        });
        if (reading.aborted) continue;
        if (outcome instanceof EnvironmentUpdateRequired) {
          if (await this.#waitForUpdate(outcome, ++attempt, reading)) continue;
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
        if (await this.#waitForUpdate(failure, ++attempt, reading)) continue;
        return;
      }
      const delay = computeEnvironmentStreamRetryDelay(attempt, this.#options.retry);
      this.#disconnect(kind.kind === "core_unavailable", failure, ++attempt, delay);
      const woken = await this.#wait(delay, reading);
      if (woken) attempt = 0;
    }
  }

  #apply(event: EnvironmentStreamEvent): boolean {
    const result = applyStreamEvent(this.#state, event, this.#forceSnapshotReset);
    if (result.resync) {
      this.#forceSnapshotReset = true;
      return false;
    }
    this.#forceSnapshotReset = false;
    this.#publish(result.state);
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

  #refuse(reason: EnvironmentRefusal | undefined, error: unknown): void {
    const refusal =
      reason ?? (this.#options.transport.via === "relay" ? "grant_rejected" : undefined);
    this.#publish(refusedState(this.#state, this.#options.transport.via, reason, error));
    if (refusal) this.#options.transport.onRefused?.(refusal);
  }

  #disconnect(
    coreUnavailable: boolean,
    error: unknown,
    attempt: number,
    delay: number | null,
  ): void {
    this.#publish(
      disconnectedState(this.#state, this.#options.transport.via, {
        coreUnavailable,
        error,
        attempt,
        delay,
      }),
    );
  }

  /** Whether to ask an outdated side again, after a pause. */
  async #waitForUpdate(error: unknown, attempt: number, signal: AbortSignal): Promise<boolean> {
    this.#disconnect(false, error, attempt, null);
    const delay = updateRecheckDelay(error);
    if (delay !== undefined) await this.#wait(delay, signal);
    return delay !== undefined;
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
