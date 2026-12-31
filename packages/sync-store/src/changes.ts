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
  /**
   * Nobody else ever had the entity, so others are not told which one it is. Without it they get its id,
   * because a row that was shared before has to leave their replicas.
   */
  readonly neverShared?: true | undefined;
}
export type SyncChangeInput = Pick<SyncChangeRecord, "collection" | "op" | "entityId" | "payload"> &
  SyncChangeAudience;
/** A change as the store keeps it. It reaches a client only through `syncChangeFor`. */
export type SyncStoredChange = SyncChangeRecord & SyncChangeAudience;

/** Stands for the collection and the entity of a change that others may not know about. */
const WITHHELD = "withheld";

/**
 * The change as `accountId` may see it. Everyone outside the audience gets a deletion with the same
 * `seq`: their sequence has no gap, and a row that was theirs to read before leaves their replica.
 */
export function syncChangeFor(
  change: SyncStoredChange,
  accountId: string | undefined,
): SyncChangeRecord {
  const { audienceAccountId, neverShared, ...record } = change;
  if (audienceAccountId === undefined || audienceAccountId === accountId) return record;
  return {
    ...record,
    ...(neverShared && { collection: WITHHELD, entityId: WITHHELD }),
    op: "delete",
    payload: null,
    actorAccountId: null,
  };
}

export interface SyncSnapshotCollection {
  readonly collection: string;
  /** A first view does not need it, so it is sent after the others. The caller orders them. */
  readonly deferred?: true | undefined;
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
  neverShared: z.literal(true).optional(),
});
const changeRowSchema = z.object({
  seq: z.number().int().positive(),
  collection: z.string(),
  op: changeOpSchema,
  entity_id: z.string(),
  payload: z.string().nullable(),
  actor_account_id: z.string().nullable(),
  audience_account_id: z.string().nullable(),
  never_shared: z.number().int(),
  created_at: z.number().int(),
});
const mutationRowSchema = z.object({
  actor_account_id: z.string(),
  mutation_type: z.string(),
  seq: z.number().int(),
  result_json: z.string(),
  changes_json: z.string(),
});
const recordedTextRowSchema = z.object({
  receipt_row: z.number(),
  result_json: z.string(),
  changes_json: z.string(),
});
const storedChangeListSchema = z.array(storedChangeSchema);
/**
 * A receipt points at its changes in the log instead of repeating them. One write can emit every row of a
 * scope, and SQLite in a Durable Object refuses a row above 2 MB. Receipts from before hold the list itself.
 */
const receiptChangesSchema = z.union([
  z.object({ fromSeq: z.number().int().positive() }),
  storedChangeListSchema,
]);

export function receiptChangesJson(changes: readonly SyncStoredChange[]): string {
  const first = changes[0];
  return JSON.stringify(first ? { fromSeq: first.seq } : []);
}
const minSeqRowSchema = z.object({ min_seq: z.number().int().nullable() });
const CHANGE_COLUMNS =
  "seq, collection, op, entity_id, payload, actor_account_id, audience_account_id, never_shared, created_at";

