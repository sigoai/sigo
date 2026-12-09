import { AccessRefused } from "@sigo/access/client";
import { resetBotClientState } from "@sigo/bots/headless";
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

import { lastTerminalStore } from "../storage/preferences-storage.ts";
import { openTerminalLink } from "../terminal-link.ts";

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

async function eraseKeys(scope: AccessScopeCleanup) {
  await serialized(scope.origin, async (name) => {
    if (scope.kind === "service") {
      await deleteItemAsync(name);
      return;
    }
    const keys = await readKeys(name);
    delete keys[scope.environmentId];
    const results = await Promise.allSettled([
      Object.keys(keys).length ? setItemAsync(name, JSON.stringify(keys)) : deleteItemAsync(name),
      deleteItemAsync(`sigo.snapshot-key.${scope.environmentId}`),
    ]);
    for (const result of results) if (result.status === "rejected") throw result.reason;
  });
}

const markerPrefix = "sigo.access-fence.";
const markerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("service"), origin: z.url() }),
  z.object({ kind: z.literal("environment"), origin: z.url(), environmentId: z.string().min(1) }),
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
  try {
    for (const key of SQLiteStorage.getAllKeysSync()) {
      if (!key.startsWith(markerPrefix)) continue;
      const raw = SQLiteStorage.getItemSync(key);
      if (!raw) continue;
      const scope = markerSchema.safeParse(JSON.parse(raw));
      if (!scope.success) continue;
      const cleanup =
        scope.data.kind === "service"
          ? mobileAccess.clearService(scope.data.origin)
          : mobileAccess.clearEnvironment(scope.data, new AccessRefused("grant_rejected"));
      void cleanup.catch(() => undefined);
    }
  } catch {
    // Mobile can start when SQLite is unavailable.
  }
}

export async function authorizeMobileService(origin: string): Promise<void> {
  await mobileAccess.authorizeService(origin);
  SQLiteStorage.removeItemSync(markerKey({ kind: "service", origin }));
}

export async function authorizeMobileEnvironment(scope: RemoteAccessScope): Promise<void> {
  await mobileAccess.authorizeEnvironment(scope);
  SQLiteStorage.removeItemSync(markerKey({ kind: "environment", ...scope }));
}
export type MobileAccessLease = ReturnType<typeof mobileAccess.lease>;

export function saveMobileSnapshotKey(lease: MobileAccessLease, key: string) {
  return mobileAccess.run(lease, () =>
    serialized(lease.scope.origin, async (name) => {
      lease.signal.throwIfAborted();
      const keys = await readKeys(name);
      lease.signal.throwIfAborted();
      await setItemAsync(name, JSON.stringify({ ...keys, [lease.scope.environmentId]: key }));
      await deleteItemAsync(`sigo.snapshot-key.${lease.scope.environmentId}`);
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

export function bindMobileAccessQueries(client: QueryClient) {
  return mobileAccess.listen((scope, affected) => {
    const fallback = lastTerminalStore.getState();
    const link = fallback && openTerminalLink(fallback, new URL(scope.origin));
    if (
      link &&
      link.service.origin === scope.origin &&
      (scope.kind === "service" || link.environmentId === scope.environmentId)
    ) {
      lastTerminalStore.setState(null);
    }
    clearAccessQueries(client, scope, affected, {
      prefix: `relay:${scope.origin}|`,
      separator: "|",
      resetEnvironment: (key) => resetBotClientState(client, key),
    });
  });
}
