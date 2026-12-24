import { accountSessionSchema, desktopAccountSchema } from "@sigo/accounts/contract";
import { accountQueryKeys, accountSessionCleanup } from "@sigo/accounts/headless";
import { botCleanup } from "@sigo/bots/headless";
import { cloudStatusCleanup } from "@sigo/cloud-environments/headless";
import { clearAllCollabStorage, clearWorkspaceCollabStorage } from "@sigo/collab/client";
import { eraseExplainerBodies } from "@sigo/explainers/client";
import {
  createAccessLifecycle,
  createAccessScopeCoordinator,
  queryKeys,
  readRemoteAccessStorageKey,
  remoteAccessStorageKey,
  remoteAccessStoragePrefix,
  type AccessFenceStore,
  type AccessScopeCleanup,
  type RemoteAccessScope,
  useStore,
} from "@sigo/state/react";
import { eraseSyncReplicas } from "@sigo/sync-client";
import { eraseWorkspaceSyncReplicas, workspacesCleanup } from "@sigo/workspaces/headless";
import type { QueryClient } from "@tanstack/react-query";

import { forgetBotDrafts } from "../bots/bot-draft-storage.ts";
import { forgetComputerChatViews } from "../conversations/chat-view-choices.ts";
import {
  eraseAllDocumentOfflineReasons,
  eraseWorkspaceDocumentOfflineReasons,
} from "../documents/document-offline-manager.ts";
import {
  eraseAllDocumentSearchIndexes,
  eraseWorkspaceDocumentSearchIndex,
} from "../documents/document-search-registry.ts";
import {
  clearAllExpandedDocumentIds,
  clearExpandedDocumentIds,
} from "../documents/document-tree-storage.ts";
import { readRemoteRefusal, RemoteAccessRefused } from "../environment/remote-refusal.ts";
import { eraseExplainerDeviceTrust } from "../explainers/explainer-device-trust-storage.ts";
import { clearExplainerAvailability } from "../explainers/explainer-local-availability.ts";
import { forgetPaletteFavorites } from "../preferences/palette-favorites.ts";
import { clearPaletteMemory, forgetPaletteOwners } from "../preferences/palette-memory-storage.ts";
import { forgetLastComputer } from "../shell/last-location.ts";
import { eraseLegacyWorkspaceReplicas } from "../tasks/legacy-workspace-replicas.ts";
import {
  clearAllNewTaskDrafts,
  clearAllPendingNewTaskCollabIds,
  clearCachedWorkspaces,
  clearWorkspaceTaskDrafts,
  clearPendingNewTaskCollabIds,
  removeCachedWorkspace,
} from "../tasks/task-draft-storage.ts";
import { eraseWebOfflineSnapshots } from "./offline-snapshot-db.ts";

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

async function eraseWorkspaceTaskReplicas(scope: AccessScopeCleanup): Promise<void> {
  if (scope.kind !== "service") return;
  clearAllNewTaskDrafts(scope.origin);
  clearAllPendingNewTaskCollabIds(scope.origin);
  clearAllExpandedDocumentIds(scope.origin);
  clearCachedWorkspaces(scope.origin);
  await Promise.allSettled([
    clearAllCollabStorage(),
    eraseAllDocumentSearchIndexes(),
    eraseAllDocumentOfflineReasons(),
    eraseLegacyWorkspaceReplicas(scope.origin),
    eraseWorkspaceSyncReplicas(scope.origin),
  ]);
}

/** Erases one Workspace's local Task IndexedDB replica, Yjs docs, search index, and unsent New Task draft on removal or departure. */
export async function eraseWorkspaceTaskStorage(
  serviceOrigin: string,
  workspaceId: string,
): Promise<void> {
  forgetPaletteOwners(serviceOrigin, [`workspace:${workspaceId}`]);
  clearWorkspaceTaskDrafts(serviceOrigin, workspaceId);
  clearPendingNewTaskCollabIds(serviceOrigin, workspaceId);
  clearExpandedDocumentIds(serviceOrigin, workspaceId);
  removeCachedWorkspace(serviceOrigin, workspaceId);
  forgetPaletteFavorites({ kind: "workspace", origin: serviceOrigin, workspaceId });
  await Promise.allSettled([
    eraseWorkspaceSyncReplicas(serviceOrigin, { workspaceId }),
    eraseSyncReplicas(serviceOrigin, ({ kind, id }) => kind === "workspace" && id === workspaceId),
    clearWorkspaceCollabStorage(workspaceId),
    eraseWorkspaceDocumentSearchIndex(workspaceId),
    eraseWorkspaceDocumentOfflineReasons(workspaceId),
  ]);
}

/** Palette memory (SIGO-738): sign-out clears the Service's accounts; revocation drops that Environment's entries. */
function erasePaletteMemory(scope: AccessScopeCleanup, affected: readonly RemoteAccessScope[]) {
  if (scope.kind === "service") {
    clearPaletteMemory(scope.origin);
    return;
  }
  const environments = new Set([scope.environmentId, ...affected.map((e) => e.environmentId)]);
  forgetPaletteOwners(
    scope.origin,
    [...environments].map((environmentId) => `environment:${environmentId}`),
  );
}

