import { createEngineOutboxMigrationSet } from "@sigo/bot-tooling";
import { createDecisionCardMigrationSet } from "@sigo/decision-protocol";
import type { NamespaceMigrationSet } from "@sigo/sqlite-store";

import { BOTS_NAMESPACE, BOTS_TABLE_PREFIX } from "../contract.ts";

function initialStaticMigrationSql(set: NamespaceMigrationSet): string {
  const sql = set.migrations[0]?.sql;
  if (typeof sql !== "string" || sql.trim().length === 0) {
    throw new Error(`Expected an initial static migration for the ${set.namespace} namespace.`);
  }
  return sql;
}

const decisionMigrationSql = initialStaticMigrationSql(
  createDecisionCardMigrationSet({
    namespace: BOTS_NAMESPACE,
    prefix: BOTS_TABLE_PREFIX,
    version: 1,
  }),
);

const outboxMigrationSql = initialStaticMigrationSql(
  createEngineOutboxMigrationSet({
    namespace: BOTS_NAMESPACE,
    prefix: BOTS_TABLE_PREFIX,
    version: 1,
  }),
);

/**
 * Forward-only SQLite migrations for the `@sigo/bots` bounded context inside `bots.sqlite` (ADR-0031).
 * Every table and index uses the required `bot_` prefix enforced by `@sigo/sqlite-store`.
 */
