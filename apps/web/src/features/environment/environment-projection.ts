import {
  createEnvironmentProjectionStore,
  createProjectionRegistry,
  isLocalCoreDisconnected,
  type EnvironmentProjectionStore,
  type EnvironmentProjectionStoreState,
  reportCorePower,
} from "@sigo/environment/client";
import type { EnvironmentProjectionState } from "@sigo/environment/contract";
import {
  useEnvironmentProjection as useProjection,
  useEnvironmentProjectionList,
} from "@sigo/environment/headless";
import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";

import { webAccess } from "../security/access-scopes.ts";
import { environmentKey, type EnvironmentClient } from "./environment-api.ts";
import { webProjectionTransport } from "./projection-transport.ts";
import { remoteRefusal } from "./remote-access.ts";

export type {
  EnvironmentProjectionStatus,
  EnvironmentProjectionStoreState,
} from "@sigo/environment/client";

const RELEASE_MS = 2_000;
const signedOut = new Set<string>();
const renewing = createStore((): boolean => false);

const registry = createProjectionRegistry({
  keyOf: (client: EnvironmentClient) => environmentKey(client.target),
  accessOf: (client) => client.access,
  track: (access, onEnd) => webAccess.track(access, onEnd),
  refusalOf: remoteRefusal,
  create(client, hooks, _host: boolean) {
    let stopRenewing: (() => void) | undefined;
    const store = createEnvironmentProjectionStore({
      transport: webProjectionTransport(client.target.via, () => client),
      retention: { graceMs: RELEASE_MS },
      onFirstRetain() {
        hooks.onFirstRetain();
        stopRenewing = store.view.subscribe(updateRenewing);
        updateRenewing();
      },
      onDispose() {
        stopRenewing?.();
        hooks.onDispose();
      },
    });
    if (signedOut.has(environmentKey(client.target)))
      store.signOut(remoteRefusal(client.access?.signal.reason));
    return store;
  },
});

function updateRenewing(): void {
  renewing.setState(
    [...registry.committed()].some((store) => store.getSnapshot().renewing),
    true,
  );
}

export function getEnvironmentProjectionStore(
  client: EnvironmentClient,
  host = false,
): EnvironmentProjectionStore {
  return registry.get(client, host);
}

export function isEnvironmentSignedOut(client: EnvironmentClient): boolean {
  return signedOut.has(environmentKey(client.target)) || (client.access?.signal.aborted ?? false);
}

export function peekEnvironmentProjectionStore(
  client: EnvironmentClient,
): EnvironmentProjectionStore | undefined {
  return registry.peek(client);
}

/** Pure read used before the first stream frame. */
export function getCachedEnvironmentProjection(
  client: EnvironmentClient,
): EnvironmentProjectionState | undefined {
  return peekEnvironmentProjectionStore(client)?.getSnapshot().projection;
}

export function markEnvironmentSignedOut(client: EnvironmentClient): void {
  const key = environmentKey(client.target);
  signedOut.add(key);
  peekEnvironmentProjectionStore(client)?.signOut();
}

export function clearEnvironmentSignedOut(client: EnvironmentClient): void {
  const key = environmentKey(client.target);
  signedOut.delete(key);
  if (!client.access?.signal.aborted) peekEnvironmentProjectionStore(client)?.clearSignOut();
}

export async function reconnectEnvironmentProjection(
  client: EnvironmentClient,
  options: { force?: boolean } = {},
): Promise<void> {
  const store = peekEnvironmentProjectionStore(client);
  if (options.force && isEnvironmentSignedOut(client)) clearEnvironmentSignedOut(client);
  if (client.target.via === "local" && isLocalCoreDisconnected(store?.getSnapshot().projection)) {
    await reportCorePower(client.rpc, { event: "resume", at: Date.now() }).catch(() => undefined);
  }
  // Explicit retries clear the retained error state immediately so an in-flight open can present while the new stream connects.
  if (options.force) store?.retry();
  else store?.reconnect(options);
}

export function probeEnvironmentProjection(client: EnvironmentClient): void {
  peekEnvironmentProjectionStore(client)?.reconnect({ probe: true });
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

/**
 * Current projection of each computer without retaining its stream: live while another surface
 * follows it, otherwise the last authorized snapshot. Never starts a request.
 */
export function useEnvironmentProjectionSnapshots(
  entries: readonly Omit<ProjectionEntry, "enabled">[],
): readonly EnvironmentProjectionStoreState[] {
  return useEnvironmentProjectionList(
    entries.map(({ client, host }) => getEnvironmentProjectionStore(client, host)),
    false,
    false,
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
  registry.reset();
  signedOut.clear();
  updateRenewing();
}
