import { accountSessionCleanup } from "@sigo/accounts/headless";
import { botCleanup } from "@sigo/bots/headless";
import { cloudStatusCleanup } from "@sigo/cloud-environments/headless";
import {
  createAccessScopeCoordinator,
  clearAccessQueries,
  readRemoteAccessStorageKey,
  remoteAccessStorageKey,
  remoteAccessStoragePrefix,
  type AccessScopeCleanup,
  type RemoteAccessScope,
  useStore,
} from "@sigo/state/react";
import type { QueryClient } from "@tanstack/react-query";

import { readRemoteRefusal, RemoteAccessRefused } from "../environment/remote-refusal.ts";
import { getBrowserFilesSnapshotCache } from "../files/files-snapshot-idb.ts";

const LEGACY_KEY_PREFIX = "sigo:snapshot-key:";
const SNAPSHOT_KEY_PREFIX = "sigo:snapshot-key-v2:";
const FILE_SCOPE_PREFIX = "remote:";

export function remoteFilesScope(scope: RemoteAccessScope): string {
  return FILE_SCOPE_PREFIX + remoteAccessStorageKey(scope);
}

function eraseSnapshotKeys(
  scope: AccessScopeCleanup,
  affected: readonly RemoteAccessScope[],
): void {
  const exact = scope.kind === "environment" ? remoteAccessStorageKey(scope) : undefined;
  const prefix = remoteAccessStoragePrefix(scope.origin);
  const keys = new Set(affected.map(({ environmentId }) => LEGACY_KEY_PREFIX + environmentId));
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (!key?.startsWith(SNAPSHOT_KEY_PREFIX)) continue;
    const id = key.slice(SNAPSHOT_KEY_PREFIX.length);
    if (exact ? id !== exact : !id.startsWith(prefix)) continue;
    keys.add(key);
    const remote = readRemoteAccessStorageKey(id);
    if (remote) keys.add(LEGACY_KEY_PREFIX + remote.environmentId);
  }
  for (const key of keys) localStorage.removeItem(key);
}

async function eraseFilesSnapshots(scope: AccessScopeCleanup) {
  const cache = getBrowserFilesSnapshotCache();
  if (scope.kind === "environment") {
    await cache.clearEnvironment(remoteFilesScope(scope));
    return;
  }
  const prefix = FILE_SCOPE_PREFIX + remoteAccessStoragePrefix(scope.origin);
  const matches = (await cache.list()).filter(({ environmentId }) =>
    environmentId.startsWith(prefix),
  );
  await Promise.all(matches.map(({ rootKey }) => cache.delete(rootKey)));
}

export const webAccess = createAccessScopeCoordinator((scope, affected) =>
  withWebSnapshotLock(scope.origin, async () => {
    // Another renderer may already have erased this epoch and completed sign-in.
    if (restoredAuthorization(scope)) return;
    const results = await Promise.allSettled([
      eraseFilesSnapshots(scope),
      Promise.resolve().then(() => eraseSnapshotKeys(scope, affected)),
    ]);
    for (const result of results) if (result.status === "rejected") throw result.reason;
  }),
);

const accessSubscribers = new Set<() => void>();

function subscribeWebAccessChanges(listener: () => void): () => void {
  accessSubscribers.add(listener);
  return () => accessSubscribers.delete(listener);
}

export function useWebAccessState<T>(read: () => T, initial = read): T {
  return useStore(
    { subscribe: subscribeWebAccessChanges, getState: read, getInitialState: initial },
    (state) => state,
  );
}

function notifyAccessChanges() {
  for (const listener of accessSubscribers) listener();
}

function clearRelayCredentials(scope: AccessScopeCleanup): void {
  for (const kind of ["session", "approval"]) {
    const prefix = `sigo-relay-${kind}:${scope.origin}:`;
    for (let index = sessionStorage.length - 1; index >= 0; index -= 1) {
      const key = sessionStorage.key(index);
      if (
        key &&
        (scope.kind === "service"
          ? key.slice(0, key.lastIndexOf(":") + 1) === prefix
          : key === prefix + scope.environmentId)
      ) {
        sessionStorage.removeItem(key);
      }
    }
  }
}