export const BOT_MIGRATIONS: NamespaceMigrationSet = {
  namespace: BOTS_NAMESPACE,
  prefix: BOTS_TABLE_PREFIX,
  migrations: [
    {
      version: 1,
      name: "create_bot_core_tables",
      sql: `
        CREATE TABLE bot_bots (
          id TEXT PRIMARY KEY,
          environment_id TEXT NOT NULL,
          name TEXT NOT NULL,
          preset TEXT NOT NULL,
          avatar_seed INTEGER NOT NULL,
          avatar_tone INTEGER NOT NULL,
          responsibility TEXT NOT NULL,
          runtime TEXT NOT NULL,
          agent_driver TEXT NOT NULL,
          status TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          last_activity_at INTEGER NOT NULL,
          last_message_preview TEXT NOT NULL,
          last_message_seq INTEGER NOT NULL DEFAULT 0,
          read_seq INTEGER NOT NULL DEFAULT 0,
          needs_you_count INTEGER NOT NULL DEFAULT 0,
          in_progress_count INTEGER NOT NULL DEFAULT 0,
          paused_at INTEGER,
          soul_updated_at INTEGER NOT NULL,
          soul_updated_by TEXT NOT NULL,
          memory_updated_at INTEGER NOT NULL,
          memory_updated_by TEXT NOT NULL,
          memory_note_count INTEGER NOT NULL DEFAULT 0
        );

        CREATE INDEX bot_bots_activity_idx
          ON bot_bots (last_activity_at DESC, created_at DESC);

        CREATE TABLE bot_conversation_items (
          bot_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          id TEXT NOT NULL,
          kind TEXT NOT NULL,
          turn_id TEXT,
          payload_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (bot_id, seq),
          FOREIGN KEY (bot_id) REFERENCES bot_bots(id) ON DELETE CASCADE
        );

        CREATE INDEX bot_conversation_items_turn_idx
          ON bot_conversation_items (bot_id, turn_id);

        CREATE TABLE bot_turns (
          id TEXT PRIMARY KEY,
          bot_id TEXT NOT NULL,
          operation_id TEXT NOT NULL UNIQUE,
          kind TEXT NOT NULL,
          status TEXT NOT NULL,
          tainted INTEGER NOT NULL DEFAULT 0,
          started_at INTEGER NOT NULL,
          finished_at INTEGER,
          steering_count INTEGER NOT NULL DEFAULT 0,
          FOREIGN KEY (bot_id) REFERENCES bot_bots(id) ON DELETE CASCADE
        );

        CREATE INDEX bot_turns_bot_status_idx
          ON bot_turns (bot_id, status, started_at DESC);

        CREATE TABLE bot_tool_idempotency (
          bot_id TEXT NOT NULL,
          pi_tool_call_id TEXT NOT NULL,
          tool_name TEXT NOT NULL,
          status TEXT NOT NULL,
          result_json TEXT,
          task_id TEXT,
          signal_key TEXT,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (bot_id, pi_tool_call_id),
          FOREIGN KEY (bot_id) REFERENCES bot_bots(id) ON DELETE CASCADE
        );

        CREATE TABLE bot_compaction_mirror (
          bot_id TEXT PRIMARY KEY,
          compaction_epoch INTEGER NOT NULL,
          summary TEXT NOT NULL,
          constraints_json TEXT NOT NULL,
          compacted_through_seq INTEGER,
          updated_at INTEGER NOT NULL,
          FOREIGN KEY (bot_id) REFERENCES bot_bots(id) ON DELETE CASCADE
        );

        ${decisionMigrationSql}

        ${outboxMigrationSql}
      `,
    },
    {
      version: 2,
      name: "add_bot_tasks_runs_delegated_and_policy",
      sql: `
        ALTER TABLE bot_bots ADD COLUMN autonomy_level TEXT NOT NULL DEFAULT 'routine_questions';
        ALTER TABLE bot_bots ADD COLUMN guardrails_json TEXT NOT NULL DEFAULT '[]';
        ALTER TABLE bot_bots ADD COLUMN next_task_number INTEGER NOT NULL DEFAULT 1;

        CREATE TABLE bot_tasks (
          id TEXT PRIMARY KEY,
          bot_id TEXT NOT NULL,
          number INTEGER NOT NULL,
          title TEXT NOT NULL,
          source TEXT NOT NULL,
          acceptance_criteria_json TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL,
          waiting_reason TEXT,
          attempt_count INTEGER NOT NULL DEFAULT 0,
          retry_count INTEGER NOT NULL DEFAULT 0,
          max_retries INTEGER NOT NULL DEFAULT 2,
          active_core_id TEXT,
          active_terminal_address TEXT,
          active_space_id TEXT,
          pr_url TEXT,
          pr_label TEXT,
          read INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          completed_at INTEGER,
          UNIQUE (bot_id, number),
          FOREIGN KEY (bot_id) REFERENCES bot_bots(id) ON DELETE CASCADE
        );

        CREATE INDEX bot_tasks_bot_status_idx
          ON bot_tasks (bot_id, status, updated_at DESC);

        CREATE TABLE bot_runs (
          id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL,
          bot_id TEXT NOT NULL,
          attempt INTEGER NOT NULL,
          status TEXT NOT NULL,
          core_id TEXT NOT NULL,
          terminal_address TEXT NOT NULL,
          space_id TEXT,
          worktree_path TEXT,
          branch TEXT,
          command TEXT,
          started_at INTEGER NOT NULL,
          finished_at INTEGER,
          exit_summary TEXT,
          last_prompt_key TEXT,
          FOREIGN KEY (task_id) REFERENCES bot_tasks(id) ON DELETE CASCADE,
          FOREIGN KEY (bot_id) REFERENCES bot_bots(id) ON DELETE CASCADE
        );

        CREATE INDEX bot_runs_task_idx
          ON bot_runs (task_id, attempt DESC);

        CREATE INDEX bot_runs_terminal_idx
          ON bot_runs (core_id, terminal_address, status);

        CREATE TABLE bot_delegated_answers (
          id TEXT PRIMARY KEY,
          bot_id TEXT NOT NULL,
          task_id TEXT NOT NULL,
          task_number INTEGER NOT NULL,
          run_id TEXT,
          question TEXT NOT NULL,
          answer TEXT NOT NULL,
          policy_reason TEXT NOT NULL,
          corrected INTEGER NOT NULL DEFAULT 0,
          correction_text TEXT,
          corrected_at INTEGER,
          created_at INTEGER NOT NULL,
          FOREIGN KEY (bot_id) REFERENCES bot_bots(id) ON DELETE CASCADE,
          FOREIGN KEY (task_id) REFERENCES bot_tasks(id) ON DELETE CASCADE
        );

        CREATE INDEX bot_delegated_answers_bot_idx
          ON bot_delegated_answers (bot_id, created_at DESC);
      `,
    },
    {
      version: 3,
      name: "add_bot_delivery_proofs",
      sql: `
        CREATE TABLE bot_delivery_proofs (
          id TEXT PRIMARY KEY,
          bot_id TEXT NOT NULL,
          task_id TEXT NOT NULL,
          task_number INTEGER NOT NULL,
          run_id TEXT,
          card_id TEXT,
          title TEXT NOT NULL,
          elapsed_ms INTEGER NOT NULL DEFAULT 0,
          additions INTEGER NOT NULL DEFAULT 0,
          deletions INTEGER NOT NULL DEFAULT 0,
          summary_json TEXT NOT NULL DEFAULT '[]',
          criteria_json TEXT NOT NULL DEFAULT '[]',
          checks_json TEXT NOT NULL DEFAULT '[]',
          media_json TEXT NOT NULL DEFAULT '[]',
          preview_json TEXT NOT NULL DEFAULT '{"state":"unavailable"}',
          files_json TEXT NOT NULL DEFAULT '[]',
          total_files INTEGER NOT NULL DEFAULT 0,
          pr_url TEXT,
          pr_label TEXT,
          terminal_core_id TEXT,
          terminal_address TEXT,
          terminal_space_id TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          FOREIGN KEY (bot_id) REFERENCES bot_bots(id) ON DELETE CASCADE,
          FOREIGN KEY (task_id) REFERENCES bot_tasks(id) ON DELETE CASCADE
        );

        CREATE INDEX bot_delivery_proofs_bot_idx
          ON bot_delivery_proofs (bot_id, created_at DESC);

        CREATE INDEX bot_delivery_proofs_task_idx
          ON bot_delivery_proofs (task_id, created_at DESC);
      `,
    },
    {
      version: 4,
      name: "migrate_assistant_messages_to_parts",
      sql: `
        UPDATE bot_conversation_items
        SET payload_json = json_set(
          json_remove(payload_json, '$.text'),
          '$.parts',
          json_array(json_object('kind', 'text', 'id', 'reply', 'text', json_extract(payload_json, '$.text')))
        )
        WHERE kind = 'assistant_message' AND json_type(payload_json, '$.text') = 'text';
      `,
    },
  ],
};
