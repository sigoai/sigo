import type { SqliteExecutor } from "@sigo/sqlite-store";
import {
  LEGACY_TASK_MOVE_MESSAGE,
  workspaceMutateInputSchema,
  upgradeWorkspaceOutboxMutation,
} from "@sigo/workspaces/contract";
import { z } from "zod";

import { replicaMutationSchema, type ReplicaMutation } from "./workspace-replica-contract.ts";

export const outboxMigration = {
  version: 3,
  name: "queue_workspace_mutations",
  sql: `
    CREATE TABLE replica_outbox (
      position INTEGER PRIMARY KEY AUTOINCREMENT,
      scope_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      mutation_id TEXT NOT NULL,
      mutation TEXT NOT NULL,
      queued_at INTEGER NOT NULL,
      first_attempt_at INTEGER,
      ack_seq INTEGER,
      result TEXT,
      error_code TEXT,
      finished_at INTEGER,
      UNIQUE (scope_id, workspace_id, mutation_id),
      FOREIGN KEY (scope_id, workspace_id) REFERENCES replica_workspaces(scope_id, id)
        ON DELETE CASCADE
    );
    CREATE INDEX replica_outbox_pending ON replica_outbox(scope_id, position)
      WHERE finished_at IS NULL;
  `,
};

export function upgradeTaskOutbox(tx: SqliteExecutor): void {
  const pendingSchema = z.object({
    position: z.number(),
    mutation: z.string(),
  });
  const pending = tx.all(`
    SELECT position, mutation FROM replica_outbox
    WHERE finished_at IS NULL AND json_extract(mutation, '$.type') = 'tasks.update'
  `);
  for (const raw of pending) {
    const row = pendingSchema.parse(raw);
    const mutation = workspaceMutateInputSchema.parse(JSON.parse(row.mutation));
    const upgraded = upgradeWorkspaceOutboxMutation(mutation);
    if (upgraded === null) {
      tx.run(
        "UPDATE replica_outbox SET error_code = 'usage', result = ?, finished_at = ?, archived = 1 WHERE position = ?",
        JSON.stringify(LEGACY_TASK_MOVE_MESSAGE),
        Date.now(),
        row.position,
      );
    } else if (upgraded !== mutation) {
      tx.run(
        "UPDATE replica_outbox SET mutation = ? WHERE position = ?",
        JSON.stringify(upgraded),
        row.position,
      );
    }
  }
}

type MutationFailure = "usage" | "sign_in_required" | "failed" | "unconfirmed";
const errorCode = z.enum(["usage", "sign_in_required", "failed", "unconfirmed"]);
const json = z.string().transform((value): unknown => JSON.parse(value));
export interface OutboxEntry {
  readonly workspace_id: string;
  readonly mutation: ReplicaMutation;
  readonly queued_at: number;
  readonly first_attempt_at: number | null;
  readonly ack_seq: number | null;
  readonly result: unknown;
  readonly error_code: MutationFailure | null;
  readonly finished_at: number | null;
}
const entryRow = z.object({
  workspace_id: z.string(),
  mutation: json.pipe(replicaMutationSchema),
  queued_at: z.number().int(),
  first_attempt_at: z.number().int().nullable(),
  ack_seq: z.number().int().nullable(),
  result: json.nullable(),
  error_code: errorCode.nullable(),
  finished_at: z.number().int().nullable(),
});

export type MutationOutcome =
  | { status: "pending" }
  | { status: "confirmed"; seq: number; result: unknown }
  | { status: "rejected"; code: MutationFailure; message?: string };

export function enqueueMutation(
  tx: SqliteExecutor,
  scope: string,
  workspaceId: string,
  mutation: ReplicaMutation,
): void {
  const serialized = JSON.stringify(mutation);
  const existing = tx.get(
    "SELECT mutation FROM replica_outbox WHERE scope_id = ? AND workspace_id = ? AND mutation_id = ?",
    scope,
    workspaceId,
    mutation.mutationId,
  );
  if (existing) {
    if (z.object({ mutation: z.string() }).parse(existing).mutation !== serialized)
      throw new Error("Mutation ID is already queued for a different write.");
    return;
  }
  tx.run(
    `INSERT INTO replica_outbox (scope_id, workspace_id, mutation_id, mutation, queued_at)
     VALUES (?, ?, ?, ?, ?)`,
    scope,
    workspaceId,
    mutation.mutationId,
    serialized,
    Date.now(),
  );
}

