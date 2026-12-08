import {
  computeEnvironmentStreamRetryDelay,
  DEFAULT_APPROVAL_POLL_MS,
  isLocalCoreDisconnected,
  pauseWithWake,
  reduceEnvironmentStreamEvent,
} from "@sigo/environment/client";
import {
  CORE_POWER_PATH,
  ENVIRONMENT_STREAM_PATH,
  readEnvironmentStreamEvents,
  type ClientTransportScope,
  type EnvironmentProjectionState,
} from "@sigo/environment/contract";
import { useQueryClient } from "@tanstack/react-query";
import { HTTPError } from "ky";
import { useEffect, useSyncExternalStore } from "react";

import { disposeFilesChannelClient } from "../files/files-channel-registry.ts";
import { clearEnvironmentFilesSnapshots } from "../files/files-snapshot-idb.ts";
import { getOrCreateDeviceKey } from "./device-key.ts";
import { proveDevice } from "./device-proof.ts";
import {
  environmentKey,
  joinSession,
  leaseSession,
  type EnvironmentClient,
  type EnvironmentLease,
} from "./environment-api.ts";
import {
  sameTopologyState,
  shareProjectionState,
  TerminalProjectionSlice,
} from "./environment-projection-index.ts";
import {
  startLocalStreamCoordinator,
  supportsLocalStreamCoordinator,
  type LocalStreamCoordinator,
  type SharedLocalProjectionState,
} from "./local-stream-leader.ts";
import {
  clearWaitingApproval,
  loadWaitingApproval,
  readApprovalStatus,
  remoteRefusal,
  type RemoteRefusal,
  type WaitingApproval,
} from "./remote-access.ts";

/** Grace period after the last subscriber unmounts to keep the stream open across re-renders/route transitions. */
const RELEASE_MS = 2_000;

export type EnvironmentProjectionStatus =
  | "connecting"
  | "ready"
  | "error"
  | "local_unauthorized"
  | "approval"
  | "refused"
  | "disconnected";

export interface EnvironmentProjectionStoreState {
  readonly status: EnvironmentProjectionStatus;
  readonly transportScope: ClientTransportScope;
  readonly coreUnavailable: boolean;
  readonly projection: EnvironmentProjectionState | undefined;
  readonly approval:
    | { readonly waiting: WaitingApproval; readonly environmentName: string }
    | undefined;
  readonly refusal: RemoteRefusal | undefined;
  readonly updatedAt: number;
  readonly errorUpdatedAt: number;
  readonly disconnectedAt: number;
  readonly error: unknown;
  readonly streamDisconnected: boolean;
  readonly retryAttempt: number;
  readonly nextRetryAt: number | null;
  readonly recoveries: number;
  readonly renewing: boolean;
}

