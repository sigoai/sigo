import { resetBotClientState } from "@sigo/bots/headless";
import {
  createAccessScopeCoordinator,
  clearAccessQueries,
  remoteAccessStorageKey,
  remoteAccessStoragePrefix,
  type AccessScopeCleanup,
  type RemoteAccessScope,
} from "@sigo/state/react";
import type { QueryClient } from "@tanstack/react-query";

import { getBrowserFilesSnapshotCache } from "../files/files-snapshot-idb.ts";

const LEGACY_KEY_PREFIX = "sigo:snapshot-key:";
const SNAPSHOT_KEY_PREFIX = "sigo:snapshot-key-v2:";
const FILE_SCOPE_PREFIX = "remote:";

export function remoteFilesScope(scope: RemoteAccessScope): string {
  return FILE_SCOPE_PREFIX + remoteAccessStorageKey(scope);
}

function eraseSnapshotKeys(scope: AccessScopeCleanup): void {
  const exact = scope.kind === "environment" ? remoteAccessStorageKey(scope) : undefined;
  const prefix = remoteAccessStoragePrefix(scope.origin);
  for (let index = localStorage.length - 1; index >= 0; index -= 1) {
    const key = localStorage.key(index);
    if (!key) continue;
    if (
      key.startsWith(LEGACY_KEY_PREFIX) ||
      (exact ? key === SNAPSHOT_KEY_PREFIX + exact : key.startsWith(SNAPSHOT_KEY_PREFIX + prefix))
    ) {
      localStorage.removeItem(key);
    }
  }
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

export const webAccess = createAccessScopeCoordinator((scope) =>
  withWebSnapshotLock(scope.origin, async () => {
    // Another renderer may already have erased this epoch and completed sign-in.
    if (restoredAuthorization(scope)) return;
    const results = await Promise.allSettled([
      eraseFilesSnapshots(scope),
      Promise.resolve().then(() => eraseSnapshotKeys(scope)),
    ]);
    for (const result of results) if (result.status === "rejected") throw result.reason;
  }),
);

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

webAccess.listen((scope) => {
  try {
    clearRelayCredentials(scope);
  } catch {
    // Browser session storage is unavailable. Closing the in-memory leases still fences requests.
  }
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

export function saveSnapshotKey(lease: WebAccessLease, key: string): void {
  if (!canUseWebLease(lease)) return;
  try {
    localStorage.setItem(SNAPSHOT_KEY_PREFIX + remoteAccessStorageKey(lease.scope), key);
  } catch {
    // Failure to cache a key does not affect live reads.
  }
}

export function clearWebService(origin: string): Promise<void> {
  fence(serviceFence(origin), false);
  return webAccess.clearService(origin).catch(() => {
    // The closed scope stays unreadable and cleanup retries before authorization.
  });
}

export function clearWebEnvironment(lease: WebAccessLease, reason?: unknown): Promise<void> {
  if (lease.signal.aborted) return Promise.resolve();
  fence(environmentFence(lease.scope), false);
  return webAccess.clearEnvironment(lease.scope, reason).catch(() => {
    // The closed scope stays unreadable and cleanup retries before authorization.
  });
}

export function bindWebAccessQueries(client: QueryClient) {
  return webAccess.listen((scope, affected) => {
    clearAccessQueries(client, scope, affected, {
      prefix: `browser:${scope.origin}:`,
      separator: ":",
      resetEnvironment: (key) => resetBotClientState(client, key),
    });
  });
}

const SERVICE_FENCE = "sigo:service-fence:";
const ENVIRONMENT_FENCE = "sigo:environment-fence:";
const STORAGE_LOCK = "sigo:protected-snapshots";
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
    !current.some((value, at) => value?.startsWith("closed:") || value !== original[at])
  );
}

function fence(key: string, open: boolean): void {
  try {
    const value = localStorage.getItem(key);
    if (open !== !!value?.startsWith("closed:")) return;
    localStorage.setItem(key, `${open ? "open" : "closed"}:${crypto.randomUUID()}`);
  } catch {
    // Memory fencing still applies when persistent storage is unavailable.
  }
}

export function withWebSnapshotLock<T>(origin: string, work: () => Promise<T>): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.locks)
    return navigator.locks.request(STORAGE_LOCK + ":" + origin, work);
  return work();
}

function restoreFence(key: string, value: string | null) {
  if (!value?.startsWith("closed:")) return;
  try {
    if (key.startsWith(SERVICE_FENCE)) {
      void clearWebService(decodeURIComponent(key.slice(SERVICE_FENCE.length)));
    } else if (key.startsWith(ENVIRONMENT_FENCE)) {
      const [origin, id] = key.slice(ENVIRONMENT_FENCE.length).split(":");
      if (origin && id) {
        void clearWebEnvironment(
          getWebAccessLease({
            origin: decodeURIComponent(origin),
            environmentId: decodeURIComponent(id),
          }),
        );
      }
    }
  } catch {
    // A malformed or inaccessible marker has no associated storage namespace.
  }
}

export function restoreWebAccessFences(): void {
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key) restoreFence(key, localStorage.getItem(key));
    }
  } catch {
    // Persistent browser storage may be unavailable.
  }
  window.addEventListener("storage", ({ key, newValue }) => {
    if (key && localStorage.getItem(key) === newValue) restoreFence(key, newValue);
  });
}

export async function authorizeWebService(origin: string): Promise<void> {
  const key = serviceFence(origin);
  restoreFence(key, readStamps({ origin, environmentId: "" })[0]);
  await webAccess.authorizeService(origin);
  fence(key, true);
}

export async function authorizeWebEnvironment(scope: RemoteAccessScope): Promise<void> {
  await webAccess.authorizeEnvironment(scope);
  fence(environmentFence(scope), true);
}
