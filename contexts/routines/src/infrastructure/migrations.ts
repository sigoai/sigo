import type { NamespaceMigrationSet } from "@sigo/sqlite-store";

import { ROUTINES_NAMESPACE, ROUTINES_TABLE_PREFIX } from "../contract.ts";

/**
 * Authoritative SQLite migrations for `@sigo/routines` inside `bots.sqlite` (ADR-0031).
 * Every table and index strictly uses the `routine_` prefix.
 * Zero raw webhook tokens or raw HMAC secrets are persisted in SQLite.
 */
export const ROUTINE_MIGRATIONS: NamespaceMigrationSet = {
  namespace: ROUTINES_NAMESPACE,
  prefix: ROUTINES_TABLE_PREFIX,
  migrations: [
    {
      version: 1,
      name: "create_routine_tables",
      sql: `
          CREATE TABLE routine_routines (
            id TEXT PRIMARY KEY,
            environment_id TEXT NOT NULL,
            bot_id TEXT NOT NULL,
            name TEXT NOT NULL,
            instructions TEXT NOT NULL,
            trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('schedule', 'condition', 'webhook')),
            trigger_json TEXT NOT NULL,
            model_slot TEXT NOT NULL CHECK (model_slot IN ('routineCheap', 'brain')),
            enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
            cooldown_ms INTEGER NOT NULL DEFAULT 300000,
            last_notified_at INTEGER,
            last_fired_at INTEGER,
            next_run_at INTEGER,
            version INTEGER NOT NULL DEFAULT 1,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );

          CREATE INDEX routine_routines_bot_idx
            ON routine_routines (bot_id, created_at ASC);

          CREATE INDEX routine_routines_next_run_idx
            ON routine_routines (enabled, next_run_at ASC);

          CREATE TABLE routine_condition_states (
            routine_id TEXT PRIMARY KEY REFERENCES routine_routines(id) ON DELETE CASCADE,
            state TEXT NOT NULL CHECK (state IN ('uninitialized', 'armed', 'triggered')),
            baseline_value REAL,
            last_value REAL,
            last_fingerprint TEXT,
            last_checked_at INTEGER,
            triggered_at INTEGER,
            rearmed_at INTEGER,
            consecutive_errors INTEGER NOT NULL DEFAULT 0,
            last_error TEXT,
            updated_at INTEGER NOT NULL
          );

          CREATE TABLE routine_webhook_endpoints (
            route_id TEXT PRIMARY KEY,
            routine_id TEXT NOT NULL UNIQUE REFERENCES routine_routines(id) ON DELETE CASCADE,
            bot_id TEXT NOT NULL,
            environment_id TEXT NOT NULL,
            token_hash TEXT NOT NULL UNIQUE,
            url_origin TEXT NOT NULL,
            ingress_public_key TEXT NOT NULL,
            ingress_private_key_enc TEXT NOT NULL,
            hmac_secret_enc TEXT,
            hmac_header TEXT,
            hmac_algorithm TEXT NOT NULL DEFAULT 'sha256',
            relay_registered INTEGER NOT NULL DEFAULT 0 CHECK (relay_registered IN (0, 1)),
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );

          CREATE INDEX routine_webhook_bot_idx
            ON routine_webhook_endpoints (bot_id);

          CREATE INDEX routine_webhook_token_hash_idx
            ON routine_webhook_endpoints (token_hash);

          CREATE TABLE routine_inbound_deliveries (
            delivery_id TEXT PRIMARY KEY,
            routine_id TEXT NOT NULL REFERENCES routine_routines(id) ON DELETE CASCADE,
            route_id TEXT NOT NULL,
            bot_id TEXT NOT NULL,
            dedup_key TEXT NOT NULL,
            status TEXT NOT NULL CHECK (
              status IN ('queued', 'coalesced', 'processed', 'expired', 'rejected_hmac', 'duplicate')
            ),
            received_at INTEGER NOT NULL,
            processed_at INTEGER,
            coalesced_count INTEGER NOT NULL DEFAULT 1,
            payload_summary TEXT,
            entity_key TEXT,
            created_at INTEGER NOT NULL
          );

          CREATE INDEX routine_deliveries_dedup_idx
            ON routine_inbound_deliveries (routine_id, dedup_key);

          CREATE INDEX routine_deliveries_status_idx
            ON routine_inbound_deliveries (routine_id, status, received_at ASC);

          CREATE TABLE routine_outputs (
            id TEXT PRIMARY KEY,
            routine_id TEXT NOT NULL REFERENCES routine_routines(id) ON DELETE CASCADE,
            bot_id TEXT NOT NULL,
            turn_id TEXT,
            trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('schedule', 'condition', 'webhook')),
            trigger_summary TEXT NOT NULL,
            output_text TEXT NOT NULL,
            model_slot TEXT NOT NULL CHECK (model_slot IN ('routineCheap', 'brain')),
            tainted INTEGER NOT NULL DEFAULT 0 CHECK (tainted IN (0, 1)),
            push_suppressed_reason TEXT CHECK (
              push_suppressed_reason IS NULL OR push_suppressed_reason IN ('cooldown', 'bot_muted', 'paused')
            ),
            created_at INTEGER NOT NULL
          );

          CREATE INDEX routine_outputs_routine_idx
            ON routine_outputs (routine_id, created_at DESC);

          CREATE TABLE routine_bot_preferences (
            bot_id TEXT PRIMARY KEY,
            notifications_muted INTEGER NOT NULL DEFAULT 0 CHECK (notifications_muted IN (0, 1)),
            updated_at INTEGER NOT NULL
          );

          CREATE TABLE routine_proposals (
            id TEXT PRIMARY KEY,
            bot_id TEXT NOT NULL,
            card_id TEXT,
            action TEXT NOT NULL CHECK (action IN ('create', 'update', 'toggle', 'delete')),
            target_routine_id TEXT,
            expected_version INTEGER,
            proposal_json TEXT NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('pending', 'applied', 'rejected', 'stale')),
            stale_reason TEXT,
            created_at INTEGER NOT NULL,
            settled_at INTEGER
          );

          CREATE INDEX routine_proposals_card_idx
            ON routine_proposals (card_id);
        `,
    },
  ],
};