const INITIAL_STATE: EnvironmentProjectionStoreState = {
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

interface ProjectionStore {
  state: EnvironmentProjectionStoreState;
  topologyState: EnvironmentProjectionStoreState;
  terminalSlice: TerminalProjectionSlice;
  listeners: Set<() => void>;
  topologyListeners: Set<() => void>;
  controller: AbortController | undefined;
  coordinator: LocalStreamCoordinator | undefined;
  releaseTimer: ReturnType<typeof setTimeout> | undefined;
  activeCycle: AbortController | undefined;
  sleepWake: AbortController | undefined;
  dialing: boolean;
  wakePending: boolean;
  resetBackoff: boolean;
  host: boolean;
  client: EnvironmentClient;
}

const stores = new Map<string, ProjectionStore>();
const signedOut = new Set<string>();
const renewingListeners = new Set<() => void>();
let renewingCount = 0;
let storeSnapshotVersion = 0;
let topologySnapshotVersion = 0;

function hasStoreSubscribers(store: ProjectionStore): boolean {
  return (
    store.listeners.size > 0 ||
    store.topologyListeners.size > 0 ||
    store.terminalSlice.hasSubscribers
  );
}

function notifyRenewing(): void {
  let count = 0;
  for (const store of stores.values()) {
    if (store.state.renewing) count += 1;
  }
  if (count === renewingCount) return;
  renewingCount = count;
  for (const listener of renewingListeners) listener();
}

export function isEnvironmentSignedOut(client: EnvironmentClient): boolean {
  return signedOut.has(environmentKey(client.target));
}

/** Pure read-only snapshot getter for render: must not create or mutate external stores. */
function readStoreState(client: EnvironmentClient): EnvironmentProjectionStoreState {
  return stores.get(environmentKey(client.target))?.state ?? INITIAL_STATE;
}

function readTopologyStoreState(client: EnvironmentClient): EnvironmentProjectionStoreState {
  return stores.get(environmentKey(client.target))?.topologyState ?? INITIAL_STATE;
}

/** Internal read-only slice accessor shared with `environment-terminal-store.ts`. */
export function peekTerminalProjectionSlice(
  client: EnvironmentClient,
): TerminalProjectionSlice | undefined {
  return stores.get(environmentKey(client.target))?.terminalSlice;
}

/** Syncs client/host bindings on an existing store (called only inside subscribe/effect, never during render). */
function syncStoreBinding(client: EnvironmentClient, host: boolean): void {
  const existing = stores.get(environmentKey(client.target));
  if (!existing) return;
  existing.client = client;
  existing.host = host;
}

function getStore(client: EnvironmentClient, host: boolean): ProjectionStore {
  const key = environmentKey(client.target);
  let store = stores.get(key);
  if (!store) {
    store = {
      state: INITIAL_STATE,
      topologyState: INITIAL_STATE,
      terminalSlice: new TerminalProjectionSlice(),
      listeners: new Set(),
      topologyListeners: new Set(),
      controller: undefined,
      coordinator: undefined,
      releaseTimer: undefined,
      activeCycle: undefined,
      sleepWake: undefined,
      dialing: false,
      wakePending: false,
      resetBackoff: false,
      host,
      client,
    };
    stores.set(key, store);
  } else {
    store.client = client;
    store.host = host;
  }
  return store;
}

function toSharedLocalState(
  state: EnvironmentProjectionStoreState,
): SharedLocalProjectionState | undefined {
  if (
    state.status !== "connecting" &&
    state.status !== "ready" &&
    state.status !== "error" &&
    state.status !== "local_unauthorized"
  ) {
    return undefined;
  }
  return {
    status: state.status,
    transportScope: state.transportScope,
    coreUnavailable: state.coreUnavailable,
    ...(state.projection !== undefined && { projection: state.projection }),
    updatedAt: state.updatedAt,
    errorUpdatedAt: state.errorUpdatedAt,
    disconnectedAt: state.disconnectedAt,
    errorMessage: state.error instanceof Error ? state.error.message : null,
    streamDisconnected: state.streamDisconnected,
    retryAttempt: state.retryAttempt,
    nextRetryAt: state.nextRetryAt,
    recoveries: state.recoveries,
  };
}

function updateStore(
  store: ProjectionStore,
  updater: (current: EnvironmentProjectionStoreState) => EnvironmentProjectionStoreState,
  broadcast = true,
): void {
  const rawNext = updater(store.state);
  if (rawNext === store.state) return;
  const sharedProjection = shareProjectionState(
    store.state.projection,
    rawNext.projection,
    store.terminalSlice.terminals,
  );
  const next =
    sharedProjection === rawNext.projection
      ? rawNext
      : { ...rawNext, projection: sharedProjection };

  // When structural sharing shows every terminal field and topology state is identical (e.g. a no-op terminal_upsert
  // where only revision/updatedAt advanced), advance store.state silently so stream revision tracking stays in sync
  // without notifying any UI subscribers.
  if (
    next.projection !== undefined &&
    store.state.projection !== undefined &&
    next.projection.directory === store.state.projection.directory &&
    sameTopologyState(store.state, next)
  ) {
    store.state = next;
    if (broadcast && store.coordinator) {
      const shared = toSharedLocalState(next);
      if (shared) store.coordinator.broadcast(shared);
    }
    return;
  }

  const prevProjection = store.state.projection;
  const renewingChanged = next.renewing !== store.state.renewing;
  const changedKeys = store.terminalSlice.applyProjection(prevProjection, next.projection);
  const topologyChanged = !sameTopologyState(store.topologyState, next);

  store.state = next;
  if (topologyChanged) {
    store.topologyState = next;
    topologySnapshotVersion += 1;
  }
  storeSnapshotVersion += 1;

  if (broadcast && store.coordinator) {
    const shared = toSharedLocalState(next);
    if (shared) store.coordinator.broadcast(shared);
  }
  if (renewingChanged) notifyRenewing();
  for (const listener of store.listeners) listener();
  if (topologyChanged) {
    for (const listener of store.topologyListeners) listener();
  }
  store.terminalSlice.notifyChanged(changedKeys);
}

async function* decodeStreamChunks(
  body: ReadableStream<Uint8Array<ArrayBuffer>>,
  signal: AbortSignal,
): AsyncGenerator<string> {
  const reader = body.pipeThrough(new TextDecoderStream(), { signal }).getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function isCoreUnavailableResponse(error: unknown): Promise<boolean> {
  if (!(error instanceof HTTPError) || error.response.status !== 503) return false;
  const body: unknown = await error.response
    .clone()
    .json()
    .catch(() => undefined);
  return (
    typeof body === "object" &&
    body !== null &&
    "error" in body &&
    body.error === "core_unavailable"
  );
}

function isHttpStatus(error: unknown, status: number): boolean {
  return error instanceof HTTPError && error.response.status === status;
}

type RelayJoinOutcome =
  | { readonly kind: "joined" }
  | {
      readonly kind: "approval";
      readonly waiting: WaitingApproval;
      readonly environmentName: string;
    }
  | { readonly kind: "refused"; readonly reason: RemoteRefusal };

async function resolveRelayAccess(
  client: EnvironmentClient,
  signal: AbortSignal,
  /** Lease the rejected stream request used: skip joining when another join already replaced its session. */
  stale: EnvironmentLease,
): Promise<RelayJoinOutcome> {
  const remote = client.target;
  if (remote.via !== "relay" || !client.connection) {
    throw new Error("Missing remote environment connection.");
  }
  const waiting = loadWaitingApproval(remote);
  if (waiting) {
    const status = await readApprovalStatus(client, signal);
    if (status.state === "approved") {
      clearWaitingApproval(remote);
      return { kind: "joined" };
    }
    if (status.state === "pending") {
      const { name } = await client.connection.environment();
      return {
        kind: "approval",
        waiting: { ...waiting, expiresAt: status.expiresAt },
        environmentName: name,
      };
    }
    if (status.state === "denied") {
      // Keep this tab's pending approval record so a refresh still queries `/api/approval` and shows `approval_denied` instead of falling back to `/api/grant` and misreporting `device_revoked`.
      return { kind: "refused", reason: "approval_denied" };
    }
    clearWaitingApproval(remote);
  }
  try {
    const pending = await joinSession(client, signal, stale);
    if (pending) {
      const { name } = await client.connection.environment();
      return { kind: "approval", waiting: pending, environmentName: name };
    }
    return { kind: "joined" };
  } catch (error) {
    const reason = remoteRefusal(error);
    if (reason) return { kind: "refused", reason };
    throw error;
  }
}

function setRefused(store: ProjectionStore, reason: RemoteRefusal, error: unknown): void {
  if (reason === "device_revoked" || reason === "approval_denied") {
    disposeFilesChannelClient(store.client);
    void clearEnvironmentFilesSnapshots(store.client.target.environmentId);
  }
  updateStore(store, (current) => ({
    ...current,
    status: "refused",
    transportScope: "unauthorized",
    coreUnavailable: false,
    projection: undefined,
    approval: undefined,
    refusal: reason,
    error,
    errorUpdatedAt: Date.now(),
    streamDisconnected: true,
    retryAttempt: 0,
    nextRetryAt: null,
    renewing: false,
  }));
}

function setLocalUnauthorized(store: ProjectionStore, error: unknown): void {
  updateStore(store, (current) => ({
    ...current,
    status: "local_unauthorized",
    transportScope: "unauthorized",
    coreUnavailable: false,
    projection: undefined,
    approval: undefined,
    refusal: undefined,
    error,
    errorUpdatedAt: Date.now(),
    streamDisconnected: true,
    retryAttempt: 0,
    nextRetryAt: null,
    renewing: false,
  }));
}

async function openProjectionStream(
  lease: EnvironmentLease,
  signal: AbortSignal,
): Promise<ReadableStream<Uint8Array<ArrayBuffer>>> {
  const { client } = lease;
  const proof =
    client.target.via === "relay"
      ? await proveDevice(lease, "directory", await getOrCreateDeviceKey(client.keyScope), signal)
      : {};
  const response = await lease.api.post(ENVIRONMENT_STREAM_PATH, {
    json: proof,
    signal,
    timeout: false,
  });
  if (!response.body) throw new Error("Missing environment projection stream body.");
  return response.body;
}

async function followProjection(store: ProjectionStore, signal: AbortSignal): Promise<void> {
  let attempt = 0;
  let justJoined = false;

  while (!signal.aborted) {
    const client = store.client;
    const identity = environmentKey(client.target);
    if (signedOut.has(identity)) {
      updateStore(store, (current) => ({
        ...current,
        status: "disconnected",
        transportScope: "unauthorized",
        coreUnavailable: false,
        projection: undefined,
        approval: undefined,
        refusal: undefined,
        streamDisconnected: true,
        retryAttempt: 0,
        nextRetryAt: null,
        renewing: false,
      }));
      return;
    }

    if (store.resetBackoff) {
      attempt = 0;
      store.resetBackoff = false;
    }
    store.wakePending = false;
    const cycle = new AbortController();
    store.activeCycle = cycle;
    const reading = AbortSignal.any([signal, cycle.signal]);
    // Directory challenge and stream share one session; a 401 on it only rejoins if that session is still current.
    const lease = leaseSession(client);

    let resyncImmediate = false;
    let streamClosedCleanly = false;
    try {
      store.dialing = true;
      let body: ReadableStream<Uint8Array<ArrayBuffer>>;
      try {
        body = await openProjectionStream(lease, reading);
      } finally {
        store.dialing = false;
      }
      justJoined = false;

      for await (const event of readEnvironmentStreamEvents(decodeStreamChunks(body, reading))) {
        if (signal.aborted) return;
        attempt = 0;
        const reduced = reduceEnvironmentStreamEvent(store.state.projection, event, {
          hadDisconnection: store.state.streamDisconnected || store.state.coreUnavailable,
        });
        if (reduced.kind === "resync") {
          resyncImmediate = true;
          break;
        }
        const nextProjection = reduced.state;
        const now = Date.now();
        updateStore(store, (current) => {
          const recovered = reduced.recovered && current.projection !== undefined;
          return {
            status: "ready",
            transportScope: "connected",
            coreUnavailable: false,
            projection: nextProjection,
            approval: undefined,
            refusal: undefined,
            updatedAt: now,
            errorUpdatedAt: current.errorUpdatedAt,
            disconnectedAt: 0,
            error: null,
            streamDisconnected: false,
            retryAttempt: 0,
            nextRetryAt: null,
            recoveries: recovered ? current.recoveries + 1 : current.recoveries,
            renewing: false,
          };
        });
      }
      if (!signal.aborted && !cycle.signal.aborted && !resyncImmediate) {
        streamClosedCleanly = true;
      }
    } catch (error) {
      if (signal.aborted) return;
      if (cycle.signal.aborted) continue;

      if (client.target.via === "local" && isHttpStatus(error, 403)) {
        setLocalUnauthorized(store, error);
        return;
      }

      let failure: unknown = error;
      if (client.target.via === "relay") {
        const refusal = remoteRefusal(failure);
        if (refusal) {
          setRefused(store, refusal, failure);
          return;
        }
        if (isHttpStatus(failure, 403)) {
          setRefused(store, "grant_rejected", failure);
          return;
        }
        if (isHttpStatus(failure, 401)) {
          if (justJoined) {
            setRefused(store, "grant_rejected", failure);
            return;
          }
          const outcome = await handleRelayUnauthorized(store, lease, signal, cycle.signal);
          if (signal.aborted) return;
          if (cycle.signal.aborted) continue;
          if (outcome === "stop") return;
          if (outcome === "joined") {
            justJoined = true;
            attempt = 0;
            continue;
          }
          if (outcome === "retry-approval") {
            attempt = 0;
            continue;
          }
          // Transient network failure while renewing the session; fall back to unified transport backoff below.
          failure = outcome.error;
        }
      }

      const coreUnavailable = await isCoreUnavailableResponse(failure);
      const delay = computeEnvironmentStreamRetryDelay(attempt);
      const now = Date.now();
      const nextRetryAt = now + delay;
      const transportScope: ClientTransportScope = coreUnavailable
        ? "connected"
        : client.target.via === "local"
          ? "companion_unavailable"
          : "relay_disconnected";

      updateStore(store, (current) => ({
        ...current,
        status: current.projection ? "ready" : "error",
        transportScope,
        coreUnavailable,
        error: failure,
        errorUpdatedAt: now,
        disconnectedAt: current.disconnectedAt || now,
        streamDisconnected: !coreUnavailable,
        retryAttempt: attempt + 1,
        nextRetryAt,
        renewing: false,
      }));

      attempt += 1;
      if (store.wakePending || store.resetBackoff) {
        store.wakePending = false;
        if (store.resetBackoff) {
          attempt = 0;
          store.resetBackoff = false;
        }
        continue;
      }
      const waitWake = new AbortController();
      store.sleepWake = waitWake;
      await pauseWithWake(delay, signal, waitWake.signal);
      if (store.sleepWake === waitWake) store.sleepWake = undefined;
      store.wakePending = false;
      if (store.resetBackoff) {
        attempt = 0;
        store.resetBackoff = false;
      }
      continue;
    } finally {
      store.dialing = false;
      if (store.activeCycle === cycle) store.activeCycle = undefined;
    }

    if (signal.aborted) return;
    if (resyncImmediate || streamClosedCleanly) {
      // Sequence gap or clean server close (including Access revocation): reconnect immediately to converge or detect authorization loss.
      attempt = 0;
      continue;
    }
    if (cycle.signal.aborted) continue;
  }
}

async function handleRelayUnauthorized(
  store: ProjectionStore,
  stale: EnvironmentLease,
  signal: AbortSignal,
  cycleSignal: AbortSignal,
): Promise<
  "joined" | "retry-approval" | "stop" | { readonly kind: "error"; readonly error: unknown }
> {
  const reading = AbortSignal.any([signal, cycleSignal]);
  updateStore(store, (current) => ({ ...current, renewing: true }));
  try {
    const outcome = await resolveRelayAccess(stale.client, reading, stale);
    if (reading.aborted) return "stop";
    if (outcome.kind === "refused") {
      setRefused(store, outcome.reason, null);
      return "stop";
    }
    if (outcome.kind === "approval") {
      updateStore(store, (current) => ({
        ...current,
        status: "approval",
        transportScope: "unauthorized",
        coreUnavailable: false,
        projection: undefined,
        approval: { waiting: outcome.waiting, environmentName: outcome.environmentName },
        refusal: undefined,
        updatedAt: Date.now(),
        error: null,
        streamDisconnected: true,
        retryAttempt: 0,
        nextRetryAt: null,
        renewing: false,
      }));
      const waitWake = new AbortController();
      store.sleepWake = waitWake;
      await pauseWithWake(
        DEFAULT_APPROVAL_POLL_MS,
        signal,
        AbortSignal.any([cycleSignal, waitWake.signal]),
      );
      if (store.sleepWake === waitWake) store.sleepWake = undefined;
      return "retry-approval";
    }
    return "joined";
  } catch (error) {
    if (reading.aborted) return "stop";
    const refusal = remoteRefusal(error);
    if (refusal) {
      setRefused(store, refusal, error);
      return "stop";
    }
    updateStore(store, (current) => ({ ...current, renewing: false }));
    return { kind: "error", error };
  }
}

function startStoreLoop(store: ProjectionStore): void {
  if (store.controller || store.coordinator) return;
  const { client, host } = store;

  // Multiple local browser tabs share a single stream via a same-origin exclusive lock + BroadcastChannel to protect the HTTP/1.1 6-connection pool.
  if (!host && client.target.via === "local" && supportsLocalStreamCoordinator()) {
    store.coordinator = startLocalStreamCoordinator(client.target.environmentId, {
      onBecomeLeader(leaderSignal) {
        if (store.controller) store.controller.abort();
        const controller = new AbortController();
        store.controller = controller;
        const combined = AbortSignal.any([leaderSignal, controller.signal]);
        void followProjection(store, combined).finally(() => {
          if (store.controller === controller) store.controller = undefined;
        });
      },
      onRemoteState(shared) {
        updateStore(
          store,
          (current) => ({
            ...current,
            status: shared.status,
            transportScope: shared.transportScope,
            coreUnavailable: shared.coreUnavailable,
            projection: shared.projection,
            updatedAt: shared.updatedAt,
            errorUpdatedAt: shared.errorUpdatedAt,
            disconnectedAt: shared.disconnectedAt,
            error: shared.errorMessage ? new Error(shared.errorMessage) : null,
            streamDisconnected: shared.streamDisconnected,
            retryAttempt: shared.retryAttempt,
            nextRetryAt: shared.nextRetryAt,
            recoveries: shared.recoveries,
          }),
          false,
        );
      },
      onReconnectRequest() {
        restartOrWakeStore(store);
      },
      getCurrentState() {
        return toSharedLocalState(store.state);
      },
    });
    return;
  }

  const controller = new AbortController();
  store.controller = controller;
  void followProjection(store, controller.signal).finally(() => {
    if (store.controller === controller) store.controller = undefined;
  });
}

function stopStoreLoop(store: ProjectionStore): void {
  store.coordinator?.dispose();
  store.coordinator = undefined;
  store.controller?.abort();
  store.controller = undefined;
  store.activeCycle?.abort();
  store.activeCycle = undefined;
  store.sleepWake?.abort();
  store.sleepWake = undefined;
  store.dialing = false;
  store.wakePending = false;
  store.resetBackoff = false;
}

function wakeStoreBackoff(store: ProjectionStore, resetBackoff: boolean): void {
  if (resetBackoff) store.resetBackoff = true;
  if (store.sleepWake) {
    store.sleepWake.abort();
    return;
  }
  if (store.controller) {
    store.wakePending = true;
  }
}

function restartOrWakeStore(store: ProjectionStore, options: { force?: boolean } = {}): void {
  if (store.controller) {
    store.resetBackoff = true;
    if (store.sleepWake) {
      store.sleepWake.abort();
      return;
    }
    if (options.force && !store.dialing) {
      store.activeCycle?.abort();
      return;
    }
    store.wakePending = true;
    return;
  }
  if (hasStoreSubscribers(store)) {
    startStoreLoop(store);
  }
}

function retainStore(store: ProjectionStore): void {
  if (store.releaseTimer) {
    clearTimeout(store.releaseTimer);
    store.releaseTimer = undefined;
  }
  startStoreLoop(store);
}

function scheduleStoreRelease(store: ProjectionStore): void {
  if (hasStoreSubscribers(store) || store.releaseTimer) return;
  store.releaseTimer = setTimeout(() => {
    if (hasStoreSubscribers(store)) return;
    stopStoreLoop(store);
    store.releaseTimer = undefined;
    store.state = INITIAL_STATE;
    store.topologyState = INITIAL_STATE;
    store.terminalSlice.reset();
    notifyRenewing();
  }, RELEASE_MS);
}

function subscribeProjection(
  client: EnvironmentClient,
  host: boolean,
  listener: () => void,
): () => void {
  const store = getStore(client, host);
  store.listeners.add(listener);
  retainStore(store);
  return () => {
    store.listeners.delete(listener);
    scheduleStoreRelease(store);
  };
}

function subscribeTopology(
  client: EnvironmentClient,
  host: boolean,
  listener: () => void,
): () => void {
  const store = getStore(client, host);
  store.topologyListeners.add(listener);
  retainStore(store);
  return () => {
    store.topologyListeners.delete(listener);
    scheduleStoreRelease(store);
  };
}

/** Internal subscription helper shared with `environment-terminal-store.ts`. */
export function subscribeTerminalProjectionKeys(
  client: EnvironmentClient,
  keys: readonly string[],
  listener: () => void,
): () => void {
  if (keys.length === 0) return () => undefined;
  const existing = stores.get(environmentKey(client.target));
  const store = getStore(client, existing?.host ?? false);
  return store.terminalSlice.subscribeKeys(
    keys,
    listener,
    () => retainStore(store),
    () => scheduleStoreRelease(store),
  );
}

/** Reads the cached live Environment projection (reused by route/scene prewarming without calling `/api/terminals`). */
export function getCachedEnvironmentProjection(
  client: EnvironmentClient,
): EnvironmentProjectionState | undefined {
  return stores.get(environmentKey(client.target))?.state.projection;
}

/** Marks the computer as explicitly signed out by the user: stops the Environment projection stream, clears protected directory data, and halts auto-reconnect. */
export function markEnvironmentSignedOut(client: EnvironmentClient): void {
  const identity = environmentKey(client.target);
  signedOut.add(identity);
  const store = stores.get(identity);
  if (!store) return;
  stopStoreLoop(store);
  updateStore(store, (current) => ({
    ...current,
    status: "disconnected",
    transportScope: "unauthorized",
    coreUnavailable: false,
    projection: undefined,
    approval: undefined,
    refusal: undefined,
    error: null,
    streamDisconnected: true,
    retryAttempt: 0,
    nextRetryAt: null,
    renewing: false,
  }));
}

/** Clears the signed-out mark and resets the projection to connecting until external authorization completes and restarts the stream. */
export function clearEnvironmentSignedOut(client: EnvironmentClient): void {
  const identity = environmentKey(client.target);
  signedOut.delete(identity);
  const store = stores.get(identity);
  if (!store) return;
  updateStore(store, (current) => ({
    ...current,
    status: "connecting",
    transportScope: "reconnecting",
    refusal: undefined,
    approval: undefined,
    error: null,
  }));
}

/**
 * Explicitly triggers reconnect/recheck (user clicked "Reconnect now" / "Retry" or retried in the sidebar after refusal):
 * - When the local core is disconnected, notifies Companion to recheck first;
 * - If the stream stopped due to refusal/unauthorized state, restarts the subscription loop.
 */
export async function reconnectEnvironmentProjection(
  client: EnvironmentClient,
  options: { force?: boolean } = {},
): Promise<void> {
  const identity = environmentKey(client.target);
  const store = stores.get(identity);
  if (options.force) signedOut.delete(identity);
  if (client.target.via === "local" && isLocalCoreDisconnected(store?.state.projection)) {
    await client.api
      .post(CORE_POWER_PATH, { json: { event: "resume", at: Date.now() } })
      .catch(() => undefined);
  }
  if (!store) return;
  if (store.coordinator) {
    store.coordinator.requestReconnect();
    return;
  }
  if (options.force && !store.controller) {
    updateStore(store, (current) => ({
      ...current,
      status: current.projection ? "ready" : "connecting",
      transportScope: "reconnecting",
      refusal: undefined,
      error: null,
    }));
    startStoreLoop(store);
    return;
  }
  restartOrWakeStore(store, options);
}

/**
 * Non-destructive probe when a single-pane terminal stream ends:
 * - Only wakes reconnect when the Environment stream itself is disconnected or waiting in backoff;
 * - Only wakes backoff sleep without aborting an in-flight dial; never interrupts a healthy `/api/environment/stream`.
 */
export function probeEnvironmentProjection(client: EnvironmentClient): void {
  const store = stores.get(environmentKey(client.target));
  if (!store) return;
  const { streamDisconnected, status, coreUnavailable } = store.state;
  if (streamDisconnected || coreUnavailable || status === "error") {
    if (store.coordinator) store.coordinator.requestReconnect();
    else wakeStoreBackoff(store, false);
  }
}

/** Whether any remote Environment is renewing its AccessSession (used to queue terminal reconnect actions). */
export function useAnyEnvironmentRenewing(): boolean {
  return (
    useSyncExternalStore(
      (listener) => {
        renewingListeners.add(listener);
        return () => {
          renewingListeners.delete(listener);
        };
      },
      () => renewingCount,
    ) > 0
  );
}

function useSyncEnvironmentQueryCache(
  client: EnvironmentClient | undefined,
  active: boolean,
  identity: string,
  state: EnvironmentProjectionStoreState,
): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!active || !identity || !client) return;
    const key = ["environment", "terminals", identity];
    if (state.status === "local_unauthorized") {
      queryClient.setQueryData(key, { kind: "local_unauthorized" });
      return;
    }
    if (state.status === "refused" && state.refusal) {
      queryClient.setQueryData(key, { kind: "refused", reason: state.refusal });
      return;
    }
    if (state.status === "approval" && state.approval) {
      queryClient.setQueryData(key, {
        kind: "approval",
        waiting: state.approval.waiting,
        environmentName: state.approval.environmentName,
      });
      return;
    }
    if (state.status === "disconnected") {
      queryClient.setQueryData(key, { kind: "disconnected" });
      return;
    }
    const latestDirectory =
      getCachedEnvironmentProjection(client)?.directory ?? state.projection?.directory;
    if (latestDirectory) {
      queryClient.setQueryData(key, {
        kind: "directory",
        directory: latestDirectory,
      });
    }
  }, [
    active,
    client,
    identity,
    queryClient,
    state.approval,
    state.projection,
    state.refusal,
    state.status,
  ]);
}

