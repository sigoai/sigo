import type { SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

const changeOpSchema: z.ZodEnum<{ upsert: "upsert"; delete: "delete" }> = z.enum([
  "upsert",
  "delete",
]);
const changeRecordSchema: z.ZodObject<{
  seq: z.ZodNumber;
  collection: z.ZodString;
  op: typeof changeOpSchema;
  entityId: z.ZodString;
  payload: z.ZodUnknown;
  actorAccountId: z.ZodNullable<z.ZodString>;
  createdAt: z.ZodNumber;
}> = z.object({
  seq: z.number().int().positive(),
  collection: z.string().min(1),
  op: changeOpSchema,
  entityId: z.string().min(1),
  payload: z.unknown(),
  actorAccountId: z.string().nullable(),
  createdAt: z.number().int(),
});
export type SyncChangeRecord = z.infer<typeof changeRecordSchema>;

/**
 * The one account that may read a change; absent for everyone in the scope. The change log is one
 * sequence, so other accounts still receive the change's `seq` (see `syncChangeFor`).
 */
interface SyncChangeAudience {
  readonly audienceAccountId?: string | undefined;
}
export type SyncChangeInput = Pick<SyncChangeRecord, "collection" | "op" | "entityId" | "payload"> &
  SyncChangeAudience;
/** A change as the store keeps it. It reaches a client only through `syncChangeFor`. */
export type SyncStoredChange = SyncChangeRecord & SyncChangeAudience;

/**
 * The change as `accountId` may see it. Everyone outside the audience gets a deletion with the same
 * `seq`: their sequence has no gap, and a row that was theirs to read before leaves their replica.
 */
export function syncChangeFor(
  change: SyncStoredChange,
  accountId: string | undefined,
): SyncChangeRecord {
  const { audienceAccountId, ...record } = change;
  if (audienceAccountId === undefined || audienceAccountId === accountId) return record;
  return { ...record, op: "delete", payload: null, actorAccountId: null };
}

export interface SyncSnapshotCollection {
  readonly collection: string;
  readonly phase?: "open" | "closed" | undefined;
  readonly items: unknown[];
}

export type SyncPullResult =
  | { readonly mode: "delta"; readonly seq: number; readonly changes: SyncChangeRecord[] }
  | {
      readonly mode: "snapshot";
      readonly seq: number;
      readonly collections: SyncSnapshotCollection[];
    };

export interface SyncMutationResult {
  readonly mutationId: string;
  readonly seq: number;
  readonly result: unknown;
  readonly changes: SyncChangeRecord[];
  readonly deduplicated: boolean;
}

const storedChangeSchema = changeRecordSchema.extend({
  audienceAccountId: z.string().min(1).optional(),
});
const changeRowSchema = z.object({
  seq: z.number().int().positive(),
  collection: z.string(),
  op: changeOpSchema,
  entity_id: z.string(),
  payload: z.string().nullable(),
  actor_account_id: z.string().nullable(),
  audience_account_id: z.string().nullable(),
  created_at: z.number().int(),
});
const mutationRowSchema = z.object({
  seq: z.number().int(),
  result_json: z.string(),
  changes_json: z.string(),
});
const storedChangeListSchema = z.array(storedChangeSchema);
const minSeqRowSchema = z.object({ min_seq: z.number().int().nullable() });
const metaValueRowSchema = z.object({ value: z.string() });

export function readSeq(tx: SqliteExecutor, table: string): number {
  const raw = tx.get(`SELECT value FROM ${table} WHERE key = 'seq'`);
  if (!raw) return 0;
  const parsed = Number.parseInt(metaValueRowSchema.parse(raw).value, 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function appendChange(
  tx: SqliteExecutor,
  tables: { readonly meta: string; readonly changes: string },
  change: SyncChangeInput,
  actorAccountId: string | null,
  now: number,
): SyncStoredChange {
  const seq = readSeq(tx, tables.meta) + 1;
  tx.run(
    `INSERT INTO ${tables.meta} (key, value) VALUES ('seq', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    String(seq),
  );
  const payload = change.payload ?? null;
  tx.run(
    `INSERT INTO ${tables.changes} (seq, collection, op, entity_id, payload, actor_account_id, audience_account_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    seq,
    change.collection,
    change.op,
    change.entityId,
    payload === null ? null : JSON.stringify(payload),
    actorAccountId,
    change.audienceAccountId ?? null,
    now,
  );
  return {
    seq,
    collection: change.collection,
    op: change.op,
    entityId: change.entityId,
    payload,
    actorAccountId,
    createdAt: now,
    audienceAccountId: change.audienceAccountId,
  };
}

export function replayChanges(
  tx: SqliteExecutor,
  table: string,
  sinceSeq: number,
  currentSeq: number,
  retentionCutoff: number,
): SyncStoredChange[] | null {
  if (sinceSeq <= 0 || sinceSeq > currentSeq) return null;
  if (sinceSeq === currentSeq) return [];
  const minSeqRow = tx.get(
    `SELECT MIN(seq) AS min_seq FROM ${table} WHERE created_at > ?`,
    retentionCutoff,
  );
  const minRetainedSeq = minSeqRow ? minSeqRowSchema.parse(minSeqRow).min_seq : null;
  if (minRetainedSeq === null || sinceSeq < minRetainedSeq - 1) return null;

  return tx
    .all(
      `SELECT seq, collection, op, entity_id, payload, actor_account_id, audience_account_id, created_at
     FROM ${table} WHERE seq > ? AND created_at > ? ORDER BY seq ASC`,
      sinceSeq,
      retentionCutoff,
    )
    .map((raw) => {
      const row = changeRowSchema.parse(raw);
      return {
        seq: row.seq,
        collection: row.collection,
        op: row.op,
        entityId: row.entity_id,
        payload: row.payload !== null ? (JSON.parse(row.payload) as unknown) : null,
        actorAccountId: row.actor_account_id,
        createdAt: row.created_at,
        audienceAccountId: row.audience_account_id ?? undefined,
      };
    });
}

export function readRecordedMutation(
  tx: SqliteExecutor,
  table: string,
  mutationId: string,
): (Omit<SyncMutationResult, "changes"> & { readonly changes: SyncStoredChange[] }) | null {
  const raw = tx.get(
    `SELECT seq, result_json, changes_json FROM ${table} WHERE mutation_id = ?`,
    mutationId,
  );
  if (!raw) return null;
  const row = mutationRowSchema.parse(raw);
  const changes = storedChangeListSchema.safeParse(JSON.parse(row.changes_json) as unknown);
  return {
    mutationId,
    seq: row.seq,
    result: JSON.parse(row.result_json) as unknown,
    changes: changes.success ? changes.data : [],
    deduplicated: true,
  };
}

export function sortSnapshotCollections(
  collections: readonly SyncSnapshotCollection[],
): SyncSnapshotCollection[] {
  const open: SyncSnapshotCollection[] = [];
  const closed: SyncSnapshotCollection[] = [];
  for (const collection of collections) {
    if (collection.phase === "closed") closed.push(collection);
    else open.push(collection);
  }
  return [...open, ...closed];
}
