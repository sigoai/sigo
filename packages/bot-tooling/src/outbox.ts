import { randomUUID } from "node:crypto";

import type { NamespaceMigrationSet, SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";
import { z } from "zod";

import type { BrainEnginePort, BrainSignalResult } from "./brain-engine-port.ts";

const TABLE_PREFIX_PATTERN = /^[a-z][a-z0-9_]*_$/;

/** Outbox operation kind submitted from `bots.sqlite` to `BrainEnginePort`. */
export type EngineOutboxKind = "submit_event" | "deliver_signal";

/** Delivery lifecycle state of an outbox row. */
export type EngineOutboxStatus = "pending" | "dispatched" | "failed";

/** Persisted outbox row bridging authoritative `bots.sqlite` writes and `pi-engine.sqlite`. */
export interface EngineOutboxEntry {
  readonly id: string;
  readonly botId: string;
  readonly operationId: string;
  readonly kind: EngineOutboxKind;
  readonly payload: Record<string, unknown>;
  readonly status: EngineOutboxStatus;
  readonly attempts: number;
  readonly submissionId?: string;
  readonly lastError?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly dispatchedAt?: number;
}

const outboxRowSchema = z.object({
  id: z.string(),
  bot_id: z.string(),
  operation_id: z.string(),
  kind: z.enum(["submit_event", "deliver_signal"]),
  payload_json: z.string(),
  status: z.enum(["pending", "dispatched", "failed"]),
  attempts: z.number().int().nonnegative(),
  submission_id: z.string().nullable(),
  last_error: z.string().nullable(),
  created_at: z.number().int(),
  updated_at: z.number().int(),
  dispatched_at: z.number().int().nullable(),
});

const submitEventPayloadSchema = z.object({
  content: z.string(),
  whenBusy: z.enum(["steer", "followUp", "reject"]).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const deliverSignalPayloadSchema = z.object({
  taskId: z.string().min(1),
  signalKey: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
});

function tableName(prefix: string): string {
  if (!TABLE_PREFIX_PATTERN.test(prefix) || prefix.startsWith("sqlite_")) {
    throw new Error(`Invalid outbox table prefix: "${prefix}"`);
  }
  return `${prefix}engine_outbox`;
}

function parseOutboxRow(raw: Record<string, unknown>): EngineOutboxEntry {
  const row = outboxRowSchema.parse(raw);
  const parsedPayload = z.record(z.string(), z.unknown()).parse(JSON.parse(row.payload_json));
  return {
    id: row.id,
    botId: row.bot_id,
    operationId: row.operation_id,
    kind: row.kind,
    payload: parsedPayload,
    status: row.status,
    attempts: row.attempts,
    ...(row.submission_id !== null && { submissionId: row.submission_id }),
    ...(row.last_error !== null && { lastError: row.last_error }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.dispatched_at !== null && { dispatchedAt: row.dispatched_at }),
  };
}

/** Options for creating the namespaced engine outbox migration set. */
export interface EngineOutboxMigrationOptions {
  readonly namespace: string;
  readonly prefix: string;
  readonly version?: number;
}

/** Create a namespaced SQLite migration set for `<prefix>engine_outbox`. */
export function createEngineOutboxMigrationSet(
  options: EngineOutboxMigrationOptions,
): NamespaceMigrationSet {
  const table = tableName(options.prefix);
  const version = options.version ?? 1;
  return {
    namespace: options.namespace,
    prefix: options.prefix,
    migrations: [
      {
        version,
        name: "create_engine_outbox",
        sql: `
          CREATE TABLE ${table} (
            id TEXT PRIMARY KEY,
            bot_id TEXT NOT NULL,
            operation_id TEXT NOT NULL UNIQUE,
            kind TEXT NOT NULL CHECK (kind IN ('submit_event', 'deliver_signal')),
            payload_json TEXT NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('pending', 'dispatched', 'failed')),
            attempts INTEGER NOT NULL DEFAULT 0,
            submission_id TEXT,
            last_error TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            dispatched_at INTEGER
          );
          CREATE INDEX ${table}_status_created_idx
            ON ${table} (status, created_at);
        `,
      },
    ],
  };
}

/** Input for enqueueing a durable outbox operation inside a `bots.sqlite` transaction. */
export interface EnqueueOutboxInput {
  readonly botId: string;
  readonly operationId: string;
  readonly kind: EngineOutboxKind;
  readonly payload: Record<string, unknown>;
  readonly now?: number;
}

/** Repository managing durable outbox entries in `bots.sqlite`. */
export interface EngineOutboxStore {
  enqueue(
    input: EnqueueOutboxInput,
    tx?: SqliteExecutor,
  ): { readonly enqueued: boolean; readonly entry: EngineOutboxEntry };
  listPending(limit?: number, tx?: SqliteExecutor): EngineOutboxEntry[];
  getByOperationId(operationId: string, tx?: SqliteExecutor): EngineOutboxEntry | undefined;
  markDispatched(
    operationId: string,
    submissionId?: string,
    now?: number,
    tx?: SqliteExecutor,
  ): void;
  recordFailure(operationId: string, errorMessage: string, now?: number, tx?: SqliteExecutor): void;
}

/** Options for constructing an `EngineOutboxStore`. */
export interface CreateEngineOutboxStoreOptions {
  readonly store: SqliteStore;
  readonly tablePrefix: string;
  readonly now?: () => number;
}

/** Construct an `EngineOutboxStore` backed by `@sigo/sqlite-store`. */
export function createEngineOutboxStore(
  options: CreateEngineOutboxStoreOptions,
): EngineOutboxStore {
  const table = tableName(options.tablePrefix);
  const clock = options.now ?? (() => Date.now());

  function withTx<T>(tx: SqliteExecutor | undefined, fn: (exec: SqliteExecutor) => T): T {
    if (tx) return fn(tx);
    return options.store.transaction(fn);
  }

  return {
    enqueue(input: EnqueueOutboxInput, tx?: SqliteExecutor) {
      const now = input.now ?? clock();
      return withTx(tx, (exec) => {
        const existing = exec.get(
          `SELECT * FROM ${table} WHERE operation_id = ?`,
          input.operationId,
        );
        if (existing) {
          return { enqueued: false, entry: parseOutboxRow(existing) };
        }
        const id = randomUUID();
        exec.run(
          `INSERT INTO ${table} (id, bot_id, operation_id, kind, payload_json, status, attempts, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?)`,
          id,
          input.botId,
          input.operationId,
          input.kind,
          JSON.stringify(input.payload),
          now,
          now,
        );
        const created = exec.get(`SELECT * FROM ${table} WHERE id = ?`, id);
        if (!created) {
          throw new Error(`Failed to reload outbox row ${id}`);
        }
        return { enqueued: true, entry: parseOutboxRow(created) };
      });
    },

    listPending(limit = 50, tx?: SqliteExecutor): EngineOutboxEntry[] {
      const exec = tx ?? options.store;
      return exec
        .all(
          `SELECT * FROM ${table} WHERE status = 'pending' ORDER BY created_at ASC, id ASC LIMIT ?`,
          Math.max(1, Math.trunc(limit)),
        )
        .map(parseOutboxRow);
    },

    getByOperationId(operationId: string, tx?: SqliteExecutor): EngineOutboxEntry | undefined {
      const exec = tx ?? options.store;
      const row = exec.get(`SELECT * FROM ${table} WHERE operation_id = ?`, operationId);
      return row ? parseOutboxRow(row) : undefined;
    },

    markDispatched(
      operationId: string,
      submissionId?: string,
      now?: number,
      tx?: SqliteExecutor,
    ): void {
      const ts = now ?? clock();
      withTx(tx, (exec) => {
        exec.run(
          `UPDATE ${table}
           SET status = 'dispatched', attempts = attempts + 1, submission_id = COALESCE(?, submission_id), updated_at = ?, dispatched_at = ?
           WHERE operation_id = ?`,
          submissionId ?? null,
          ts,
          ts,
          operationId,
        );
      });
    },

    recordFailure(
      operationId: string,
      errorMessage: string,
      now?: number,
      tx?: SqliteExecutor,
    ): void {
      const ts = now ?? clock();
      withTx(tx, (exec) => {
        exec.run(
          `UPDATE ${table}
           SET attempts = attempts + 1, last_error = ?, updated_at = ?
           WHERE operation_id = ? AND status = 'pending'`,
          errorMessage,
          ts,
          operationId,
        );
      });
    },
  };
}

/** Result of one dispatched outbox row. */
export interface DispatchedOutboxOutcome {
  readonly operationId: string;
  readonly kind: EngineOutboxKind;
  readonly submissionId?: string;
  readonly signalResult?: BrainSignalResult;
}

/** Dispatcher draining pending `bots.sqlite` outbox entries idempotently into `BrainEnginePort`. */
export interface EngineOutboxDispatcher {
  drainOnce(limit?: number): Promise<DispatchedOutboxOutcome[]>;
}

/** Construct an idempotent outbox dispatcher bridging `EngineOutboxStore` and `BrainEnginePort`. */
export function createEngineOutboxDispatcher(options: {
  readonly outbox: EngineOutboxStore;
  readonly engine: BrainEnginePort;
  readonly now?: () => number;
}): EngineOutboxDispatcher {
  const clock = options.now ?? (() => Date.now());
  return {
    async drainOnce(limit = 50): Promise<DispatchedOutboxOutcome[]> {
      const pending = options.outbox.listPending(limit);
      const outcomes: DispatchedOutboxOutcome[] = [];
      for (const entry of pending) {
        try {
          if (entry.kind === "submit_event") {
            const payload = submitEventPayloadSchema.parse(entry.payload);
            const handle = await options.engine.submitEvent({
              botId: entry.botId,
              operationId: entry.operationId,
              content: payload.content,
              ...(payload.whenBusy !== undefined && { whenBusy: payload.whenBusy }),
              ...(payload.metadata !== undefined && { metadata: payload.metadata }),
            });
            options.outbox.markDispatched(entry.operationId, handle.submissionId, clock());
            outcomes.push({
              operationId: entry.operationId,
              kind: entry.kind,
              submissionId: handle.submissionId,
            });
          } else {
            const payload = deliverSignalPayloadSchema.parse(entry.payload);
            const signalResult = await options.engine.deliverSignal({
              taskId: payload.taskId,
              signalKey: payload.signalKey,
              payload: payload.payload,
            });
            if (
              signalResult === "delivered" ||
              signalResult === "duplicate" ||
              signalResult === "closed"
            ) {
              options.outbox.markDispatched(entry.operationId, undefined, clock());
            } else {
              options.outbox.recordFailure(
                entry.operationId,
                `Signal returned ${signalResult}`,
                clock(),
              );
            }
            outcomes.push({
              operationId: entry.operationId,
              kind: entry.kind,
              signalResult,
            });
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          options.outbox.recordFailure(entry.operationId, message, clock());
          throw error;
        }
      }
      return outcomes;
    },
  };
}
