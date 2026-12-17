import { z } from "zod";

import {
  AGENT_STATES,
  INBOX_GROUPS,
  inboxMarkSchema,
  type InboxEntry,
  type TerminalInbox,
} from "./inbox.ts";
import { terminalReferenceSchema } from "./reference.ts";

export const OFFLINE_INBOX_SNAPSHOT_SCHEMA_VERSION = 2 as const;
export const MAX_INBOX_SNAPSHOT_ENTRIES = 50;
export const MAX_INBOX_SNAPSHOT_BYTES: number = 32 * 1024;
export const MAX_INBOX_SNAPSHOT_TITLE_LENGTH = 120;
export const INBOX_DISPLAY_SUBSCRIPTION_PATH = "/api/channel/topics/inbox-display";
const ENVELOPE_BYTES = 256;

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

type SanitizedInboxEntry = Pick<
  InboxEntry,
  | "reference"
  | "createdAt"
  | "group"
  | "state"
  | "title"
  | "agent"
  | "kind"
  | "cwd"
  | "progress"
  | "since"
  | "turn"
  | "parent"
  | "detached"
  | "mark"
>;

export interface OfflineInboxSnapshot {
  readonly schemaVersion: typeof OFFLINE_INBOX_SNAPSHOT_SCHEMA_VERSION;
  readonly savedAt: number;
  readonly entries: SanitizedInboxEntry[];
}

export const cachedInboxSnapshotSchema: z.ZodType<OfflineInboxSnapshot> = z
  .object({
    schemaVersion: z.literal(OFFLINE_INBOX_SNAPSHOT_SCHEMA_VERSION),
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

export function serializeBoundedInboxSnapshot(
  entries: readonly InboxEntry[],
  savedAt: number,
  maxBytes: number = MAX_INBOX_SNAPSHOT_BYTES,
): string {
  const sanitized = entries.map(sanitizeEntry);
  while (sanitized.length > MAX_INBOX_SNAPSHOT_ENTRIES) {
    sanitized.splice(selectEvictionIndex(sanitized), 1);
  }
  let serialized = JSON.stringify({
    schemaVersion: OFFLINE_INBOX_SNAPSHOT_SCHEMA_VERSION,
    savedAt,
    entries: sanitized,
  });
  while (sanitized.length > 0 && utf8ByteLength(serialized) > maxBytes) {
    sanitized.splice(selectEvictionIndex(sanitized), 1);
    serialized = JSON.stringify({
      schemaVersion: OFFLINE_INBOX_SNAPSHOT_SCHEMA_VERSION,
      savedAt,
      entries: sanitized,
    });
  }
  return serialized;
}

export function hydrateOfflineInboxEntry(entry: SanitizedInboxEntry): InboxEntry {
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

/** A bounded display publication with its own cursor, independent of the interactive Inbox. */
export function offlineInboxValue(inbox: TerminalInbox): OfflineInboxSnapshot {
  const encoded = serializeBoundedInboxSnapshot(
    inbox.entries,
    0,
    MAX_INBOX_SNAPSHOT_BYTES - ENVELOPE_BYTES,
  );
  return cachedInboxSnapshotSchema.parse(JSON.parse(encoded));
}

export function readOfflineInbox(value: unknown): TerminalInbox | undefined {
  const parsed = cachedInboxSnapshotSchema.safeParse(value);
  if (parsed.success)
    return { entries: parsed.data.entries.map(hydrateOfflineInboxEntry), fallback: null };
}