/**
 * Subscribes to the unified Environment projection stream (`/api/environment/stream`) and syncs updates to the React Query cache.
 * Desktop, local browser, and Relay-connected Trusted device Web clients all use this entry point instead of periodic `/api/terminals` polling.
 */
export function useEnvironmentProjection(
  client: EnvironmentClient | undefined,
  host: boolean,
  enabled: boolean,
): EnvironmentProjectionStoreState {
  const active = Boolean(client) && enabled;
  const identity = client ? environmentKey(client.target) : "";
  const state = useSyncExternalStore(
    (listener) =>
      active && client ? subscribeProjection(client, host, listener) : () => undefined,
    () => (active && client ? readStoreState(client) : INITIAL_STATE),
    () => INITIAL_STATE,
  );

  useEffect(() => {
    if (active && client) syncStoreBinding(client, host);
  }, [active, client, host]);

  useSyncEnvironmentQueryCache(client, active, identity, state);

  return state;
}

/**
 * Subscribes only to topology and connection state (connection status, core list, machine online state, and terminal address additions/removals).
 * Single-terminal `terminal_upsert` field updates (`title`, `cwd`, `name`, `state`, `exitCode`) do not re-render callers.
 */
export function useEnvironmentTopology(
  client: EnvironmentClient | undefined,
  host: boolean,
  enabled: boolean,
): EnvironmentProjectionStoreState {
  const active = Boolean(client) && enabled;
  const identity = client ? environmentKey(client.target) : "";
  const state = useSyncExternalStore(
    (listener) => (active && client ? subscribeTopology(client, host, listener) : () => undefined),
    () => (active && client ? readTopologyStoreState(client) : INITIAL_STATE),
    () => INITIAL_STATE,
  );

  useEffect(() => {
    if (active && client) syncStoreBinding(client, host);
  }, [active, client, host]);

  useSyncEnvironmentQueryCache(client, active, identity, state);

  return state;
}

