import { AccessRefused } from "@sigo/access/client";
import { accountSessionSchema } from "@sigo/accounts/contract";
import { accountQueryKeys, accountSessionCleanup } from "@sigo/accounts/headless";
import { botCleanup } from "@sigo/bots/headless";
import { cloudStatusCleanup } from "@sigo/cloud-environments/headless";
import type { InboxSnapshotCache } from "@sigo/environment/client";
import { readRelayOrigin } from "@sigo/relay/contract";
import {
  createAccessLifecycle,
  createAccessScopeCoordinator,
  type AccessFenceEntry,
  type AccessFenceStore,
  type AccessScopeCleanup,
  type RemoteAccessScope,
  remoteAccessStorageKey,
} from "@sigo/state/react";
import type { TerminalInbox } from "@sigo/terminals/contract";
import { workspacesCleanup } from "@sigo/workspaces/headless";
import type { QueryClient } from "@tanstack/react-query";
import { deleteItemAsync, getItemAsync, setItemAsync } from "expo-secure-store";
import SQLiteStorage from "expo-sqlite/kv-store";
import { z } from "zod";

import {
  eraseInboxSnapshots,
  loadInboxSnapshot,
  normalizeServiceOrigin,
  removeInboxSnapshot,
  saveInboxSnapshot,
} from "../storage/inbox-snapshot-cache.ts";
import { terminalInputStorage } from "../storage/terminal-input-storage.ts";
import { botDrafts, terminalDrafts } from "../terminal-drafts.ts";
import { terminalHistory } from "../terminal-history.ts";

let snapshotQueries: QueryClient | undefined;

export function mobileSnapshotAccount(origin: string): string | undefined {
  const session = accountSessionSchema.safeParse(
    snapshotQueries?.getQueryData(accountQueryKeys.session(origin)),
  );
  if (session.success && session.data && session.data.session.expiresAt.getTime() > Date.now())
    return session.data.user.id;
  return undefined;
}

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
    import("../storage/offline-snapshot-db.ts").then((db) => db.eraseMobileOfflineSnapshots(scope)),
    Promise.resolve().then(() => {
      eraseInboxSnapshots(scope);
    }),
    // Terminal message box drafts and send history hold prompt text (SIGO-716).
    Promise.resolve().then(() => {
      terminalInputStorage.erase(scope);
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

function readMarker(key: string): AccessFenceEntry[] {
  try {
    const raw = key.startsWith(markerPrefix) ? SQLiteStorage.getItemSync(key) : null;
    const scope = raw ? markerSchema.safeParse(JSON.parse(raw)) : undefined;
    if (!scope?.success || markerKey(scope.data) !== key) return [];
    if (scope.data.kind === "service") return [{ scope: scope.data }];
    return [{ scope: scope.data, reason: new AccessRefused("grant_rejected") }];
  } catch {
    // A malformed record must not skip the remaining fences.
    return [];
  }
}

function markClosed(scope: AccessScopeCleanup): void {
  try {
    SQLiteStorage.setItemSync(markerKey(scope), JSON.stringify(scope));
  } catch {
    // Keep the in-memory fence when local storage is unavailable.
  }
}

// Mobile has a single renderer, so there are no external fence changes to subscribe to.
const mobileFences: AccessFenceStore = {
  markClosed,
  // A removal failure rejects the authorization: a surviving marker would re-close the scope and
  // erase its snapshot keys on the next launch.
  markOpen: (scope) => SQLiteStorage.removeItemSync(markerKey(scope)),
  // Mobile can start when SQLite is unavailable; the lifecycle treats a throwing list as empty.
  list: () => SQLiteStorage.getAllKeysSync().flatMap(readMarker),
};

export const mobileAccess = createAccessScopeCoordinator(eraseKeys);
terminalDrafts.bindAccess(mobileAccess);
botDrafts.bindAccess(mobileAccess);
terminalHistory.bindAccess(mobileAccess);
const mobileLifecycle = createAccessLifecycle(mobileAccess, mobileFences);

export function restoreMobileAccessFences(): void {
  // Without `subscribe` there is nothing to follow, so stopping keeps every call a full replay.
  mobileLifecycle.restore()();
}

export function authorizeMobileService(origin: string, commit?: () => void): Promise<void> {
  return mobileLifecycle.authorizeService(origin, commit);
}

export function authorizeMobileEnvironment(scope: RemoteAccessScope): Promise<void> {
  return mobileLifecycle.authorizeEnvironment(scope);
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

/** Mobile offline Inbox metadata cache port gated by `mobileAccess` fences and write draining. */
export function createMobileInboxSnapshotCache(origin: string): Omit<
  InboxSnapshotCache<TerminalInbox>,
  "load"
> & {
  load(environmentId: string): TerminalInbox | undefined;
} {
  const normalized = normalizeServiceOrigin(origin);
  return {
    load(environmentId) {
      const scope = { origin: normalized, environmentId };
      if (mobileAccess.isClosed(scope)) return undefined;
      return loadInboxSnapshot(scope);
    },
    save(environmentId, inbox) {
      const scope = { origin: normalized, environmentId };
      const lease = mobileAccess.lease(scope);
      if (lease.signal.aborted) return;
      return mobileAccess
        .run(lease, async () => {
          lease.signal.throwIfAborted();
          saveInboxSnapshot(scope, inbox);
        })
        .then(() => undefined);
    },
    remove(environmentId) {
      removeInboxSnapshot({ origin: normalized, environmentId });
    },
  };
}

export function clearMobileService(origin: string): Promise<void> {
  return mobileLifecycle.closeService(origin);
}

export function clearMobileEnvironment(lease: MobileAccessLease, reason?: unknown): Promise<void> {
  return mobileLifecycle.closeEnvironment(lease, reason);
}

const accessCleanupParticipants = [
  accountSessionCleanup,
  cloudStatusCleanup,
  botCleanup,
  workspacesCleanup,
];

export function bindMobileAccessQueries(client: QueryClient): () => void {
  snapshotQueries = client;
  const unbind = mobileLifecycle.bindQueries(client, accessCleanupParticipants);
  return () => {
    if (snapshotQueries === client) snapshotQueries = undefined;
    unbind();
  };
}
