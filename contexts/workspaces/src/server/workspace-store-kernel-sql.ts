import type { SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

import { workspaceRoleSchema } from "../contract.ts";
import {
  workspaceChangeOpSchema,
  workspaceChangeRecordSchema,
  type WorkspaceChangeRecord,
  type WorkspaceSnapshotCollection,
} from "../sync-contract.ts";
import type {
  WorkspaceChangeInput,
  WorkspaceEntityLifecycleEvent,
} from "./workspace-store-kernel-types.ts";

// Kernel SQL primitives: named alarm owners, row schemas, and the transaction helpers shared by the
// roster, mutation, read, and lifecycle collaborators.

export const KERNEL_PURGE_ALARM_OWNER = "kernel:workspace_purge";
export const KERNEL_RETENTION_ALARM_OWNER = "kernel:retention_cleanup";
export const ENTITY_PURGE_ALARM_PREFIX = "kernel:entity_purge:";
export const ENTITY_PURGE_RETRY_MS = 60_000;
export const entityPurgeTargetSchema: z.ZodTuple<[z.ZodString, z.ZodString]> = z.tuple([
  z.string(),
  z.string(),
]);

export function entityPurgeAlarmOwner(
  event: Pick<WorkspaceEntityLifecycleEvent, "entityType" | "entityId">,
): string {
  return ENTITY_PURGE_ALARM_PREFIX + JSON.stringify([event.entityType, event.entityId]);
}

export const metaValueRowSchema: z.ZodObject<{ value: z.ZodString }> = z.object({
  value: z.string(),
});
export const rosterRowSchema: z.ZodObject<{
  account_id: z.ZodString;
  role: typeof workspaceRoleSchema;
  display_name: z.ZodOptional<z.ZodNullable<z.ZodString>>;
}> = z.object({
  account_id: z.string(),
  role: workspaceRoleSchema,
  display_name: z.string().nullable().optional(),
});
export const counterRowSchema: z.ZodObject<{ value: z.ZodNumber }> = z.object({
  value: z.number().int(),
});
export const mutationRowSchema: z.ZodObject<{
  seq: z.ZodNumber;
  result_json: z.ZodString;
  changes_json: z.ZodString;
}> = z.object({
  seq: z.number().int(),
  result_json: z.string(),
  changes_json: z.string(),
});
export const changeRecordListSchema: z.ZodArray<typeof workspaceChangeRecordSchema> = z.array(
  workspaceChangeRecordSchema,
);
export const minCreatedAtRowSchema: z.ZodObject<{
  min_created_at: z.ZodNullable<z.ZodNumber>;
}> = z.object({ min_created_at: z.number().int().nullable() });
export const changeRowSchema: z.ZodObject<{
  seq: z.ZodNumber;
  collection: z.ZodString;
  op: typeof workspaceChangeOpSchema;
  entity_id: z.ZodString;
  payload: z.ZodNullable<z.ZodString>;
  actor_account_id: z.ZodNullable<z.ZodString>;
  created_at: z.ZodNumber;
}> = z.object({
  seq: z.number().int().positive(),
  collection: z.string(),
  op: workspaceChangeOpSchema,
  entity_id: z.string(),
  payload: z.string().nullable(),
  actor_account_id: z.string().nullable(),
  created_at: z.number().int(),
});
export const roomRowSchema: z.ZodObject<{
  room_id: z.ZodString;
  entity_type: z.ZodString;
  entity_id: z.ZodString;
  is_open: z.ZodNumber;
  generation: z.ZodNumber;
  created_at: z.ZodNumber;
}> = z.object({
  room_id: z.string(),
  entity_type: z.string(),
  entity_id: z.string(),
  is_open: z.number().int(),
  generation: z.number().int().positive(),
  created_at: z.number().int(),
});
export const alarmRowSchema: z.ZodObject<{
  owner: z.ZodString;
  scheduled_at: z.ZodNumber;
}> = z.object({
  owner: z.string(),
  scheduled_at: z.number().int(),
});
export const minSeqRowSchema: z.ZodObject<{ min_seq: z.ZodNullable<z.ZodNumber> }> = z.object({
  min_seq: z.number().int().nullable(),
});

export function readMeta(tx: SqliteExecutor, key: string): string | undefined {
  const raw = tx.get("SELECT value FROM ws_meta WHERE key = ?", key);
  if (!raw) return undefined;
  return metaValueRowSchema.parse(raw).value;
}

export function writeMeta(tx: SqliteExecutor, key: string, value: string): void {
  tx.run(
    "INSERT INTO ws_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    key,
    value,
  );
}

export function deleteMeta(tx: SqliteExecutor, key: string): void {
  tx.run("DELETE FROM ws_meta WHERE key = ?", key);
}

export function readIntMeta(tx: SqliteExecutor, key: string, fallback = 0): number {
  const raw = readMeta(tx, key);
  if (raw === undefined) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function nextCounterTx(tx: SqliteExecutor, name: string): number {
  const existing = tx.get("SELECT value FROM ws_counters WHERE name = ?", name);
  const next = existing ? counterRowSchema.parse(existing).value + 1 : 1;
  tx.run(
    "INSERT INTO ws_counters (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value",
    name,
    next,
  );
  return next;
}

export function emitChangeTx(
  tx: SqliteExecutor,
  actorAccountId: string | null,
  now: number,
  change: WorkspaceChangeInput,
): WorkspaceChangeRecord {
  const nextSeq = readIntMeta(tx, "seq", 0) + 1;
  writeMeta(tx, "seq", String(nextSeq));
  const payloadJson =
    change.payload === undefined || change.payload === null ? null : JSON.stringify(change.payload);
  tx.run(
    `INSERT INTO ws_changes (seq, collection, op, entity_id, payload, actor_account_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    nextSeq,
    change.collection,
    change.op,
    change.entityId,
    payloadJson,
    actorAccountId,
    now,
  );
  return {
    seq: nextSeq,
    collection: change.collection,
    op: change.op,
    entityId: change.entityId,
    payload: change.payload ?? null,
    actorAccountId,
    createdAt: now,
  };
}

export function setAlarmTx(tx: SqliteExecutor, owner: string, atMs: number): void {
  tx.run(
    "INSERT INTO ws_alarms (owner, scheduled_at) VALUES (?, ?) ON CONFLICT(owner) DO UPDATE SET scheduled_at = excluded.scheduled_at",
    owner,
    atMs,
  );
}

export function deleteAlarmTx(tx: SqliteExecutor, owner: string): void {
  tx.run("DELETE FROM ws_alarms WHERE owner = ?", owner);
}

export function sortSnapshotCollections(
  collections: readonly WorkspaceSnapshotCollection[],
): WorkspaceSnapshotCollection[] {
  const open: WorkspaceSnapshotCollection[] = [];
  const closed: WorkspaceSnapshotCollection[] = [];
  for (const col of collections) {
    if (col.phase === "closed") closed.push(col);
    else open.push(col);
  }
  return [...open, ...closed];
}

export function scheduleNextRetentionAlarmTx(
  tx: SqliteExecutor,
  changeLogRetentionMs: number,
  mutationRetentionMs: number,
): void {
  const oldestChangeRow = tx.get("SELECT MIN(created_at) AS min_created_at FROM ws_changes");
  const oldestChange = oldestChangeRow
    ? minCreatedAtRowSchema.parse(oldestChangeRow).min_created_at
    : null;
  const oldestMutationRow = tx.get("SELECT MIN(created_at) AS min_created_at FROM ws_mutations");
  const oldestMutation = oldestMutationRow
    ? minCreatedAtRowSchema.parse(oldestMutationRow).min_created_at
    : null;

  let nextExpiry: number | null = null;
  if (oldestChange !== null) {
    nextExpiry = oldestChange + changeLogRetentionMs;
  }
  if (oldestMutation !== null) {
    const mutationExpiry = oldestMutation + mutationRetentionMs;
    nextExpiry = nextExpiry === null ? mutationExpiry : Math.min(nextExpiry, mutationExpiry);
  }

  if (nextExpiry !== null) {
    setAlarmTx(tx, KERNEL_RETENTION_ALARM_OWNER, nextExpiry);
  } else {
    deleteAlarmTx(tx, KERNEL_RETENTION_ALARM_OWNER);
  }
}

export function pruneExpiredRetentionTx(
  tx: SqliteExecutor,
  now: number,
  changeLogRetentionMs: number,
  mutationRetentionMs: number,
): void {
  tx.run("DELETE FROM ws_changes WHERE created_at <= ?", now - changeLogRetentionMs);
  tx.run("DELETE FROM ws_mutations WHERE created_at <= ?", now - mutationRetentionMs);
  scheduleNextRetentionAlarmTx(tx, changeLogRetentionMs, mutationRetentionMs);
}
