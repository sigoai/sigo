import { AccessRefused } from "@sigo/access/client";
import { accountSessionCleanup } from "@sigo/accounts/headless";
import { botCleanup } from "@sigo/bots/headless";
import { cloudStatusCleanup } from "@sigo/cloud-environments/headless";
import { readRelayOrigin } from "@sigo/relay/contract";
import {
  clearAccessQueries,
  createAccessScopeCoordinator,
  type AccessScopeCleanup,
  type RemoteAccessScope,
  remoteAccessStorageKey,
} from "@sigo/state/react";
import type { QueryClient } from "@tanstack/react-query";
import { deleteItemAsync, getItemAsync, setItemAsync } from "expo-secure-store";
import SQLiteStorage from "expo-sqlite/kv-store";
import { z } from "zod";

import { lastTerminalInScope, lastTerminalStore } from "../storage/preferences-storage.ts";

const snapshotKeys = z.record(z.string(), z.string().regex(/^[A-Za-z0-9_-]{43}$/));
const pending = new Map<string, Promise<unknown>>();

function keyRing(origin: string): string {
  const hex = Array.from(new TextEncoder().encode(origin), (byte) =>
    byte.toString(16).padStart(2, "0"),
  );
  return "sigo.snapshot-keys.v2." + hex.join("");
}

function serialized<T>(origin: string, work: (name: string) => Promise<T>): Promise<T> {
  const previous = pending.get(origin);
  const next = Promise.resolve(previous)
    .catch(() => undefined)
    .then(() => work(keyRing(origin)));
  pending.set(origin, next);
  const forget = () => {
    if (pending.get(origin) === next) pending.delete(origin);
  };
  void next.then(forget, forget);
  return next;
}

async function readKeys(name: string): Promise<Record<string, string>> {
  const raw = await getItemAsync(name);
  if (!raw) return {};
  try {
    const parsed = snapshotKeys.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : {};
  } catch {
    // Ignore an unreadable document and repopulate it on authorized sync.
    return {};
  }
}

function legacyKey(environmentId: string): string | undefined {
  // SecureStore v1 could only have written IDs accepted by the platform key format.
  return /^[A-Za-z0-9_.-]+$/.test(environmentId) ? `sigo.snapshot-key.${environmentId}` : undefined;
}

async function eraseKeys(scope: AccessScopeCleanup, affected: readonly RemoteAccessScope[]) {
  const legacyNames = new Set(
    affected.flatMap(({ environmentId }) => legacyKey(environmentId) ?? []),
  );
  const results = await Promise.allSettled([
    Promise.resolve().then(async () => {
      const environmentId = lastTerminalInScope(scope);
      if (!environmentId) return;
      const name = legacyKey(environmentId);
      if (name && !legacyNames.has(name)) await deleteItemAsync(name);
      if (lastTerminalInScope(scope)) lastTerminalStore.clear({ failClosed: true });
    }),
    serialized(scope.origin, async (name) => {
      const keys = await readKeys(name);
      if (scope.kind === "service") {
        for (const id of Object.keys(keys)) {
          const legacy = legacyKey(id);
          if (legacy) legacyNames.add(legacy);
        }
      } else {
        delete keys[scope.environmentId];
      }
      // Keep the source of known Environment IDs until every legacy deletion succeeds.
      await Promise.all([...legacyNames].map((key) => deleteItemAsync(key)));
      if (scope.kind === "service" || Object.keys(keys).length === 0) await deleteItemAsync(name);
      else await setItemAsync(name, JSON.stringify(keys));
    }),
  ]);
  for (const result of results) if (result.status === "rejected") throw result.reason;
}

const markerPrefix = "sigo.access-fence.";
const serviceOrigin = z.string().refine((value) => readRelayOrigin(value)?.origin === value);
const markerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("service"), origin: serviceOrigin }),
  z.object({
    kind: z.literal("environment"),
    origin: serviceOrigin,
    environmentId: z.string().min(1),
  }),
]);

