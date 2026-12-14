import { readRelayOrigin } from "@sigo/relay/contract";
import {
  remoteAccessStorageKey,
  remoteAccessStoragePrefix,
  type AccessScopeCleanup,
  type RemoteAccessScope,
} from "@sigo/state/react";
import {
  cachedInboxSnapshotSchema,
  hydrateOfflineInboxEntry,
  MAX_INBOX_SNAPSHOT_BYTES,
  serializeBoundedInboxSnapshot,
} from "@sigo/terminals/client";
import type { TerminalInbox } from "@sigo/terminals/contract";
import SQLiteStorage from "expo-sqlite/kv-store";

export const INBOX_SNAPSHOT_PREFIX = "sigo.inbox-snapshot.v1.";
export const INBOX_SNAPSHOT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export {
  MAX_INBOX_SNAPSHOT_ENTRIES,
  MAX_INBOX_SNAPSHOT_BYTES,
  MAX_INBOX_SNAPSHOT_TITLE_LENGTH,
} from "@sigo/terminals/client";

export interface InboxSnapshotKvStorage {
  getAllKeys(): string[];
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const defaultStorage: InboxSnapshotKvStorage = {
  getAllKeys: () => SQLiteStorage.getAllKeysSync(),
  getItem: (key) => SQLiteStorage.getItemSync(key),
  setItem: (key, value) => SQLiteStorage.setItemSync(key, value),
  removeItem: (key) => SQLiteStorage.removeItemSync(key),
};

const encoder = new TextEncoder();

function utf8ByteLength(text: string): number {
  return encoder.encode(text).byteLength;
}

export function normalizeServiceOrigin(origin: string): string {
  return readRelayOrigin(origin)?.origin ?? origin;
}

export function inboxSnapshotStoragePrefix(origin: string): string {
  return `${INBOX_SNAPSHOT_PREFIX}${remoteAccessStoragePrefix(normalizeServiceOrigin(origin))}`;
}

export function inboxSnapshotStorageKey(scope: RemoteAccessScope): string {
  return `${INBOX_SNAPSHOT_PREFIX}${remoteAccessStorageKey({
    origin: normalizeServiceOrigin(scope.origin),
    environmentId: scope.environmentId,
  })}`;
}

function safeRemove(storage: InboxSnapshotKvStorage, key: string): void {
  try {
    storage.removeItem(key);
  } catch {
    // Non-fatal cleanup for expired or corrupted records during read; fail-closed wipes use eraseInboxSnapshots.
  }
}

export function loadInboxSnapshot(
  scope: RemoteAccessScope,
  options?: { storage?: InboxSnapshotKvStorage; now?: () => number },
): TerminalInbox | undefined {
  const storage = options?.storage ?? defaultStorage;
  const now = options?.now ?? Date.now;
  const key = inboxSnapshotStorageKey(scope);
  const raw = storage.getItem(key);
  if (raw === null) return undefined;
  if (utf8ByteLength(raw) > MAX_INBOX_SNAPSHOT_BYTES) {
    safeRemove(storage, key);
    return undefined;
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    safeRemove(storage, key);
    return undefined;
  }
  const parsed = cachedInboxSnapshotSchema.safeParse(parsedJson);
  if (!parsed.success) {
    safeRemove(storage, key);
    return undefined;
  }
  if (now() - parsed.data.savedAt > INBOX_SNAPSHOT_TTL_MS) {
    safeRemove(storage, key);
    return undefined;
  }
  return {
    entries: parsed.data.entries.map(hydrateOfflineInboxEntry),
    fallback: null,
  };
}

export function saveInboxSnapshot(
  scope: RemoteAccessScope,
  inbox: TerminalInbox,
  options?: { storage?: InboxSnapshotKvStorage; now?: () => number },
): void {
  const storage = options?.storage ?? defaultStorage;
  const now = options?.now ?? Date.now;
  const savedAt = Math.max(0, Math.floor(now()));
  const serialized = serializeBoundedInboxSnapshot(inbox.entries, savedAt);
  storage.setItem(inboxSnapshotStorageKey(scope), serialized);
}

export function removeInboxSnapshot(
  scope: RemoteAccessScope,
  storage: InboxSnapshotKvStorage = defaultStorage,
): void {
  storage.removeItem(inboxSnapshotStorageKey(scope));
}

/** Fail-closed erasure for a closed Service or Environment scope; throws on any storage deletion failure. */
export function eraseInboxSnapshots(
  scope: AccessScopeCleanup,
  storage: InboxSnapshotKvStorage = defaultStorage,
): void {
  if (scope.kind === "environment") {
    storage.removeItem(inboxSnapshotStorageKey(scope));
    return;
  }
  const prefix = inboxSnapshotStoragePrefix(scope.origin);
  const keys = storage.getAllKeys().filter((key) => key.startsWith(prefix));
  let firstError: unknown;
  let failed = false;
  for (const key of keys) {
    try {
      storage.removeItem(key);
    } catch (error) {
      if (!failed) {
        failed = true;
        firstError = error;
      }
    }
  }
  if (failed) throw firstError;
}