/** An expired session keeps the last location and the Chat views, so only a lost computer is forgotten here; signing out clears them in `account-api.ts`. */
function eraseLastComputer(scope: AccessScopeCleanup, affected: readonly RemoteAccessScope[]) {
  if (scope.kind === "service") return;
  for (const { environmentId } of [scope, ...affected]) {
    forgetLastComputer(scope.origin, environmentId);
    forgetComputerChatViews(scope.origin, environmentId);
  }
}

export const webAccess = createAccessScopeCoordinator((scope, affected) =>
  withWebSnapshotLock(scope.origin, async () => {
    // Another renderer may already have erased this epoch and completed sign-in.
    if (restoredAuthorization(scope)) return;
    const results = await Promise.allSettled([
      Promise.resolve().then(() => eraseExplainerDeviceTrust(scope)),
      eraseWebOfflineSnapshots(scope),
      eraseWorkspaceTaskReplicas(scope),
      scope.kind === "service" ? eraseSyncReplicas(scope.origin) : undefined,
      scope.kind === "service" ? eraseExplainerBodies(scope.origin) : undefined,
      scope.kind === "service"
        ? Promise.resolve().then(() => clearExplainerAvailability(scope.origin))
        : undefined,
      Promise.resolve().then(() => eraseSnapshotKeys(scope, affected)),
      Promise.resolve().then(() => erasePaletteMemory(scope, affected)),
      Promise.resolve().then(() => eraseLastComputer(scope, affected)),
      Promise.resolve().then(() => forgetPaletteFavorites(scope)),
      Promise.resolve().then(() => forgetBotDrafts(scope)),
    ]);
    for (const result of results) if (result.status === "rejected") throw result.reason;
  }),
);

let snapshotQueries: QueryClient | undefined;

function desktopSnapshotSession() {
  const parsed = desktopAccountSchema.safeParse(
    snapshotQueries?.getQueryData(queryKeys.host("accounts", "session")),
  );
  return parsed.success && parsed.data.kind === "signed_in" ? parsed.data : undefined;
}

export function desktopOfflineLease(environmentId: string): WebAccessLease | undefined {
  const desktop = desktopSnapshotSession();
  if (desktop?.serviceOrigin && desktop.account.id)
    return getWebAccessLease({ origin: desktop.serviceOrigin, environmentId });
}

export function webSnapshotAccount(origin: string): string | undefined {
  const session = accountSessionSchema.safeParse(
    snapshotQueries?.getQueryData(accountQueryKeys.session(origin)),
  );
  if (session.success && session.data && session.data.session.expiresAt.getTime() > Date.now())
    return session.data.user.id;
  const desktop = desktopSnapshotSession();
  if (desktop?.serviceOrigin === origin) return desktop.account.id;
  return undefined;
}

const accessSubscribers = new Set<() => void>();

