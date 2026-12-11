import { readRelayOrigin } from "@sigo/relay/contract";
import {
  remoteAccessStorageKey,
  remoteAccessStoragePrefix,
  type AccessScopeCleanup,
  type RemoteAccessScope,
} from "@sigo/state/react";
import {
  AGENT_STATES,
  INBOX_GROUPS,
  inboxMarkSchema,
  terminalReferenceSchema,
  type InboxEntry,
  type TerminalInbox,
} from "@sigo/terminals/contract";
import SQLiteStorage from "expo-sqlite/kv-store";
import { z } from "zod";

export const INBOX_SNAPSHOT_PREFIX = "sigo.inbox-snapshot.v1.";
export const INBOX_SNAPSHOT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_INBOX_SNAPSHOT_ENTRIES = 50;
export const MAX_INBOX_SNAPSHOT_BYTES = 32 * 1024;
export const MAX_INBOX_SNAPSHOT_TITLE_LENGTH = 120;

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

function codePointLength(text: string): number {
  return Array.from(text).length;
}

function truncateCodePoints(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : chars.slice(0, max).join("");
}

function folderBasename(cwd: string | null): string | null {
  if (!cwd) return null;
  const segment = cwd.split(/[/\\]/).findLast(Boolean);
  return segment ? truncateCodePoints(segment, MAX_INBOX_SNAPSHOT_TITLE_LENGTH) : null;
}

export function normalizeServiceOrigin(origin: string): string {
  return readRelayOrigin(origin)?.origin ?? origin;
}

const boundedLabelSchema = z
  .string()
  .refine((value) => codePointLength(value) <= MAX_INBOX_SNAPSHOT_TITLE_LENGTH);

const folderBasenameSchema = boundedLabelSchema.refine((value) => !/[/\\]/.test(value));

const nonNegativeIntSchema = z.number().int().nonnegative();
const timestampSchema = nonNegativeIntSchema;
const turnSchema = nonNegativeIntSchema;

// Strict allowlist of display-only metadata fields (ADR-0054): prompt bodies (`message`),
// `request` payloads, `handoff`, `fallback` terminal lists, full paths, and terminal bytes are never stored.
const sanitizedInboxEntrySchema = z
  .object({
    reference: terminalReferenceSchema,
    createdAt: timestampSchema.nullable(),
    group: z.enum(INBOX_GROUPS),
    state: z.enum(AGENT_STATES).nullable(),
    title: boundedLabelSchema,
    agent: boundedLabelSchema.nullable(),
    kind: boundedLabelSchema.nullable(),
    cwd: folderBasenameSchema.nullable(),
    progress: z.number().int().min(0).max(255).nullable(),
    since: timestampSchema.nullable(),
    turn: turnSchema,
    parent: terminalReferenceSchema.nullable(),
    detached: z.literal(true).optional(),
    mark: inboxMarkSchema,
  })
  .strict();

type SanitizedInboxEntry = z.infer<typeof sanitizedInboxEntrySchema>;

const cachedInboxSnapshotSchema = z
  .object({
    savedAt: timestampSchema,
    entries: z.array(sanitizedInboxEntrySchema).max(MAX_INBOX_SNAPSHOT_ENTRIES),
  })
  .strict();

function sanitizeEntry(entry: InboxEntry): SanitizedInboxEntry {
  return {
    reference: entry.reference,
    createdAt: entry.createdAt,
    group: entry.group,
    state: entry.state,
    title: truncateCodePoints(entry.title, MAX_INBOX_SNAPSHOT_TITLE_LENGTH),
    agent:
      entry.agent === null
        ? null
        : truncateCodePoints(entry.agent, MAX_INBOX_SNAPSHOT_TITLE_LENGTH),
    kind:
      entry.kind === null ? null : truncateCodePoints(entry.kind, MAX_INBOX_SNAPSHOT_TITLE_LENGTH),
    cwd: folderBasename(entry.cwd),
    progress: entry.progress,
    since: entry.since,
    turn: entry.turn,
    parent: entry.parent,
    ...(entry.detached ? { detached: true as const } : {}),
    mark: {
      read: entry.mark.read,
      snoozedUntil: entry.mark.snoozedUntil,
      remindedAt: entry.mark.remindedAt,
      muted: entry.mark.muted,
    },
  };
}

function entryTimestamp(entry: SanitizedInboxEntry): number {
  return entry.since ?? entry.createdAt ?? 0;
}

function selectEvictionIndex(entries: readonly SanitizedInboxEntry[]): number {
  let idleIndex = -1;
  let idleTime = Number.POSITIVE_INFINITY;
  let oldestIndex = 0;
  let oldestTime = Number.POSITIVE_INFINITY;
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (!entry) continue;
    const timestamp = entryTimestamp(entry);
    if (entry.group === "idle" && timestamp < idleTime) {
      idleTime = timestamp;
      idleIndex = index;
    }
    if (timestamp < oldestTime) {
      oldestTime = timestamp;
      oldestIndex = index;
    }
  }
  return idleIndex !== -1 ? idleIndex : oldestIndex;
}

function serializeBoundedSnapshot(entries: readonly InboxEntry[], savedAt: number): string {
  const sanitized = entries.map(sanitizeEntry);
  while (sanitized.length > MAX_INBOX_SNAPSHOT_ENTRIES) {
    sanitized.splice(selectEvictionIndex(sanitized), 1);
  }
  let serialized = JSON.stringify({ savedAt, entries: sanitized });
  while (sanitized.length > 0 && utf8ByteLength(serialized) > MAX_INBOX_SNAPSHOT_BYTES) {
    sanitized.splice(selectEvictionIndex(sanitized), 1);
    serialized = JSON.stringify({ savedAt, entries: sanitized });
  }
  return serialized;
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
    entries: parsed.data.entries.map(hydrateEntry),
    fallback: null,
  };
}

function hydrateEntry(entry: SanitizedInboxEntry): InboxEntry {
  return {
    reference: entry.reference,
    createdAt: entry.createdAt,
    group: entry.group,
    state: entry.state,
    title: entry.title,
    agent: entry.agent,
    kind: entry.kind,
    message: null,
    progress: entry.progress,
    since: entry.since,
    turn: entry.turn,
    parent: entry.parent,
    ...(entry.detached ? { detached: true as const } : {}),
    cwd: entry.cwd,
    request: null,
    mark: entry.mark,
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
  const serialized = serializeBoundedSnapshot(inbox.entries, savedAt);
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
