import {
  createEnvironmentProjectionStore,
  INITIAL_ENVIRONMENT_PROJECTION,
  isLocalCoreDisconnected,
  type EnvironmentProjectionStore,
  type EnvironmentProjectionStoreState,
  type StreamCoordinatorPort,
} from "@sigo/environment/client";
import { CORE_POWER_PATH, type EnvironmentProjectionState } from "@sigo/environment/contract";
import {
  useEnvironmentProjection as useProjection,
  useEnvironmentProjectionList,
} from "@sigo/environment/headless";
import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";

import { webAccess } from "../security/access-scopes.ts";
import { environmentKey, type EnvironmentClient } from "./environment-api.ts";
import {
  startLocalStreamCoordinator,
  supportsLocalStreamCoordinator,
  type SharedLocalProjectionState,
} from "./local-stream-leader.ts";
import { webProjectionTransport } from "./projection-transport.ts";
import { remoteRefusal } from "./remote-access.ts";

export type {
  EnvironmentProjectionStatus,
  EnvironmentProjectionStoreState,
} from "@sigo/environment/client";

const RELEASE_MS = 2_000;
const stores = new Map<
  string,
  { store: EnvironmentProjectionStore; client: EnvironmentClient; stop: () => void }
>();
const signedOut = new Set<string>();
const renewing = createStore((): boolean => false);

function updateRenewing(): void {
  renewing.setState(
    [...stores.values()].some(({ store }) => store.getSnapshot().renewing),
    true,
  );
}

export function getEnvironmentProjectionStore(
  client: EnvironmentClient,
  host = false,
): EnvironmentProjectionStore {
  const key = environmentKey(client.target);
  const existing = stores.get(key);
  if (existing) {
    if (!existing.client.access?.signal.aborted || client.access?.signal.aborted) {
      existing.client = client;
      return existing.store;
    }
    existing.stop();
    // The mounted observer releases the retired projection after the current render.
    queueMicrotask(() => existing.store.dispose());
  }
  const store = createEnvironmentProjectionStore({
    transport: webProjectionTransport(client.target.via, () => stores.get(key)?.client ?? client),
    ...(client.target.via === "local" &&
      !host &&
      supportsLocalStreamCoordinator() && {
        coordinator: coordinatorFor(client),
      }),
    retention: { graceMs: RELEASE_MS },
  });
  stores.set(key, { store, client, stop: store.view.subscribe(updateRenewing) });
  if (signedOut.has(key) || client.access?.signal.aborted)
    store.signOut(remoteRefusal(client.access?.signal.reason));
  if (client.access && !client.access.signal.aborted) {
    webAccess.track(client.access, () => {
      if (store.getSnapshot().status !== "refused")
        store.signOut(remoteRefusal(client.access?.signal.reason));
    });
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

function coordinatorFor(client: EnvironmentClient): StreamCoordinatorPort {
  return {
    start(handlers) {
      const coordinator = startLocalStreamCoordinator(client.target.environmentId, {
        onBecomeLeader: (signal) => handlers.lead(signal),
        onRemoteState({ errorMessage, projection, ...state }) {
          handlers.receive({
            ...INITIAL_ENVIRONMENT_PROJECTION,
            ...state,
            projection,
            error: errorMessage ? new Error(errorMessage) : null,
          });
        },
        onReconnectRequest: () => handlers.reconnect(),
        getCurrentState: () => toSharedLocalState(handlers.current()),
      });
      return {
        publish(state) {
          const shared = toSharedLocalState(state);
          if (shared) coordinator.broadcast(shared);
        },
        requestReconnect: () => coordinator.requestReconnect(),
        dispose: () => coordinator.dispose(),
      };
    },
  };
}

export function isEnvironmentSignedOut(client: EnvironmentClient): boolean {
  return signedOut.has(environmentKey(client.target)) || (client.access?.signal.aborted ?? false);
}

export function peekEnvironmentProjectionStore(
  client: EnvironmentClient,
): EnvironmentProjectionStore | undefined {
  return stores.get(environmentKey(client.target))?.store;
}

/** Pure read used by navigation prewarming and terminal fallback before the first stream frame. */
export function getCachedEnvironmentProjection(
  client: EnvironmentClient,
): EnvironmentProjectionState | undefined {
  return stores.get(environmentKey(client.target))?.store.getSnapshot().projection;
}

export function markEnvironmentSignedOut(client: EnvironmentClient): void {
  const key = environmentKey(client.target);
  signedOut.add(key);
  stores.get(key)?.store.signOut();
}

export function clearEnvironmentSignedOut(client: EnvironmentClient): void {
  const key = environmentKey(client.target);
  signedOut.delete(key);
  stores.get(key)?.store.clearSignOut();
}

export async function reconnectEnvironmentProjection(
  client: EnvironmentClient,
  options: { force?: boolean } = {},
): Promise<void> {
  const store = stores.get(environmentKey(client.target))?.store;
  if (options.force && isEnvironmentSignedOut(client)) clearEnvironmentSignedOut(client);
  if (client.target.via === "local" && isLocalCoreDisconnected(store?.getSnapshot().projection)) {
    await client.api
      .post(CORE_POWER_PATH, { json: { event: "resume", at: Date.now() } })
      .catch(() => undefined);
  }
  store?.reconnect(options);
}

export function probeEnvironmentProjection(client: EnvironmentClient): void {
  stores.get(environmentKey(client.target))?.store.reconnect({ probe: true });
}

export function useAnyEnvironmentRenewing(): boolean {
  return useStore(renewing, (active) => active);
}

export function useEnvironmentProjection(
  client: EnvironmentClient | undefined,
  host: boolean,
  enabled: boolean,
): EnvironmentProjectionStoreState {
  return useProjection(client && enabled ? getEnvironmentProjectionStore(client, host) : undefined);
}

export function useEnvironmentTopology(
  client: EnvironmentClient | undefined,
  host: boolean,
  enabled: boolean,
): EnvironmentProjectionStoreState {
  return useProjection(
    client && enabled ? getEnvironmentProjectionStore(client, host) : undefined,
    { topology: true },
  );
}

interface ProjectionEntry {
  readonly client: EnvironmentClient;
  readonly host: boolean;
  readonly enabled: boolean;
}

export function useEnvironmentProjections(
  entries: readonly ProjectionEntry[],
): readonly EnvironmentProjectionStoreState[] {
  return useEnvironmentProjectionList(
    entries.map(({ client, host, enabled }) =>
      enabled ? getEnvironmentProjectionStore(client, host) : undefined,
    ),
  );
}

export function useEnvironmentTopologies(
  entries: readonly ProjectionEntry[],
): readonly EnvironmentProjectionStoreState[] {
  return useEnvironmentProjectionList(
    entries.map(({ client, host, enabled }) =>
      enabled ? getEnvironmentProjectionStore(client, host) : undefined,
    ),
    true,
  );
}

export function resetEnvironmentProjectionStores(): void {
  for (const { store, stop } of stores.values()) {
    stop();
    store.dispose();
  }
  stores.clear();
  signedOut.clear();
  updateRenewing();
}
