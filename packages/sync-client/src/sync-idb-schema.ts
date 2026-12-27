import { z } from "zod";

import { syncRoleSchema } from "./protocol.ts";
import { SyncRowError } from "./sync-row-error.ts";

// IndexedDB object stores and stored-record schemas for the per-scope replica (ADR-0059, SIGO-650).
// Object stores: `meta` (state + leader lease + bulk snapshot), `rows` (collection entity rows), and
// `outbox` (persisted mutations).

export const META_STORE = "meta";
export const ROWS_STORE = "rows";
export const OUTBOX_STORE = "outbox";
export const BY_COLLECTION_INDEX = "byCollection";
/** On `rows` and on the deferred chunks in `meta`: the partitions that a record has rows of. */
export const BY_PARTITION_INDEX = "byPartition";

export const META_STATE_KEY = "state";
export const META_LEADER_KEY = "leader";
/** Version 1 kept the snapshot in this one record. */
export const META_SNAPSHOT_KEY = "snapshot";
/** Prefix of the records that hold some rows each of the collections in a first view. */
export const META_SNAPSHOT_PREFIX = "snapshot:";
/** Prefix of the records that hold one chunk each of the collections a first view does not need. */
export const META_DEFERRED_PREFIX = "deferred:";

/** The deferred collections of the stored snapshot. Absent until all of their chunks are stored. */
export const storedDeferredSchema: z.ZodObject<{
  collections: z.ZodArray<z.ZodString>;
  chunks: z.ZodNumber;
}> = z.object({
  collections: z.array(z.string().min(1)),
  chunks: z.number().int().min(0),
});

export const storedDeferredChunkSchema: z.ZodObject<{
  collection: z.ZodString;
  items: z.ZodArray<z.ZodUnknown>;
}> = z.object({ collection: z.string().min(1), items: z.array(z.unknown()) });

/** The collections of the first view, also those without rows, and in how many records they are. */
export const storedSnapshotSchema: typeof storedDeferredSchema = storedDeferredSchema;
export type StoredSnapshot = z.infer<typeof storedSnapshotSchema>;

export const storedMetaStateSchema: z.ZodObject<{
  key: z.ZodLiteral<"state">;
  scopeKey: z.ZodString;
  seq: z.ZodNumber;
  role: z.ZodOptional<z.ZodNullable<typeof syncRoleSchema>>;
  snapshot: z.ZodOptional<typeof storedSnapshotSchema>;
  deferred: z.ZodOptional<typeof storedDeferredSchema>;
  updatedAt: z.ZodNumber;
}> = z.object({
  key: z.literal(META_STATE_KEY),
  scopeKey: z.string(),
  seq: z.number().int().min(0),
  role: syncRoleSchema.nullable().optional(),
  snapshot: storedSnapshotSchema.optional(),
  deferred: storedDeferredSchema.optional(),
  updatedAt: z.number().int(),
});

export const storedLeaderLeaseSchema: z.ZodObject<{
  key: z.ZodLiteral<"leader">;
  tabId: z.ZodString;
  expiresAt: z.ZodNumber;
}> = z.object({
  key: z.literal(META_LEADER_KEY),
  tabId: z.string().min(1),
  expiresAt: z.number().int(),
});

export const recordSchema: z.ZodRecord<z.ZodString, z.ZodUnknown> = z.record(
  z.string(),
  z.unknown(),
);

export const storedRowRecordSchema: z.ZodObject<{
  pk: z.ZodString;
  collection: z.ZodString;
  id: z.ZodString;
  op: z.ZodOptional<z.ZodEnum<{ upsert: "upsert"; delete: "delete" }>>;
  item: z.ZodNullable<typeof recordSchema>;
}> = z.object({
  pk: z.string(),
  collection: z.string().min(1),
  id: z.string().min(1),
  op: z.enum(["upsert", "delete"]).optional(),
  item: recordSchema.nullable(),
});

export const storedOutboxRecordSchema: z.ZodObject<{
  key: z.ZodString;
  value: z.ZodString;
}> = z.object({
  key: z.string().min(1),
  value: z.string(),
});

/** Primary key for one collection row: collection and entity id joined by NUL. */
export function rowPrimaryKey(collection: string, id: string): string {
  return `${collection}\0${id}`;
}

/** Index keys of partitions: collection and partition joined by NUL. A partition that is not known is empty. */
export function partitionKeys(
  collection: string,
  partitions: readonly (string | null)[] = [],
): string[] {
  return partitions.map((partition) => `${collection}\0${partition ?? ""}`);
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function extractItemId(item: Record<string, unknown>, fallbackIndex: number): string {
  const id = item["id"];
  if (typeof id === "string" && id.length > 0) return id;
  return `row-${String(fallbackIndex)}`;
}

export function readStoredText(raw: unknown, key: string): string | null {
  const value = isPlainRecord(raw) ? raw[key] : undefined;
  return typeof value === "string" ? value : null;
}

export function invalidRecord(
  collection: string | null,
  id: string | null,
  raw: unknown,
): SyncRowError {
  const { error } = recordSchema.safeParse(raw);
  return new SyncRowError(collection, id, error ?? new z.ZodError([]));
}