export function subscribeWebAccessChanges(listener: () => void): () => void {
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

const SERVICE_FENCE = "sigo:service-fence:";
const ENVIRONMENT_FENCE = "sigo:environment-fence:";
const STORAGE_LOCK = "sigo:protected-snapshots";
const observedServiceStamps = new Map<string, string>();
const stamps = new WeakMap<WebAccessLease, readonly [string | null, string | null]>();

function fenceKey(scope: AccessScopeCleanup): string {
  return scope.kind === "service"
    ? SERVICE_FENCE + encodeURIComponent(scope.origin)
    : ENVIRONMENT_FENCE + remoteAccessStorageKey(scope);
}

function readFence(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function restoredAuthorization(scope: AccessScopeCleanup): boolean {
  return readFence(fenceKey(scope))?.startsWith("open:") ?? false;
}

function readStamps(scope: RemoteAccessScope): readonly [string | null, string | null] {
  return [
    readFence(fenceKey({ kind: "service", origin: scope.origin })),
    readFence(fenceKey({ kind: "environment", ...scope })),
  ];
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

export function withWebSnapshotLock<T>(origin: string, work: () => Promise<T>): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.locks)
    return navigator.locks.request(STORAGE_LOCK + ":" + origin, work);
  return work();
}

function writeFence(scope: AccessScopeCleanup, open: boolean, reason?: unknown): void {
  try {
    const key = fenceKey(scope);
    if (open !== !!localStorage.getItem(key)?.startsWith("closed:")) return;
    const refusal = reason instanceof RemoteAccessRefused ? `:${reason.reason}` : "";
    localStorage.setItem(key, `${open ? "open" : "closed"}:${crypto.randomUUID()}${refusal}`);
  } catch {
    // Memory fencing still applies when persistent storage is unavailable.
  }
}

function readFenceScope(key: string): AccessScopeCleanup | undefined {
  try {
    if (key.startsWith(SERVICE_FENCE)) {
      return { kind: "service", origin: decodeURIComponent(key.slice(SERVICE_FENCE.length)) };
    }
    if (key.startsWith(ENVIRONMENT_FENCE)) {
      const scope = readRemoteAccessStorageKey(key.slice(ENVIRONMENT_FENCE.length));
      if (scope?.environmentId) return { kind: "environment", ...scope };
    }
  } catch {
    // A malformed marker has no associated storage namespace.
  }
}

/** Reads a durable fence; an open fence also retires leases minted under an older open stamp. */
function syncFence(key: string, initial: boolean) {
  const scope = readFenceScope(key);
  const current = readFence(key);
  if (!scope || !current) return undefined;
  if (current.startsWith("closed:")) return { scope, state: "closed" as const };
  if (!current.startsWith("open:")) return undefined;
  try {
    const index = scope.kind === "service" ? 0 : 1;
    // A suspended renderer can receive a close after another renderer completed erasure.
    // Retire the old in-memory generation without touching new durable keys.
    const changedService =
      scope.kind === "service" && !initial && observedServiceStamps.get(key) !== current;
    if (scope.kind === "service") observedServiceStamps.set(key, current);
    webAccess.retireStale(scope, (lease) => stamps.get(lease)?.[index] !== current, changedService);
  } catch {
    // Retirement listeners report their own failures; the fence state still applies.
  }
  return { scope, state: "open" as const };
}

function storageKeys(): string[] {
  try {
    return Array.from({ length: localStorage.length }, (_, at) => localStorage.key(at) ?? "");
  } catch {
    // Persistent browser storage may be unavailable.
    return [];
  }
}

const webFences: AccessFenceStore = {
  markClosed: (scope, reason) => writeFence(scope, false, reason),
  markOpen(scope) {
    writeFence(scope, true);
    const key = fenceKey(scope);
    const current = readFence(key);
    if (scope.kind === "service" && current?.startsWith("open:")) {
      observedServiceStamps.set(key, current);
    }
    // The coordinator reopens the scope right after this hook returns.
    queueMicrotask(notifyAccessChanges);
  },
  list() {
    return storageKeys().flatMap((key) => {
      const scope = readFenceScope(key);
      const value = readFence(key);
      if (!scope || !value?.startsWith("closed:")) return [];
      return [{ scope, reason: readRemoteRefusal(value.split(":")[2]) }];
    });
  },
  subscribe(onExternalChange) {
    for (const key of storageKeys()) syncFence(key, true);
    const onStorage = ({ key, newValue }: StorageEvent) => {
      if (!key || !(newValue?.startsWith("closed:") || newValue?.startsWith("open:"))) return;
      const change = syncFence(key, false);
      if (change) onExternalChange(change.scope, change.state);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  },
};

const webLifecycle = createAccessLifecycle(webAccess, webFences);

export function clearWebService(origin: string): Promise<void> {
  return webLifecycle.closeService(origin);
}

export function clearWebEnvironment(lease: WebAccessLease, reason?: unknown): Promise<void> {
  if (!canUseWebLease(lease)) return Promise.resolve();
  return webLifecycle.closeEnvironment(lease, reason);
}

/** The tab ended its own AccessSession. Other tabs on this device keep their trust. */
export function disconnectWebEnvironment(lease: WebAccessLease): Promise<void> {
  return webAccess.clearEnvironment(lease.scope).catch(() => {
    // This tab remains closed until a subsequent cleanup succeeds.
  });
}

export function bindWebAccessQueries(client: QueryClient): () => void {
  snapshotQueries = client;
  const unbind = webLifecycle.bindQueries(client, [
    accountSessionCleanup,
    cloudStatusCleanup,
    botCleanup,
    workspacesCleanup,
  ]);
  return () => {
    if (snapshotQueries === client) snapshotQueries = undefined;
    unbind();
  };
}

export function restoreWebAccessFences(): () => void {
  return webLifecycle.restore();
}

// Subscribers learn about a reopen from `webFences.markOpen`, which also covers cross-tab reopens.
export async function authorizeWebService(origin: string): Promise<void> {
  syncFence(fenceKey({ kind: "service", origin }), false);
  await webLifecycle.authorizeService(origin);
}

export async function authorizeWebEnvironment(scope: RemoteAccessScope): Promise<void> {
  syncFence(fenceKey({ kind: "environment", ...scope }), false);
  await webLifecycle.authorizeEnvironment(scope);
}

/**
 * "Not in this account" ends when the account lists the computer: it was linked again, or another
 * account signed in. A revoked or denied device stays closed. Never rejects: a computer whose local
 * data cannot be erased stays closed until the next list.
 */
export async function reopenListedComputers(
  origin: string,
  environmentIds: readonly string[],
): Promise<void> {
  const refused = webFences
    .list()
    .flatMap(({ scope, reason }) =>
      scope.kind === "environment" &&
      scope.origin === origin &&
      environmentIds.includes(scope.environmentId) &&
      reason instanceof RemoteAccessRefused &&
      reason.reason === "not_in_account"
        ? [scope]
        : [],
    );
  await Promise.allSettled(refused.map(authorizeWebEnvironment));
}
