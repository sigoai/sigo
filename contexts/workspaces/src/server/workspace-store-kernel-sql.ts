import type { SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

import { workspaceRoleSchema } from "../contract.ts";
import type { WorkspaceEntityLifecycleEvent } from "./workspace-store-kernel-types.ts";

export const KERNEL_PURGE_ALARM_OWNER = "kernel:workspace_purge";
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