webAccess.listen((scope, affected, staleOnly) => {
  try {
    if (staleOnly) {
      for (const remote of affected) clearRelayCredentials({ kind: "environment", ...remote });
    } else {
      clearRelayCredentials(scope);
    }
  } catch {
    // Browser session storage is unavailable. Closing the in-memory leases still fences requests.
  }
  notifyAccessChanges();
});

export type WebAccessLease = ReturnType<typeof webAccess.lease>;

export function loadSnapshotKey(lease: WebAccessLease): string | undefined {
  if (!canUseWebLease(lease)) return undefined;
  try {
    const key = localStorage.getItem(SNAPSHOT_KEY_PREFIX + remoteAccessStorageKey(lease.scope));
    return key && /^[A-Za-z0-9_-]{43}$/.test(key) ? key : undefined;
  } catch {
    // The key is unavailable when browser storage cannot be read.
    return undefined;
  }
}

export function saveSnapshotKey(lease: WebAccessLease, key: string): Promise<string | undefined> {
  return webAccess.run(lease, () =>
    withWebSnapshotLock(lease.scope.origin, async () => {
      if (!canUseWebLease(lease)) return undefined;
      try {
        localStorage.setItem(SNAPSHOT_KEY_PREFIX + remoteAccessStorageKey(lease.scope), key);
      } catch {
        // Failure to cache a key does not affect live reads.
      }
      return key;
    }),
  );
}

export function clearWebService(origin: string): Promise<void> {
  const key = serviceFence(origin);
  durableClosures.add(key);
  fence(key, false);
  return webAccess.clearService(origin).catch(() => {
    // The closed scope stays unreadable and cleanup retries before authorization.
  });
}

export function clearWebEnvironment(lease: WebAccessLease, reason?: unknown): Promise<void> {
  if (!canUseWebLease(lease)) return Promise.resolve();
  const key = environmentFence(lease.scope);
  durableClosures.add(key);
  fence(key, false, reason);
  return webAccess.clearEnvironment(lease.scope, reason).catch(() => {
    // The closed scope stays unreadable and cleanup retries before authorization.
  });
}

/** The tab ended its own AccessSession. Other tabs on this device keep their trust. */
export function disconnectWebEnvironment(lease: WebAccessLease): Promise<void> {
  return webAccess.clearEnvironment(lease.scope).catch(() => {
    // This tab remains closed until a subsequent cleanup succeeds.
  });
}

const accessCleanupParticipants = [accountSessionCleanup, cloudStatusCleanup, botCleanup];

export function bindWebAccessQueries(client: QueryClient) {
  return webAccess.listen((scope, affected, staleOnly) => {
    clearAccessQueries(client, scope, affected, accessCleanupParticipants, staleOnly);
  });
}

const SERVICE_FENCE = "sigo:service-fence:";
const ENVIRONMENT_FENCE = "sigo:environment-fence:";
const STORAGE_LOCK = "sigo:protected-snapshots";
const durableClosures = new Set<string>();
const observedServiceStamps = new Map<string, string>();
const stamps = new WeakMap<WebAccessLease, readonly [string | null, string | null]>();

function serviceFence(origin: string): string {
  return SERVICE_FENCE + encodeURIComponent(origin);
}

function environmentFence(scope: RemoteAccessScope): string {
  return ENVIRONMENT_FENCE + remoteAccessStorageKey(scope);
}

function restoredAuthorization(scope: AccessScopeCleanup): boolean {
  try {
    const key = scope.kind === "service" ? serviceFence(scope.origin) : environmentFence(scope);
    return localStorage.getItem(key)?.startsWith("open:") ?? false;
  } catch {
    return false;
  }
}

function readStamps(scope: RemoteAccessScope): readonly [string | null, string | null] {
  try {
    return [
      localStorage.getItem(serviceFence(scope.origin)),
      localStorage.getItem(environmentFence(scope)),
    ];
  } catch {
    return [null, null];
  }
}

export function getWebAccessLease(scope: RemoteAccessScope): WebAccessLease {
  const lease = webAccess.lease(scope);
  if (!stamps.has(lease)) stamps.set(lease, readStamps(scope));
  return lease;
}

