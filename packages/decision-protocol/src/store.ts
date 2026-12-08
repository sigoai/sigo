import { randomUUID } from "node:crypto";

import type { NamespaceMigrationSet, SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";
import { z } from "zod";

import type {
  DecisionCard,
  DecisionCardStatus,
  DecisionCreateResult,
  DecisionKindRegistry,
  DecisionRecoveryHooks,
  DecisionRecoverySummary,
  DecisionTransitionResult,
} from "./types.ts";

const TABLE_PREFIX_PATTERN = /^[a-z][a-z0-9_]*_$/;

const decisionRowSchema = z.object({
  id: z.string(),
  scope_id: z.string(),
  kind: z.string(),
  intent_hash: z.string(),
  status: z.enum(["pending", "answered", "expired", "superseded"]),
  version: z.number().int().positive(),
  payload_json: z.string(),
  answer_json: z.string().nullable(),
  answered_by: z.string().nullable(),
  superseded_by: z.string().nullable(),
  created_at: z.number().int(),
  updated_at: z.number().int(),
  expires_at: z.number().int().nullable(),
  settled_at: z.number().int().nullable(),
});

function assertPrefix(prefix: string): void {
  if (!TABLE_PREFIX_PATTERN.test(prefix) || prefix.startsWith("sqlite_")) {
    throw new Error(`Invalid decision card table prefix: "${prefix}"`);
  }
}

function tableName(prefix: string): string {
  assertPrefix(prefix);
  return `${prefix}decision_cards`;
}

function parseCardRow(raw: Record<string, unknown>): DecisionCard {
  const row = decisionRowSchema.parse(raw);
  const payload: unknown = JSON.parse(row.payload_json);
  const answer: unknown = row.answer_json !== null ? JSON.parse(row.answer_json) : undefined;
  return {
    id: row.id,
    scopeId: row.scope_id,
    kind: row.kind,
    intentHash: row.intent_hash,
    status: row.status,
    version: row.version,
    payload,
    ...(answer !== undefined && { answer }),
    ...(row.answered_by !== null && { answeredBy: row.answered_by }),
    ...(row.superseded_by !== null && { supersededBy: row.superseded_by }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.expires_at !== null && { expiresAt: row.expires_at }),
    ...(row.settled_at !== null && { settledAt: row.settled_at }),
  };
}

/** Options for generating the prefixed DecisionCard SQLite migration set. */
export interface DecisionCardMigrationOptions {
  readonly namespace: string;
  readonly prefix: string;
  /** Migration version number within the namespace (default 1). */
  readonly version?: number;
}

/** Create a namespaced SQLite migration set for the `decision_cards` table and indexes. */
export function createDecisionCardMigrationSet(
  options: DecisionCardMigrationOptions,
): NamespaceMigrationSet {
  const table = tableName(options.prefix);
  const version = options.version ?? 1;
  return {
    namespace: options.namespace,
    prefix: options.prefix,
    migrations: [
      {
        version,
        name: "create_decision_cards",
        sql: `
          CREATE TABLE ${table} (
            id TEXT PRIMARY KEY,
            scope_id TEXT NOT NULL,
            kind TEXT NOT NULL,
            intent_hash TEXT NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('pending', 'answered', 'expired', 'superseded')),
            version INTEGER NOT NULL DEFAULT 1,
            payload_json TEXT NOT NULL,
            answer_json TEXT,
            answered_by TEXT,
            superseded_by TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            expires_at INTEGER,
            settled_at INTEGER
          );
          CREATE UNIQUE INDEX ${table}_pending_intent_idx
            ON ${table} (scope_id, intent_hash)
            WHERE status = 'pending';
          CREATE INDEX ${table}_scope_status_idx
            ON ${table} (scope_id, status, created_at);
          CREATE INDEX ${table}_pending_expiry_idx
            ON ${table} (expires_at)
            WHERE status = 'pending' AND expires_at IS NOT NULL;
        `,
      },
    ],
  };
}

/** Input for creating (or deduplicating) a pending DecisionCard. */
export interface CreateDecisionCardInput {
  readonly id?: string;
  readonly scopeId: string;
  readonly kind: string;
  readonly intentHash: string;
  readonly payload: unknown;
  readonly expiresAt?: number;
  readonly now?: number;
}

/** Input for answering a pending DecisionCard via optimistic CAS. */
export interface AnswerDecisionCardInput {
  readonly id: string;
  readonly expectedVersion: number;
  readonly answer: unknown;
  readonly answeredBy: string;
  readonly now?: number;
}

/** Input for superseding a pending DecisionCard via optimistic CAS. */
export interface SupersedeDecisionCardInput {
  readonly id: string;
  readonly expectedVersion: number;
  readonly supersededBy?: string;
  readonly now?: number;
}

/** Query filter for listing DecisionCards. */
export interface ListDecisionCardsFilter {
  readonly scopeId?: string;
  readonly status?: DecisionCardStatus;
}

/** Repository managing DecisionCard persistence, CAS transitions, expiry, and crash recovery. */
export interface DecisionCardStore {
  create(input: CreateDecisionCardInput, tx?: SqliteExecutor): DecisionCreateResult;
  get(id: string, tx?: SqliteExecutor): DecisionCard | undefined;
  list(filter?: ListDecisionCardsFilter, tx?: SqliteExecutor): DecisionCard[];
  answer(input: AnswerDecisionCardInput, tx?: SqliteExecutor): DecisionTransitionResult;
  supersede(input: SupersedeDecisionCardInput, tx?: SqliteExecutor): DecisionTransitionResult;
  expireDue(now?: number, tx?: SqliteExecutor): DecisionCard[];
  recoverPending(now?: number, hooks?: DecisionRecoveryHooks): DecisionRecoverySummary;
}

/** Configuration for constructing a `DecisionCardStore`. */
export interface CreateDecisionCardStoreOptions {
  readonly store: SqliteStore;
  readonly tablePrefix: string;
  readonly registry: DecisionKindRegistry;
  readonly now?: () => number;
}

/** Construct a `DecisionCardStore` backed by `@sigo/sqlite-store` and an open `DecisionKindRegistry`. */
export function createDecisionCardStore(
  options: CreateDecisionCardStoreOptions,
): DecisionCardStore {
  const table = tableName(options.tablePrefix);
  const clock = options.now ?? (() => Date.now());

  function withTx<T>(tx: SqliteExecutor | undefined, fn: (exec: SqliteExecutor) => T): T {
    if (tx) return fn(tx);
    return options.store.transaction(fn);
  }

  function getIn(exec: SqliteExecutor, id: string): DecisionCard | undefined {
    const row = exec.get(`SELECT * FROM ${table} WHERE id = ?`, id);
    return row ? parseCardRow(row) : undefined;
  }

  function expireDueIn(exec: SqliteExecutor, now: number): DecisionCard[] {
    const overdue = exec
      .all(
        `SELECT * FROM ${table} WHERE status = 'pending' AND expires_at IS NOT NULL AND expires_at <= ? ORDER BY expires_at ASC, id ASC`,
        now,
      )
      .map(parseCardRow);

    if (overdue.length === 0) return [];

    const expiredCards: DecisionCard[] = [];
    for (const card of overdue) {
      const updated = exec.run(
        `UPDATE ${table} SET status = 'expired', version = version + 1, updated_at = ?, settled_at = ? WHERE id = ? AND status = 'pending' AND version = ?`,
        now,
        now,
        card.id,
        card.version,
      );
      if (updated.changes === 1) {
        const refreshed = getIn(exec, card.id);
        if (refreshed) expiredCards.push(refreshed);
      }
    }
    return expiredCards;
  }

  return {
    create(input: CreateDecisionCardInput, tx?: SqliteExecutor): DecisionCreateResult {
      const spec = options.registry.get(input.kind);
      if (!spec) {
        throw new Error(`Unknown DecisionCard kind: "${input.kind}"`);
      }
      const parsedPayload = spec.payloadSchema.safeParse(input.payload);
      if (!parsedPayload.success) {
        throw new Error(
          `Invalid payload for DecisionCard kind "${input.kind}": ${parsedPayload.error.message}`,
        );
      }
      const now = input.now ?? clock();
      const expiresAt =
        input.expiresAt ?? (spec.defaultTtlMs !== undefined ? now + spec.defaultTtlMs : undefined);

      return withTx(tx, (exec) => {
        const existingRow = exec.get(
          `SELECT * FROM ${table} WHERE scope_id = ? AND intent_hash = ? AND status = 'pending'`,
          input.scopeId,
          input.intentHash,
        );
        if (existingRow) {
          const existing = parseCardRow(existingRow);
          if (existing.expiresAt !== undefined && now >= existing.expiresAt) {
            exec.run(
              `UPDATE ${table} SET status = 'expired', version = version + 1, updated_at = ?, settled_at = ? WHERE id = ? AND status = 'pending' AND version = ?`,
              now,
              now,
              existing.id,
              existing.version,
            );
          } else {
            return { created: false, card: existing };
          }
        }

        const id = input.id ?? randomUUID();
        exec.run(
          `INSERT INTO ${table} (id, scope_id, kind, intent_hash, status, version, payload_json, created_at, updated_at, expires_at)
           VALUES (?, ?, ?, ?, 'pending', 1, ?, ?, ?, ?)`,
          id,
          input.scopeId,
          input.kind,
          input.intentHash,
          JSON.stringify(parsedPayload.data),
          now,
          now,
          expiresAt ?? null,
        );
        const created = getIn(exec, id);
        if (!created) {
          throw new Error(`Failed to reload newly created DecisionCard: ${id}`);
        }
        return { created: true, card: created };
      });
    },

    get(id: string, tx?: SqliteExecutor): DecisionCard | undefined {
      return getIn(tx ?? options.store, id);
    },

    list(filter: ListDecisionCardsFilter = {}, tx?: SqliteExecutor): DecisionCard[] {
      const exec = tx ?? options.store;
      if (filter.scopeId !== undefined && filter.status !== undefined) {
        return exec
          .all(
            `SELECT * FROM ${table} WHERE scope_id = ? AND status = ? ORDER BY created_at ASC, id ASC`,
            filter.scopeId,
            filter.status,
          )
          .map(parseCardRow);
      }
      if (filter.scopeId !== undefined) {
        return exec
          .all(
            `SELECT * FROM ${table} WHERE scope_id = ? ORDER BY created_at ASC, id ASC`,
            filter.scopeId,
          )
          .map(parseCardRow);
      }
      if (filter.status !== undefined) {
        return exec
          .all(
            `SELECT * FROM ${table} WHERE status = ? ORDER BY created_at ASC, id ASC`,
            filter.status,
          )
          .map(parseCardRow);
      }
      return exec.all(`SELECT * FROM ${table} ORDER BY created_at ASC, id ASC`).map(parseCardRow);
    },

    answer(input: AnswerDecisionCardInput, tx?: SqliteExecutor): DecisionTransitionResult {
      const now = input.now ?? clock();
      return withTx(tx, (exec) => {
        const current = getIn(exec, input.id);
        if (!current) {
          return { ok: false, reason: "not_found" };
        }
        if (current.status !== "pending") {
          return { ok: false, reason: "already_settled", current };
        }
        if (current.expiresAt !== undefined && now >= current.expiresAt) {
          exec.run(
            `UPDATE ${table} SET status = 'expired', version = version + 1, updated_at = ?, settled_at = ? WHERE id = ? AND status = 'pending' AND version = ?`,
            now,
            now,
            current.id,
            current.version,
          );
          const expired = getIn(exec, current.id);
          return { ok: false, reason: "expired", ...(expired && { current: expired }) };
        }
        if (current.version !== input.expectedVersion) {
          return { ok: false, reason: "conflict", current };
        }

        const spec = options.registry.get(current.kind);
        if (!spec) {
          return { ok: false, reason: "unknown_kind", current };
        }
        const parsedAnswer = spec.answerSchema.safeParse(input.answer);
        if (!parsedAnswer.success) {
          return {
            ok: false,
            reason: "invalid_answer",
            detail: parsedAnswer.error.message,
            current,
          };
        }
        if (spec.validateAnswer) {
          const check = spec.validateAnswer(current.payload, parsedAnswer.data);
          if (!check.ok) {
            return { ok: false, reason: "invalid_answer", detail: check.reason, current };
          }
        }

        const result = exec.run(
          `UPDATE ${table}
           SET status = 'answered', version = version + 1, answer_json = ?, answered_by = ?, updated_at = ?, settled_at = ?
           WHERE id = ? AND status = 'pending' AND version = ?`,
          JSON.stringify(parsedAnswer.data),
          input.answeredBy,
          now,
          now,
          current.id,
          input.expectedVersion,
        );
        if (result.changes !== 1) {
          const latest = getIn(exec, current.id);
          return {
            ok: false,
            reason: latest?.status === "pending" ? "conflict" : "already_settled",
            ...(latest && { current: latest }),
          };
        }
        const settled = getIn(exec, current.id);
        if (!settled) {
          return { ok: false, reason: "not_found" };
        }
        return { ok: true, card: settled };
      });
    },

    supersede(input: SupersedeDecisionCardInput, tx?: SqliteExecutor): DecisionTransitionResult {
      const now = input.now ?? clock();
      return withTx(tx, (exec) => {
        const current = getIn(exec, input.id);
        if (!current) {
          return { ok: false, reason: "not_found" };
        }
        if (current.status !== "pending") {
          return { ok: false, reason: "already_settled", current };
        }
        if (current.version !== input.expectedVersion) {
          return { ok: false, reason: "conflict", current };
        }

        const result = exec.run(
          `UPDATE ${table}
           SET status = 'superseded', version = version + 1, superseded_by = ?, updated_at = ?, settled_at = ?
           WHERE id = ? AND status = 'pending' AND version = ?`,
          input.supersededBy ?? null,
          now,
          now,
          current.id,
          input.expectedVersion,
        );
        if (result.changes !== 1) {
          const latest = getIn(exec, current.id);
          return {
            ok: false,
            reason: latest?.status === "pending" ? "conflict" : "already_settled",
            ...(latest && { current: latest }),
          };
        }
        const settled = getIn(exec, current.id);
        if (!settled) {
          return { ok: false, reason: "not_found" };
        }
        return { ok: true, card: settled };
      });
    },

    expireDue(now?: number, tx?: SqliteExecutor): DecisionCard[] {
      const ts = now ?? clock();
      return withTx(tx, (exec) => expireDueIn(exec, ts));
    },

    recoverPending(now?: number, hooks: DecisionRecoveryHooks = {}): DecisionRecoverySummary {
      const ts = now ?? clock();
      const summary = options.store.transaction((exec) => {
        const expired = expireDueIn(exec, ts);
        const pending = exec
          .all(`SELECT * FROM ${table} WHERE status = 'pending' ORDER BY created_at ASC, id ASC`)
          .map(parseCardRow);
        return { expired, pending };
      });

      if (hooks.onExpired) {
        for (const card of summary.expired) {
          hooks.onExpired(card);
        }
      }
      if (hooks.onPending) {
        for (const card of summary.pending) {
          hooks.onPending(card);
        }
      }
      return summary;
    },
  };
}