function markerKey(scope: AccessScopeCleanup) {
  const scopeId =
    scope.kind === "service" ? encodeURIComponent(scope.origin) : remoteAccessStorageKey(scope);
  return `${markerPrefix}${scope.kind}.${scopeId}`;
}

function markClosed(scope: AccessScopeCleanup) {
  try {
    SQLiteStorage.setItemSync(markerKey(scope), JSON.stringify(scope));
  } catch {
    // Keep the in-memory fence when local storage is unavailable.
  }
}

export const mobileAccess = createAccessScopeCoordinator(eraseKeys);

export function restoreMobileAccessFences(): void {
  let keys: string[];
  try {
    keys = SQLiteStorage.getAllKeysSync();
  } catch {
    // Mobile can start when SQLite is unavailable.
    return;
  }
  for (const key of keys) {
    if (!key.startsWith(markerPrefix)) continue;
    try {
      const raw = SQLiteStorage.getItemSync(key);
      if (!raw) continue;
      const scope = markerSchema.safeParse(JSON.parse(raw));
      if (!scope.success || markerKey(scope.data) !== key) continue;
      const cleanup =
        scope.data.kind === "service"
          ? mobileAccess.clearService(scope.data.origin)
          : mobileAccess.clearEnvironment(scope.data, new AccessRefused("grant_rejected"));
      void cleanup.catch(() => undefined);
    } catch {
      // A malformed record must not skip the remaining fences.
    }
  }
}

export function authorizeMobileService(origin: string): Promise<void> {
  return mobileAccess.authorizeService(origin, () =>
    SQLiteStorage.removeItemSync(markerKey({ kind: "service", origin })),
  );
}

export function authorizeMobileEnvironment(scope: RemoteAccessScope): Promise<void> {
  return mobileAccess.authorizeEnvironment(scope, () =>
    SQLiteStorage.removeItemSync(markerKey({ kind: "environment", ...scope })),
  );
}
export type MobileAccessLease = ReturnType<typeof mobileAccess.lease>;

export function saveMobileSnapshotKey(lease: MobileAccessLease, key: string) {
  return mobileAccess.run(lease, () =>
    serialized(lease.scope.origin, async (name) => {
      lease.signal.throwIfAborted();
      const keys = await readKeys(name);
      lease.signal.throwIfAborted();
      await setItemAsync(name, JSON.stringify({ ...keys, [lease.scope.environmentId]: key }));
      const legacy = legacyKey(lease.scope.environmentId);
      if (legacy) await deleteItemAsync(legacy);
    }),
  );
}

export function loadMobileSnapshotKey(lease: MobileAccessLease) {
  return mobileAccess.run(lease, () =>
    serialized(lease.scope.origin, async (name) => {
      const keys = await readKeys(name);
      return Object.hasOwn(keys, lease.scope.environmentId)
        ? keys[lease.scope.environmentId]
        : undefined;
    }),
  );
}

export function clearMobileService(origin: string): Promise<void> {
  markClosed({ kind: "service", origin });
  return mobileAccess.clearService(origin).catch(() => {
    // The scope remains closed until a subsequent cleanup succeeds.
  });
}

export function clearMobileEnvironment(lease: MobileAccessLease, reason?: unknown): Promise<void> {
  if (lease.signal.aborted) return Promise.resolve();
  markClosed({ kind: "environment", ...lease.scope });
  return mobileAccess.clearEnvironment(lease.scope, reason).catch(() => {
    // The scope remains closed until a subsequent cleanup succeeds.
  });
}

const accessCleanupParticipants = [accountSessionCleanup, cloudStatusCleanup, botCleanup];

export function bindMobileAccessQueries(client: QueryClient) {
  return mobileAccess.listen((scope, affected) => {
    clearAccessQueries(client, scope, affected, accessCleanupParticipants);
  });
}
