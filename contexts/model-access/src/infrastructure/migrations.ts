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
    {
      version: 7,
      name: "separate_credential_from_bot_model",
      // ADR-0070 expand migration:
      // 1. Add credential health/region/protocol/last4 columns while keeping legacy columns during expand.
      // 2. Copy each credential's model_id onto referencing Bot slots BEFORE collapsing duplicates,
      //    so Bots keep the exact model their credential ran previously.
      // 3. Collapse duplicate listed-provider credentials (provider <> 'custom') per (environment_id, provider)
      //    keeping the most recently verified row (tie-break: updated_at DESC, id ASC) and rewiring slots.
      // 4. Mark migrated credentials pending verification (`unverified`, or `invalid_key` if previously rejected).
      // 5. Enforce at most one credential per listed provider per environment via a partial unique index.
      sql: (tx) => {
        const columns = new Set(
          tx.all("PRAGMA table_info(model_credentials)").map(({ name }) => name),
        );
        const isInitialUpgrade = !columns.has("status");
        const alterStatements = [
          !columns.has("status") &&
            "ALTER TABLE model_credentials ADD COLUMN status TEXT NOT NULL DEFAULT 'unverified';",
          !columns.has("checked_at") &&
            "ALTER TABLE model_credentials ADD COLUMN checked_at INTEGER;",
          !columns.has("region") && "ALTER TABLE model_credentials ADD COLUMN region TEXT;",
          !columns.has("key_last4") &&
            "ALTER TABLE model_credentials ADD COLUMN key_last4 TEXT NOT NULL DEFAULT '';",
          !columns.has("protocol") && "ALTER TABLE model_credentials ADD COLUMN protocol TEXT;",
        ]
          .filter((stmt): stmt is string => typeof stmt === "string")
          .join("\n");

        const slotModelGuard = isInitialUpgrade
          ? ""
          : "AND COALESCE(json_extract(brain_json, '$.modelId'), '') = ''";
        const routineModelGuard = isInitialUpgrade
          ? ""
          : "AND COALESCE(json_extract(routine_cheap_json, '$.modelId'), '') = ''";

        const backfillStatusSql = isInitialUpgrade
          ? `
            UPDATE model_credentials
            SET
              status = CASE WHEN verified_at IS NULL THEN 'invalid_key' ELSE 'unverified' END,
              checked_at = verified_at,
              key_last4 = CASE
                WHEN instr(key_hint, '...') > 0 THEN substr(key_hint, instr(key_hint, '...') + 3)
                WHEN length(key_hint) >= 4 THEN substr(key_hint, -4)
                ELSE key_hint
              END,
              protocol = CASE
                WHEN provider = 'custom' AND protocol IS NULL THEN 'openai-completions'
                ELSE protocol
              END;
          `
          : "";

        return `
          ${alterStatements}

          UPDATE model_bot_models
          SET brain_json = json_set(
            brain_json,
            '$.modelId',
            (
              SELECT c.model_id
              FROM model_credentials AS c
              WHERE c.id = json_extract(model_bot_models.brain_json, '$.credentialId')
            )
          )
          WHERE json_extract(brain_json, '$.mode') IN ('byok_api', 'custom_https')
            AND json_extract(brain_json, '$.credentialId') IS NOT NULL
            ${slotModelGuard}
            AND EXISTS (
              SELECT 1
              FROM model_credentials AS c
              WHERE c.id = json_extract(model_bot_models.brain_json, '$.credentialId')
                AND c.model_id <> ''
            );

          UPDATE model_bot_models
          SET routine_cheap_json = json_set(
            routine_cheap_json,
            '$.modelId',
            (
              SELECT c.model_id
              FROM model_credentials AS c
              WHERE c.id = json_extract(model_bot_models.routine_cheap_json, '$.credentialId')
            )
          )
          WHERE routine_cheap_json IS NOT NULL
            AND json_extract(routine_cheap_json, '$.mode') IN ('byok_api', 'custom_https')
            AND json_extract(routine_cheap_json, '$.credentialId') IS NOT NULL
            ${routineModelGuard}
            AND EXISTS (
              SELECT 1
              FROM model_credentials AS c
              WHERE c.id = json_extract(model_bot_models.routine_cheap_json, '$.credentialId')
                AND c.model_id <> ''
            );

          UPDATE model_bot_models
          SET brain_json = json_set(
            brain_json,
            '$.credentialId',
            (
              SELECT winner.id
              FROM model_credentials AS dup
              JOIN model_credentials AS winner
                ON winner.environment_id = dup.environment_id
               AND winner.provider = dup.provider
              WHERE dup.id = json_extract(model_bot_models.brain_json, '$.credentialId')
                AND dup.provider <> 'custom'
              ORDER BY
                CASE WHEN winner.verified_at IS NOT NULL THEN 1 ELSE 0 END DESC,
                winner.verified_at DESC,
                winner.updated_at DESC,
                winner.id ASC
              LIMIT 1
            )
          )
          WHERE json_extract(brain_json, '$.mode') IN ('byok_api', 'custom_https')
            AND json_extract(brain_json, '$.credentialId') IS NOT NULL
            AND EXISTS (
              SELECT 1
              FROM model_credentials AS dup
              WHERE dup.id = json_extract(model_bot_models.brain_json, '$.credentialId')
                AND dup.provider <> 'custom'
            );

          UPDATE model_bot_models
          SET routine_cheap_json = json_set(
            routine_cheap_json,
            '$.credentialId',
            (
              SELECT winner.id
              FROM model_credentials AS dup
              JOIN model_credentials AS winner
                ON winner.environment_id = dup.environment_id
               AND winner.provider = dup.provider
              WHERE dup.id = json_extract(model_bot_models.routine_cheap_json, '$.credentialId')
                AND dup.provider <> 'custom'
              ORDER BY
                CASE WHEN winner.verified_at IS NOT NULL THEN 1 ELSE 0 END DESC,
                winner.verified_at DESC,
                winner.updated_at DESC,
                winner.id ASC
              LIMIT 1
            )
          )
          WHERE routine_cheap_json IS NOT NULL
            AND json_extract(routine_cheap_json, '$.mode') IN ('byok_api', 'custom_https')
            AND json_extract(routine_cheap_json, '$.credentialId') IS NOT NULL
            AND EXISTS (
              SELECT 1
              FROM model_credentials AS dup
              WHERE dup.id = json_extract(model_bot_models.routine_cheap_json, '$.credentialId')
                AND dup.provider <> 'custom'
            );

          DELETE FROM model_credentials
          WHERE provider <> 'custom'
            AND id NOT IN (
              SELECT id FROM (
                SELECT
                  id,
                  ROW_NUMBER() OVER (
                    PARTITION BY environment_id, provider
                    ORDER BY
                      CASE WHEN verified_at IS NOT NULL THEN 1 ELSE 0 END DESC,
                      verified_at DESC,
                      updated_at DESC,
                      id ASC
                  ) AS rn
                FROM model_credentials
                WHERE provider <> 'custom'
              )
              WHERE rn = 1
            );

          ${backfillStatusSql}

          CREATE UNIQUE INDEX IF NOT EXISTS model_credentials_env_provider_uniq
            ON model_credentials(environment_id, provider)
            WHERE provider <> 'custom';
        `;
      },
    },
    {
      version: 8,
      name: "drop_legacy_credential_columns",
      // ADR-0070 contract migration (SIGO-810):
      // Rebuild `model_credentials` to drop legacy `label`, `model_id`, `key_hint`, and `verified_at`
      // columns while preserving all credential rows, status/check timestamps, region, protocol,
      // key_last4, and the partial unique index `model_credentials_env_provider_uniq`.
      sql: (tx) => {
        const columns = new Set(
          tx.all("PRAGMA table_info(model_credentials)").map(({ name }) => name),
        );
        const hasLegacyColumns =
          columns.has("label") ||
          columns.has("model_id") ||
          columns.has("key_hint") ||
          columns.has("verified_at");
        if (!hasLegacyColumns) {
          return `
            CREATE INDEX IF NOT EXISTS model_credentials_env_idx
              ON model_credentials(environment_id, updated_at DESC);
            CREATE UNIQUE INDEX IF NOT EXISTS model_credentials_env_provider_uniq
              ON model_credentials(environment_id, provider)
              WHERE provider <> 'custom';
          `;
        }
        return `
          CREATE TABLE model_credentials_v8 (
            id TEXT PRIMARY KEY,
            environment_id TEXT NOT NULL,
            provider TEXT NOT NULL,
            mode TEXT NOT NULL,
            base_url TEXT,
            key_last4 TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'unverified',
            checked_at INTEGER,
            region TEXT,
            protocol TEXT,
            encrypted_key_json TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          );

          INSERT INTO model_credentials_v8 (
            id, environment_id, provider, mode, base_url,
            key_last4, status, checked_at, region, protocol,
            encrypted_key_json, created_at, updated_at
          )
          SELECT
            id, environment_id, provider, mode, base_url,
            key_last4, status, checked_at, region, protocol,
            encrypted_key_json, created_at, updated_at
          FROM model_credentials;

          DROP TABLE model_credentials;
          ALTER TABLE model_credentials_v8 RENAME TO model_credentials;

          CREATE INDEX IF NOT EXISTS model_credentials_env_idx
            ON model_credentials(environment_id, updated_at DESC);
          CREATE UNIQUE INDEX IF NOT EXISTS model_credentials_env_provider_uniq
            ON model_credentials(environment_id, provider)
            WHERE provider <> 'custom';
        `;
      },
    },
  ],
};
