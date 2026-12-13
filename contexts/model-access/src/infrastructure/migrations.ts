import type { NamespaceMigrationSet } from "@sigo/sqlite-store";

import { MODEL_ACCESS_NAMESPACE, MODEL_ACCESS_TABLE_PREFIX } from "../contract.ts";

/**
 * Authoritative SQLite migrations for `@sigo/model-access` inside shared `bots.sqlite` (ADR-0031).
 * Every table and index uses the strict `model_` prefix enforced by `@sigo/sqlite-store`.
 */
export const MODEL_ACCESS_MIGRATIONS: NamespaceMigrationSet = {
  namespace: MODEL_ACCESS_NAMESPACE,
  prefix: MODEL_ACCESS_TABLE_PREFIX,
  migrations: [
    {
      version: 1,
      name: "create_model_access_tables",
      sql: `
        CREATE TABLE model_credentials (
          id TEXT PRIMARY KEY,
          environment_id TEXT NOT NULL,
          label TEXT NOT NULL,
          provider TEXT NOT NULL,
          mode TEXT NOT NULL,
          base_url TEXT,
          model_id TEXT NOT NULL,
          key_hint TEXT NOT NULL,
          encrypted_key_json TEXT NOT NULL,
          verified_at INTEGER,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE INDEX model_credentials_env_idx ON model_credentials(environment_id, updated_at DESC);

        CREATE TABLE model_slots (
          scope_id TEXT PRIMARY KEY,
          brain_json TEXT NOT NULL,
          routine_cheap_json TEXT NOT NULL,
          default_coding_cli TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE model_quota_windows (
          subscription_key TEXT PRIMARY KEY,
          environment_id TEXT NOT NULL,
          status TEXT NOT NULL,
          exhausted_at INTEGER,
          resets_at INTEGER,
          probe_count INTEGER NOT NULL DEFAULT 0,
          reason TEXT,
          affected_bot_ids_json TEXT NOT NULL DEFAULT '[]',
          updated_at INTEGER NOT NULL
        );

        CREATE INDEX model_quota_windows_status_idx ON model_quota_windows(status, resets_at ASC);

        CREATE TABLE model_quota_queue (
          id TEXT PRIMARY KEY,
          subscription_key TEXT NOT NULL,
          target_key TEXT NOT NULL,
          bot_id TEXT NOT NULL,
          task_id TEXT,
          routine_id TEXT,
          source TEXT NOT NULL,
          entity_key TEXT NOT NULL,
          latest_payload_json TEXT NOT NULL,
          event_count INTEGER NOT NULL DEFAULT 1,
          first_seen_at INTEGER NOT NULL,
          last_seen_at INTEGER NOT NULL,
          UNIQUE(subscription_key, target_key, source, entity_key)
        );

        CREATE INDEX model_quota_queue_sub_idx ON model_quota_queue(subscription_key, target_key);

        CREATE TABLE model_cli_detections (
          id TEXT PRIMARY KEY,
          binary TEXT NOT NULL,
          display_name TEXT NOT NULL,
          detected INTEGER NOT NULL DEFAULT 0,
          executable_path TEXT,
          version TEXT,
          updated_at INTEGER NOT NULL
        );
      `,
    },
    {
      version: 2,
      name: "replace_cli_detections_with_host_runtimes",
      // Host runtime discovery (ADR-0057) replaces PATH-walk detection; its rows are rediscovered at startup.
      sql: `
        DROP TABLE model_cli_detections;

        CREATE TABLE model_host_runtimes (
          agent_id TEXT PRIMARY KEY,
          binary TEXT NOT NULL,
          display_name TEXT NOT NULL,
          status TEXT NOT NULL,
          executable_path TEXT,
          version TEXT,
          updated_at INTEGER NOT NULL
        );
      `,
    },
    {
      version: 3,
      name: "store_bot_models_per_bot",
      // ADR-0057: the Bot model is stored per Bot only. The environment default moves into every
      // Bot that had none (read from the bots namespace's `bot_bots`, which Host daemon migrates
      // first), then the environment scope is gone. No compatibility layer is kept.
      sql: `
        CREATE TABLE model_bot_models (
          bot_id TEXT PRIMARY KEY,
          brain_json TEXT NOT NULL,
          routine_cheap_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );

        INSERT INTO model_bot_models (bot_id, brain_json, routine_cheap_json, updated_at)
          SELECT scope_id, brain_json, routine_cheap_json, updated_at
          FROM model_slots WHERE scope_id <> 'environment';

        INSERT INTO model_bot_models (bot_id, brain_json, routine_cheap_json, updated_at)
          SELECT bot.id, env.brain_json, env.routine_cheap_json, env.updated_at
          FROM bot_bots AS bot
          JOIN model_slots AS env ON env.scope_id = 'environment'
          WHERE bot.id NOT IN (SELECT bot_id FROM model_bot_models);

        DROP TABLE model_slots;
      `,
    },
    {
      version: 4,
      name: "routine_model_follows_bot_model",
      // ADR-0057: a Routine runs on the Bot model unless the owner set a Routine model on its own.
      // NULL means "follows the Bot model"; a stored copy equal to the Bot model becomes NULL.
      sql: `
        CREATE TABLE model_bot_models_v4 (
          bot_id TEXT PRIMARY KEY,
          brain_json TEXT NOT NULL,
          routine_cheap_json TEXT,
          updated_at INTEGER NOT NULL
        );

        INSERT INTO model_bot_models_v4 (bot_id, brain_json, routine_cheap_json, updated_at)
          SELECT bot_id, brain_json,
            CASE WHEN routine_cheap_json = brain_json THEN NULL ELSE routine_cheap_json END,
            updated_at
          FROM model_bot_models;

        DROP TABLE model_bot_models;
        ALTER TABLE model_bot_models_v4 RENAME TO model_bot_models;
      `,
    },
    {
      version: 5,
      name: "drop_hosted_bot_models",
      // ADR-0057: Hosted is no longer a Bot model mode until the Free model ships. A Bot on Hosted
      // has No model; a Hosted Routine model follows the Bot model again.
      sql: `
        DELETE FROM model_bot_models WHERE json_extract(brain_json, '$.mode') = 'hosted';
        UPDATE model_bot_models SET routine_cheap_json = NULL
          WHERE json_extract(routine_cheap_json, '$.mode') = 'hosted';
      `,
    },
    {
      version: 6,
      name: "routines_follow_bot_model",
      // ADR-0057: there was never a Routine model UI, so every Routine model stored so far is the
      // silent default (often Claude Code), never the owner's choice. Clear them all so every
      // Routine follows its Bot model; only a Routine model set after this runs is the owner's.
      sql: `
        UPDATE model_bot_models SET routine_cheap_json = NULL;
      `,
    },
  ],
};