export function canUseWebLease(lease: WebAccessLease): boolean {
  if (lease.signal.aborted) return false;
  const original = stamps.get(lease);
  const current = readStamps(lease.scope);
  return (
    original !== undefined &&
    current.every((value, at) => !value?.startsWith("closed:") && value === original[at])
  );
}

function fence(key: string, open: boolean, reason?: unknown): void {
  try {
    const value = localStorage.getItem(key);
    if (open !== !!value?.startsWith("closed:")) return;
    const refusal = reason instanceof RemoteAccessRefused ? `:${reason.reason}` : "";
    localStorage.setItem(key, `${open ? "open" : "closed"}:${crypto.randomUUID()}${refusal}`);
  } catch {
    // Memory fencing still applies when persistent storage is unavailable.
  }
}

export function withWebSnapshotLock<T>(origin: string, work: () => Promise<T>): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.locks)
    return navigator.locks.request(STORAGE_LOCK + ":" + origin, work);
  return work();
}

function readFenceScope(key: string): AccessScopeCleanup | undefined {
  if (key.startsWith(SERVICE_FENCE)) {
    return { kind: "service", origin: decodeURIComponent(key.slice(SERVICE_FENCE.length)) };
  }
  if (key.startsWith(ENVIRONMENT_FENCE)) {
    const scope = readRemoteAccessStorageKey(key.slice(ENVIRONMENT_FENCE.length));
    if (scope?.environmentId) return { kind: "environment", ...scope };
  }
}

function applyFence(key: string, value: string | null, initial = false) {
  if (!value?.startsWith("closed:") && !value?.startsWith("open:")) return;
  try {
    const scope = readFenceScope(key);
    if (!scope) return;
    const current = localStorage.getItem(key);
    if (current?.startsWith("closed:")) {
      durableClosures.add(key);
      const cleanup =
        scope.kind === "service"
          ? webAccess.clearService(scope.origin)
          : webAccess.clearEnvironment(scope, readRemoteRefusal(current.split(":")[2]));
      void cleanup.catch(() => undefined);
    } else if (current?.startsWith("open:")) {
      const index = scope.kind === "service" ? 0 : 1;
      // A suspended renderer can receive a close after another renderer completed erasure.
      // Retire the old in-memory generation without touching new durable keys.
      const changedService =
        scope.kind === "service" && !initial && observedServiceStamps.get(key) !== current;
      if (scope.kind === "service") observedServiceStamps.set(key, current);
      webAccess.retireStale(
        scope,
        (lease) => stamps.get(lease)?.[index] !== current,
        changedService,
      );
      if (!durableClosures.delete(key)) return;
      const authorize =
        scope.kind === "service"
          ? webAccess.authorizeService(scope.origin)
          : webAccess.authorizeEnvironment(scope);
      void authorize.then(notifyAccessChanges, () => undefined);
    }
  } catch {
    // A malformed or inaccessible marker has no associated storage namespace.
  }
}

function onStorage({ key, newValue }: StorageEvent): void {
  if (key) applyFence(key, newValue);
}

export function restoreWebAccessFences(): () => void {
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key) applyFence(key, localStorage.getItem(key), true);
    }
  } catch {
    // Persistent browser storage may be unavailable.
  }
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

export async function authorizeWebService(origin: string): Promise<void> {
  const key = serviceFence(origin);
  applyFence(key, readStamps({ origin, environmentId: "" })[0]);
  await webAccess.authorizeService(origin);
  fence(key, true);
  const [current] = readStamps({ origin, environmentId: "" });
  if (current?.startsWith("open:")) observedServiceStamps.set(key, current);
  durableClosures.delete(key);
  notifyAccessChanges();
}

export async function authorizeWebEnvironment(scope: RemoteAccessScope): Promise<void> {
  const key = environmentFence(scope);
  applyFence(key, readStamps(scope)[1]);
  await webAccess.authorizeEnvironment(scope);
  fence(key, true);
  durableClosures.delete(key);
  notifyAccessChanges();
}