function readChangeRow(raw: unknown): SyncStoredChange {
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
    neverShared: row.never_shared === 1 ? true : undefined,
  };
}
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
    `INSERT INTO ${tables.changes} (seq, collection, op, entity_id, payload, actor_account_id, audience_account_id, never_shared, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    seq,
    change.collection,
    change.op,
    change.entityId,
    payload === null ? null : JSON.stringify(payload),
    actorAccountId,
    change.audienceAccountId ?? null,
    change.neverShared ? 1 : 0,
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
    neverShared: change.neverShared,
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
      `SELECT ${CHANGE_COLUMNS} FROM ${table} WHERE seq > ? AND created_at > ? ORDER BY seq ASC`,
      sinceSeq,
      retentionCutoff,
    )
    .map(readChangeRow);
}

export function readRecordedMutation(
  tx: SqliteExecutor,
  tables: { readonly changes: string; readonly mutations: string },
  mutationId: string,
  generation?: number,
):
  | (Omit<SyncMutationResult, "changes"> & {
      readonly changes: SyncStoredChange[];
      actorAccountId: string;
      type: string;
    })
  | null {
  const raw = tx.get(
    `SELECT seq, actor_account_id,mutation_type,result_json, changes_json FROM ${tables.mutations} WHERE mutation_id = ? ${generation === undefined ? "" : "AND recovery_generation=?"}`,
    mutationId,
    ...(generation === undefined ? [] : [generation]),
  );
  if (!raw) return null;
  const row = mutationRowSchema.parse(raw);
  const parsed = receiptChangesSchema.safeParse(JSON.parse(row.changes_json) as unknown);
  const recorded = parsed.success ? parsed.data : [];
  const changes =
    "fromSeq" in recorded
      ? tx
          .all(
            `SELECT ${CHANGE_COLUMNS} FROM ${tables.changes} WHERE seq BETWEEN ? AND ? ORDER BY seq ASC`,
            recorded.fromSeq,
            row.seq,
          )
          .map(readChangeRow)
      : recorded;
  return {
    mutationId,
    actorAccountId: row.actor_account_id,
    type: row.mutation_type,
    seq: row.seq,
    result: JSON.parse(row.result_json) as unknown,
    changes,
    deduplicated: true,
  };
}

export interface SyncEntityRedaction {
  readonly collection: string;
  readonly entityId: string;
  /**
   * Takes the entity out of a recorded mutation result. The result must stay one that the mutation
   * could return, because a client that never heard back is still answered with it.
   */
  readonly redactResult: (result: unknown) => unknown;
  /** Rows of this collection may quote the entity. Every version that names its id is removed as well. */
  readonly quotedIn?: string | undefined;
}

/**
 * Removes every retained version of an entity from the change log and from the recorded mutations.
 * Each change keeps its `seq` and becomes a deletion, so a client that catches up sees no gap.
 */
export function redactEntityHistory(
  tx: SqliteExecutor,
  tables: { readonly changes: string; readonly mutations: string },
  { collection, entityId, redactResult, quotedIn }: SyncEntityRedaction,
): void {
  tx.run(
    `UPDATE ${tables.changes} SET op = 'delete', payload = NULL
     WHERE collection = ? AND entity_id = ? AND op = 'upsert'`,
    collection,
    entityId,
  );
  // The id as it stands inside JSON finds what names the entity.
  const needle = JSON.stringify(entityId);
  if (quotedIn !== undefined) {
    tx.run(
      `UPDATE ${tables.changes} SET op = 'delete', payload = NULL
       WHERE collection = ? AND op = 'upsert' AND instr(payload, ?) > 0`,
      quotedIn,
      needle,
    );
  }
  const rows = tx.all(
    `SELECT rowid AS receipt_row, result_json, changes_json FROM ${tables.mutations}
     WHERE instr(result_json, ?) > 0 OR instr(changes_json, ?) > 0`,
    needle,
    needle,
  );
  for (const raw of rows) {
    const row = recordedTextRowSchema.parse(raw);
    const parsed = receiptChangesSchema.safeParse(JSON.parse(row.changes_json) as unknown);
    const kept = parsed.success ? parsed.data : [];
    // The log was redacted above, so only receipts with their own list still hold the entity.
    for (const change of "fromSeq" in kept ? [] : kept)
      if (
        (change.collection === collection && change.entityId === entityId) ||
        (change.collection === quotedIn && JSON.stringify(change.payload).includes(needle))
      )
        Object.assign(change, { op: "delete", payload: null });
    tx.run(
      `UPDATE ${tables.mutations} SET result_json = ?, changes_json = ? WHERE rowid = ?`,
      JSON.stringify(redactResult(JSON.parse(row.result_json) as unknown) ?? null),
      JSON.stringify(kept),
      row.receipt_row,
    );
  }
}