/** Subscribes to unified Environment projection streams for multiple computers so sidebar and main pane share one stream with zero duplicate connections or polling. */
export function useEnvironmentProjections(
  entries: readonly { client: EnvironmentClient; host: boolean; enabled: boolean }[],
): readonly EnvironmentProjectionStoreState[] {
  // Subscribe to a scalar version number so useSyncExternalStore's getSnapshot is strictly read-only with referential stability and mutates no external Map.
  useSyncExternalStore(
    (listener) => {
      const stops = entries
        .filter((entry) => entry.enabled)
        .map(({ client, host }) => subscribeProjection(client, host, listener));
      return () => {
        for (const stop of stops) stop();
      };
    },
    () => storeSnapshotVersion,
    () => 0,
  );

  useEffect(() => {
    for (const entry of entries) {
      if (entry.enabled) syncStoreBinding(entry.client, entry.host);
    }
  }, [entries]);

  return entries.map(({ client, enabled }) => (enabled ? readStoreState(client) : INITIAL_STATE));
}

/** Subscribes only to topology and connection state across multiple computers (sidebar computer list). */
export function useEnvironmentTopologies(
  entries: readonly { client: EnvironmentClient; host: boolean; enabled: boolean }[],
): readonly EnvironmentProjectionStoreState[] {
  useSyncExternalStore(
    (listener) => {
      const stops = entries
        .filter((entry) => entry.enabled)
        .map(({ client, host }) => subscribeTopology(client, host, listener));
      return () => {
        for (const stop of stops) stop();
      };
    },
    () => topologySnapshotVersion,
    () => 0,
  );

  useEffect(() => {
    for (const entry of entries) {
      if (entry.enabled) syncStoreBinding(entry.client, entry.host);
    }
  }, [entries]);

  return entries.map(({ client, enabled }) =>
    enabled ? readTopologyStoreState(client) : INITIAL_STATE,
  );
}

/** For unit tests only: clears all module-level projection stores and aborts any remaining streams. */
export function resetEnvironmentProjectionStores(): void {
  for (const store of stores.values()) {
    if (store.releaseTimer) clearTimeout(store.releaseTimer);
    stopStoreLoop(store);
  }
  stores.clear();
  signedOut.clear();
  storeSnapshotVersion += 1;
  topologySnapshotVersion += 1;
  renewingCount = 0;
}