export function nextMutation(db: SqliteExecutor, scope: string): OutboxEntry | undefined {
  const row = db.get(
    `SELECT * FROM replica_outbox WHERE scope_id = ? AND finished_at IS NULL
     ORDER BY position LIMIT 1`,
    scope,
  );
  return row && entryRow.parse(row);
}

export function beginMutationAttempt(
  db: SqliteExecutor,
  scope: string,
  entry: OutboxEntry,
): boolean {
  return (
    db.run(
      `UPDATE replica_outbox SET first_attempt_at = coalesce(first_attempt_at, ?)
     WHERE scope_id = ? AND workspace_id = ? AND mutation_id = ? AND finished_at IS NULL`,
      Date.now(),
      scope,
      entry.workspace_id,
      entry.mutation.mutationId,
    ).changes === 1
  );
}

export function finishMutation(
  db: SqliteExecutor,
  scope: string,
  entry: OutboxEntry,
  result: Exclude<MutationOutcome, { status: "pending" }>,
): void {
  db.run(
    `UPDATE replica_outbox SET finished_at = ?, ack_seq = ?, result = ?, error_code = ?
     WHERE scope_id = ? AND workspace_id = ? AND mutation_id = ? AND finished_at IS NULL`,
    Date.now(),
    result.status === "confirmed" ? result.seq : null,
    result.status === "confirmed"
      ? JSON.stringify(result.result ?? null)
      : result.message === undefined
        ? null
        : JSON.stringify(result.message),
    result.status === "rejected" ? result.code : null,
    scope,
    entry.workspace_id,
    entry.mutation.mutationId,
  );
}

export function mutationOutcome(
  db: SqliteExecutor,
  scope: string,
  workspaceId: string,
  mutationId: string,
): MutationOutcome | undefined {
  const raw = db.get(
    "SELECT * FROM replica_outbox WHERE scope_id = ? AND workspace_id = ? AND mutation_id = ?",
    scope,
    workspaceId,
    mutationId,
  );
  if (!raw) return;
  const row = entryRow.pick({ error_code: true, result: true, ack_seq: true }).parse(raw);
  if (row.error_code !== null) {
    return {
      status: "rejected",
      code: row.error_code,
      ...(typeof row.result === "string" && { message: row.result }),
    };
  }
  if (row.ack_seq !== null) return { status: "confirmed", seq: row.ack_seq, result: row.result };
  return { status: "pending" };
}

/** Keep an acknowledged overlay visible until the receive stream applies its authoritative sequence. */
export function mutationOverlay(
  db: SqliteExecutor,
  scope: string,
  workspaceId: string,
  seq: number,
): OutboxEntry[] {
  return db
    .all(
      `SELECT * FROM replica_outbox WHERE scope_id = ? AND workspace_id = ?
     AND (finished_at IS NULL OR ack_seq > ?) ORDER BY position`,
      scope,
      workspaceId,
      seq,
    )
    .flatMap((row) => {
      const parsed = entryRow.safeParse(row);
      return parsed.success ? [parsed.data] : [];
    });
}

export function pruneMutations(db: SqliteExecutor, scope: string): void {
  // Preserve recent outcomes long enough for all local IPC waiters, even after a fast receive delta.
  db.run(
    `DELETE FROM replica_outbox AS item WHERE scope_id = ? AND finished_at < ? AND archived = 0
     AND (error_code IS NOT NULL OR ack_seq <= (
       SELECT seq FROM replica_sync WHERE scope_id = item.scope_id AND workspace_id = item.workspace_id
     ))`,
    scope,
    Date.now() - 24 * 60 * 60 * 1000,
  );
}
