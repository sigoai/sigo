import { existsSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { openSqliteReader, type SqliteStore } from "@sigo/sqlite-store";
import { z } from "zod";

import type { RuntimeQuotaWindow } from "./runtime-worker-contract.ts";

/** Authoritative Bot runtime store (Bots, Skills, Connectors, Model access, Routines) inside the Host daemon state directory. */
export function botsSqlitePath(stateDirectory: string): string {
  return join(stateDirectory, "bots.sqlite");
}

function hasTable(db: DatabaseSync, table: string): boolean {
  return (
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !==
    undefined
  );
}

const quotaWindowRowSchema = z.object({
  subscription_key: z.string(),
  exhausted_at: z.number().nullable(),
  resets_at: z.number().nullable(),
  probe_count: z.number(),
  affected_bot_ids_json: z.string().optional(),
});

const nextAtRowSchema = z.object({
  next_at: z.number().nullable(),
});

const botIdRowSchema = z.object({
  bot_id: z.string(),
});

const botIdListSchema = z.array(z.string());

export interface BotRuntimeDemand {
  /** True when persisted state requires Runtime to wake immediately. */
  readonly wakeNow: boolean;
  /** Earliest future timestamp (epoch ms) when Runtime must wake (schedule, condition, quota reset). */
  readonly nextWakeAt: number | null;
  /** True if any enabled webhook routine endpoint exists (so Relay readiness should drain/sync). */
  readonly hasWebhookEndpoints: boolean;
  /** True if any enabled webhook routine endpoint has not yet been registered on Relay. */
  readonly hasUnregisteredWebhookRoutes: boolean;
  /** Exhausted quota windows persisted in `bots.sqlite`. */
  readonly exhaustedQuotaWindows: readonly RuntimeQuotaWindow[];
  /** True if `bots.sqlite` could not be opened or queried cleanly. */
  readonly unreadable: boolean;
}

/** Return the earlier finite wake timestamp, ignoring null/undefined/non-finite candidates. */
export function minWake(
  current: number | null,
  candidate: number | null | undefined,
): number | null {
  if (candidate === null || candidate === undefined || !Number.isFinite(candidate)) return current;
  return current === null ? candidate : Math.min(current, candidate);
}

function queuedDeliveryBotIdsSql(hasBotsTable: boolean): string {
  return hasBotsTable
    ? `SELECT DISTINCT d.bot_id FROM routine_inbound_deliveries d
       JOIN routine_routines r ON r.id = d.routine_id
       LEFT JOIN bot_bots b ON b.id = d.bot_id
       WHERE d.status = 'queued'
         AND r.enabled = 1
         AND (b.id IS NULL OR b.status <> 'paused')`
    : `SELECT DISTINCT d.bot_id FROM routine_inbound_deliveries d
       JOIN routine_routines r ON r.id = d.routine_id
       WHERE d.status = 'queued' AND r.enabled = 1`;
}

function hasDeliverableQueuedDelivery(
  queuedRows: readonly unknown[],
  exhaustedBotIds: ReadonlySet<string>,
): boolean {
  for (const raw of queuedRows) {
    const parsed = botIdRowSchema.safeParse(raw);
    if (parsed.success && !exhaustedBotIds.has(parsed.data.bot_id)) {
      return true;
    }
  }
  return false;
}

function parseAffectedBotIds(raw: string | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = botIdListSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    // Malformed legacy JSON in affected_bot_ids_json should not abort demand inspection.
    return [];
  }
}

/**
 * Inspect persisted Bot and Routine durable state in `bots.sqlite` without starting Runtime.
 * Uses `openSqliteReader` (ADR-0068) so closed WAL databases remain readable under Bun.
 */
