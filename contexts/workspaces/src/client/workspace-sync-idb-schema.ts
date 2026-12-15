import { z } from "zod";

import { workspaceRoleSchema } from "../contract.ts";

// IndexedDB object stores and stored-record schemas for the per-Workspace replica (ADR-0059, SIGO-650).
// Object stores: `meta` (state + leader lease + bulk snapshot), `rows` (collection entity rows), and
// `outbox` (persisted mutations).

export const META_STORE = "meta";
export const ROWS_STORE = "rows";
export const OUTBOX_STORE = "outbox";
export const BY_COLLECTION_INDEX = "byCollection";

export const META_STATE_KEY = "state";
export const META_LEADER_KEY = "leader";
export const META_SNAPSHOT_KEY = "snapshot";

export const storedMetaStateSchema: z.ZodObject<{
  key: z.ZodLiteral<"state">;
  workspaceId: z.ZodString;
  workspaceKey: z.ZodString;
  seq: z.ZodNumber;
  replicaVersion: z.ZodOptional<z.ZodNumber>;
  role: z.ZodOptional<z.ZodNullable<typeof workspaceRoleSchema>>;
  updatedAt: z.ZodNumber;
}> = z.object({
  key: z.literal(META_STATE_KEY),
  workspaceId: z.string(),
  workspaceKey: z.string(),
  seq: z.number().int().min(0),
  replicaVersion: z.number().int().positive().optional(),
  role: workspaceRoleSchema.nullable().optional(),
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

export const storedSnapshotRecordSchema: z.ZodObject<{
  key: z.ZodLiteral<"snapshot">;
  collections: z.ZodRecord<z.ZodString, z.ZodArray<typeof recordSchema>>;
}> = z.object({
  key: z.literal(META_SNAPSHOT_KEY),
  collections: z.record(z.string(), z.array(recordSchema)),
});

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

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function extractItemId(item: Record<string, unknown>, fallbackIndex: number): string {
  const id = item["id"];
  if (typeof id === "string" && id.length > 0) return id;
  return `row-${String(fallbackIndex)}`;
}
