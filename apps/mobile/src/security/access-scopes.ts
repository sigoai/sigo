import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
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

import { readStoredBearer } from "../account/account-client.ts";
import { botOutgoing } from "../bots/bot-outgoing.ts";
import { botPictureTrays } from "../bots/bot-picture-trays.ts";
import { botOutgoingStorage } from "../storage/bot-outgoing-storage.ts";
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
import { terminalPictures } from "../terminal-pictures.ts";

let snapshotQueries: QueryClient | undefined;

/** The session in use, while it lasts. */
export function mobileSession(origin: string) {
  const session = accountSessionSchema.safeParse(
    snapshotQueries?.getQueryData(accountQueryKeys.session(origin)),
  );
  if (session.success && session.data && session.data.session.expiresAt.getTime() > Date.now())
    return session.data;
  return undefined;
}

export function mobileSnapshotAccount(origin: string): string | undefined {
  return mobileSession(origin)?.user.id;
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
    Promise.resolve().then(() => {
      botOutgoingStorage.erase(scope);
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
  z.object({
    kind: z.literal("service"),
    origin: serviceOrigin,
    replacement: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
  }),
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

export function bearerReceipt(bearer: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(bearer)));
}

function readRecord(key: string) {
  try {
    const raw = key.startsWith(markerPrefix) ? SQLiteStorage.getItemSync(key) : null;
    const scope = raw ? markerSchema.safeParse(JSON.parse(raw)) : undefined;
    if (scope?.success && markerKey(scope.data) === key) return scope.data;
  } catch {
    // A malformed record must not skip the remaining fences.
  }
}

function readMarker(key: string): AccessFenceEntry[] {
  const record = readRecord(key);
  if (!record) return [];
  if (record.kind === "environment")
    return [{ scope: record, reason: new AccessRefused("grant_rejected") }];
  if (record.replacement && !matchesReplacement(record.origin, record.replacement)) return [];
  const { origin } = record;
  return [{ scope: { kind: "service", origin } }];
}

function matchesReplacement(origin: string, receipt: string): boolean {
  const bearer = readStoredBearer(new URL(origin));
  return !!bearer && bearerReceipt(bearer) === receipt;
}

function markClosed(scope: AccessScopeCleanup): void {
  try {
    const key = markerKey(scope);
    const record = readRecord(key);
    if (record?.kind === "service" && record.replacement) return;
    SQLiteStorage.setItemSync(key, JSON.stringify(scope));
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
terminalPictures.bindAccess(mobileAccess);
botPictureTrays.bindAccess(mobileAccess);
botOutgoing.bindAccess(mobileAccess);
const mobileLifecycle = createAccessLifecycle(mobileAccess, mobileFences);
const closureRevisions = new Map<string, number>();

export function mobileServiceCloseRevision(origin: string): number {
  return closureRevisions.get(origin) ?? 0;
}

export function restoreMobileAccessFences(): void {
  // Without `subscribe` there is nothing to follow, so stopping keeps every call a full replay.
  mobileLifecycle.restore()();
  let entries: AccessFenceEntry[];
  try {
    entries = mobileFences.list();
  } catch {
    // SQLite may be unavailable at startup. The in-memory fences still apply.
    return;
  }
  for (const { scope } of entries) {
    if (scope.kind !== "service") continue;
    const record = readRecord(markerKey(scope));
    if (record?.kind !== "service" || !record.replacement) continue;
    void finishServiceReplacement(scope.origin, record.replacement).catch(() => {
      // Access stays fenced if storage cleanup needs another attempt.
    });
  }
}

export function authorizeMobileService(origin: string, commit?: () => void): Promise<void> {
  return mobileLifecycle.authorizeService(origin, commit);
}

/** The candidate cookie commits synchronously. The previous scope stays open if that write fails. */
export function commitMobileServiceReplacement(
  origin: string,
  bearer: string,
  commit: () => void,
): () => Promise<void> {
  const scope = { kind: "service", origin } as const;
  const key = markerKey(scope);
  const prior = SQLiteStorage.getItemSync(key);
  const replacement = bearerReceipt(bearer);
  SQLiteStorage.setItemSync(key, JSON.stringify({ ...scope, replacement }));
  try {
    commit();
  } catch (error) {
    if (matchesReplacement(origin, replacement)) {
      // A failed rollback can still leave the candidate cookie installed. Keep its fence.
      void mobileLifecycle.closeService(origin);
      throw error;
    }
    if (prior) SQLiteStorage.setItemSync(key, prior);
    else SQLiteStorage.removeItemSync(key);
    throw error;
  }
  // Retire leases and invalidate old Account queries in the same turn as the credential swap.
  void mobileLifecycle.closeService(origin);
  return () => finishServiceReplacement(origin, replacement);
}

async function finishServiceReplacement(origin: string, receipt: string): Promise<void> {
  const record = readRecord(markerKey({ kind: "service", origin }));
  const revision = mobileServiceCloseRevision(origin);
  if (
    record?.kind !== "service" ||
    record.replacement !== receipt ||
    !matchesReplacement(origin, receipt)
  )
    throw new ServiceReplacementInterrupted();
  try {
    await mobileLifecycle.authorizeService(origin, () => {
      if (!matchesReplacement(origin, receipt)) throw new ServiceReplacementInterrupted();
    });
  } catch (error) {
    if (revision !== mobileServiceCloseRevision(origin)) throw new ServiceReplacementInterrupted();
    throw error;
  }
}

export class ServiceReplacementInterrupted extends Error {
  override name = "ServiceReplacementInterrupted";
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
  closureRevisions.set(origin, mobileServiceCloseRevision(origin) + 1);
  const scope = { kind: "service", origin } as const;
  try {
    SQLiteStorage.setItemSync(markerKey(scope), JSON.stringify(scope));
  } catch {
    // The closure still supersedes any in-process authorization.
  }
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