export function inspectBotRuntimeDemand(
  stateDirectory: string,
  options?: { readonly now?: number | undefined; readonly relayReady?: boolean | undefined },
): BotRuntimeDemand {
  const path = botsSqlitePath(stateDirectory);
  if (!existsSync(path)) {
    return {
      wakeNow: false,
      nextWakeAt: null,
      hasWebhookEndpoints: false,
      hasUnregisteredWebhookRoutes: false,
      exhaustedQuotaWindows: [],
      unreadable: false,
    };
  }
  let db: DatabaseSync;
  try {
    db = openSqliteReader(path);
  } catch {
    // Fail open by requesting a Runtime wake so unreadable/locked SQLite surfaces through normal startup.
    return {
      wakeNow: true,
      nextWakeAt: null,
      hasWebhookEndpoints: false,
      hasUnregisteredWebhookRoutes: false,
      exhaustedQuotaWindows: [],
      unreadable: true,
    };
  }
  const now = options?.now ?? Date.now();
  const relayReady = options?.relayReady === true;
  try {
    let wakeNow = false;
    let nextWakeAt: number | null = null;
    let hasWebhookEndpoints = false;
    let hasUnregisteredWebhookRoutes = false;
    const exhaustedQuotaWindows: RuntimeQuotaWindow[] = [];
    const quotaExhaustedBotIds = new Set<string>();

    if (hasTable(db, "bot_turns")) {
      if (db.prepare("SELECT 1 FROM bot_turns WHERE status = 'running' LIMIT 1").get()) {
        wakeNow = true;
      }
    }

    if (hasTable(db, "bot_runs")) {
      if (
        db.prepare("SELECT 1 FROM bot_runs WHERE status IN ('running', 'blocked') LIMIT 1").get()
      ) {
        wakeNow = true;
      }
    }

    if (hasTable(db, "bot_engine_outbox")) {
      if (db.prepare("SELECT 1 FROM bot_engine_outbox WHERE status = 'pending' LIMIT 1").get()) {
        wakeNow = true;
      }
    }

    if (hasTable(db, "model_quota_windows")) {
      const rows = db
        .prepare(
          "SELECT subscription_key, exhausted_at, resets_at, probe_count, affected_bot_ids_json FROM model_quota_windows WHERE status = 'exhausted'",
        )
        .all();
      for (const raw of rows) {
        const parsed = quotaWindowRowSchema.safeParse(raw);
        if (!parsed.success) continue;
        const row = parsed.data;
        exhaustedQuotaWindows.push({
          subscriptionKey: row.subscription_key,
          ...(row.exhausted_at !== null && { exhaustedAt: row.exhausted_at }),
          resetsAt: row.resets_at,
          probeCount: row.probe_count,
        });
        if (row.resets_at !== null) {
          if (row.resets_at <= now) {
            wakeNow = true;
          } else {
            nextWakeAt = minWake(nextWakeAt, row.resets_at);
            for (const botId of parseAffectedBotIds(row.affected_bot_ids_json)) {
              quotaExhaustedBotIds.add(botId);
            }
          }
        } else {
          for (const botId of parseAffectedBotIds(row.affected_bot_ids_json)) {
            quotaExhaustedBotIds.add(botId);
          }
        }
      }
    }

    const hasBotsTable = hasTable(db, "bot_bots");
    if (hasTable(db, "routine_routines")) {
      const dueSql = hasBotsTable
        ? `SELECT 1 FROM routine_routines r
           LEFT JOIN bot_bots b ON b.id = r.bot_id
           WHERE r.enabled = 1
             AND (b.id IS NULL OR b.status <> 'paused')
             AND r.trigger_kind IN ('schedule', 'condition')
             AND (r.next_run_at IS NULL OR r.next_run_at <= ?)
           LIMIT 1`
        : `SELECT 1 FROM routine_routines r
           WHERE r.enabled = 1
             AND r.trigger_kind IN ('schedule', 'condition')
             AND (r.next_run_at IS NULL OR r.next_run_at <= ?)
           LIMIT 1`;
      if (db.prepare(dueSql).get(now)) {
        wakeNow = true;
      }

      const futureSql = hasBotsTable
        ? `SELECT MIN(r.next_run_at) AS next_at FROM routine_routines r
           LEFT JOIN bot_bots b ON b.id = r.bot_id
           WHERE r.enabled = 1
             AND (b.id IS NULL OR b.status <> 'paused')
             AND r.trigger_kind IN ('schedule', 'condition')
             AND r.next_run_at IS NOT NULL
             AND r.next_run_at > ?`
        : `SELECT MIN(r.next_run_at) AS next_at FROM routine_routines r
           WHERE r.enabled = 1
             AND r.trigger_kind IN ('schedule', 'condition')
             AND r.next_run_at IS NOT NULL
             AND r.next_run_at > ?`;
      const futureRow = nextAtRowSchema.safeParse(db.prepare(futureSql).get(now));
      if (futureRow.success) {
        nextWakeAt = minWake(nextWakeAt, futureRow.data.next_at);
      }

      if (hasTable(db, "routine_webhook_endpoints")) {
        hasWebhookEndpoints =
          db
            .prepare(
              `SELECT 1 FROM routine_webhook_endpoints e
               JOIN routine_routines r ON r.id = e.routine_id
               WHERE r.enabled = 1
               LIMIT 1`,
            )
            .get() !== undefined;
        hasUnregisteredWebhookRoutes =
          db
            .prepare(
              `SELECT 1 FROM routine_webhook_endpoints e
               JOIN routine_routines r ON r.id = e.routine_id
               WHERE r.enabled = 1 AND e.relay_registered = 0
               LIMIT 1`,
            )
            .get() !== undefined;
        if (relayReady && hasUnregisteredWebhookRoutes) {
          wakeNow = true;
        }
      }

      if (hasTable(db, "routine_inbound_deliveries")) {
        const queuedRows = db.prepare(queuedDeliveryBotIdsSql(hasBotsTable)).all();
        if (hasDeliverableQueuedDelivery(queuedRows, quotaExhaustedBotIds)) {
          wakeNow = true;
        }
      }
    }

    return {
      wakeNow,
      nextWakeAt,
      hasWebhookEndpoints,
      hasUnregisteredWebhookRoutes,
      exhaustedQuotaWindows,
      unreadable: false,
    };
  } catch {
    // Fail open on query/schema errors so Runtime wakes and handles migrations or surfaces the corruption.
    return {
      wakeNow: true,
      nextWakeAt: null,
      hasWebhookEndpoints: false,
      hasUnregisteredWebhookRoutes: false,
      exhaustedQuotaWindows: [],
      unreadable: true,
    };
  } finally {
    db.close();
  }
}

