import { z } from "zod";

const DAY = 24 * 60 * 60 * 1000;

export const offlineSnapshotTtl: number = 7 * DAY;
export const OFFLINE_SNAPSHOT_SCHEMA_VERSION = 2 as const;

const cursorSchema: z.ZodType<OfflineSnapshotCursor> = z.object({
  generation: z.guid(),
  seq: z.number().int().positive(),
});
const persistedSnapshotSchema = z.strictObject({
  schemaVersion: z.literal(OFFLINE_SNAPSHOT_SCHEMA_VERSION),
  savedAt: z.number().int().nonnegative(),
  cursor: cursorSchema.optional(),
  value: z.unknown(),
});
export interface OfflineSnapshotCursor {
  readonly generation: string;
  readonly seq: number;
}

export interface OfflineSnapshot {
  readonly savedAt: number;
  readonly cursor?: OfflineSnapshotCursor | undefined;
  readonly value: unknown;
}

export interface OfflineSnapshotScope {
  readonly origin: string;
  readonly accountId: string;
  readonly environmentId: string;
}

export function offlineSnapshotKey(scope: OfflineSnapshotScope, topic: string): string {
  return JSON.stringify([
    new URL(scope.origin).origin,
    scope.accountId,
    scope.environmentId,
    topic,
  ]);
}

export function offlineSnapshotBytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

export function encodeOfflineSnapshot(
  value: unknown,
  maxBytes: number,
  cursor?: OfflineSnapshotCursor,
  now: number = Date.now(),
): string | undefined {
  const record = JSON.stringify({
    schemaVersion: OFFLINE_SNAPSHOT_SCHEMA_VERSION,
    savedAt: now,
    cursor,
    value,
  });
  if (offlineSnapshotBytes(record) <= maxBytes) return record;
  return undefined;
}

export function decodeOfflineSnapshot(
  encoded: string,
  maxBytes: number,
  now: number = Date.now(),
): OfflineSnapshot | undefined {
  if (offlineSnapshotBytes(encoded) > maxBytes) return undefined;
  try {
    const parsed = persistedSnapshotSchema.safeParse(JSON.parse(encoded));
    if (
      !parsed.success ||
      parsed.data.savedAt > now ||
      now - parsed.data.savedAt >= offlineSnapshotTtl ||
      parsed.data.value === undefined
    ) {
      return undefined;
    }
    return {
      savedAt: parsed.data.savedAt,
      ...(parsed.data.cursor !== undefined && { cursor: parsed.data.cursor }),
      value: parsed.data.value,
    };
  } catch {
    return undefined;
  }
}

/** Accept a fetched cursor only when the persisted display schema preserves the complete topic value. */
export function offlineSnapshotMatches(display: unknown, wire: unknown): boolean {
  if (Object.is(display, wire)) return true;
  if (Array.isArray(display) || Array.isArray(wire)) {
    return (
      Array.isArray(display) &&
      Array.isArray(wire) &&
      display.length === wire.length &&
      display.every((value, index) => offlineSnapshotMatches(value, wire[index]))
    );
  }
  if (!display || !wire || typeof display !== "object" || typeof wire !== "object") return false;
  const entries = Object.entries(display);
  if (entries.length !== Object.keys(wire).length) return false;
  return entries.every(
    ([key, value]) =>
      Object.hasOwn(wire, key) && offlineSnapshotMatches(value, Reflect.get(wire, key)),
  );
}