/**
 * In-worker check for durable pending work in `bots.sqlite` that must finish before Runtime idles out.
 */
export function hasPendingDurableRuntimeWork(
  sqlite: SqliteStore,
  exhaustedBotIds: ReadonlySet<string> = new Set(),
): boolean {
  if (sqlite.get("SELECT 1 FROM bot_engine_outbox WHERE status = 'pending' LIMIT 1")) {
    return true;
  }
  const queuedRows = sqlite.all(queuedDeliveryBotIdsSql(true));
  return hasDeliverableQueuedDelivery(queuedRows, exhaustedBotIds);
}

/**
 * Whether persisted Bot state has work that must run without waiting for a request (ADR-0049 decision 8): a Bot that is
 * not paused (it may hold runs to supervise, brain wakes, or quota resumes) or an enabled Routine (scheduler, webhooks).
 * A cheap read-only query; it never runs migrations or brings up the Pi engine, Skills sync, or CLI agent detection.
 * An unreadable store answers `true` so the eager build surfaces the failure as before.
 */
export function botRuntimeNeededAtBoot(stateDirectory: string): boolean {
  const path = botsSqlitePath(stateDirectory);
  if (!existsSync(path)) return false;
  let db: DatabaseSync;
  try {
    db = openSqliteReader(path);
  } catch {
    // Unreadable database falls back to eager boot so startup reports the error.
    return true;
  }
  try {
    const activeBot =
      hasTable(db, "bot_bots") &&
      db.prepare("SELECT 1 FROM bot_bots WHERE status <> 'paused' LIMIT 1").get() !== undefined;
    if (activeBot) return true;
    return (
      hasTable(db, "routine_routines") &&
      db.prepare("SELECT 1 FROM routine_routines WHERE enabled = 1 LIMIT 1").get() !== undefined
    );
  } catch {
    // Query failure falls back to eager boot so startup runs migrations or reports the error.
    return true;
  } finally {
    db.close();
  }
}
