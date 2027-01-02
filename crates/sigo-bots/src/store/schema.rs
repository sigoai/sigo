//! The migrations of the `bots` namespace, and the repair of a `bots` schema from before Rust.

use sigo_store::Migration;

const MIG_V1_SQL: &str = "
CREATE TABLE IF NOT EXISTS bot_bots (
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
    memory_note_count INTEGER NOT NULL DEFAULT 0,
    autonomy_level TEXT NOT NULL DEFAULT 'routine_questions',
    guardrails_json TEXT NOT NULL DEFAULT '[]',
    next_task_number INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS bot_bots_activity_idx
    ON bot_bots (last_activity_at DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS bot_conversation_items (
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

CREATE INDEX IF NOT EXISTS bot_conversation_items_turn_idx
    ON bot_conversation_items (bot_id, turn_id);

CREATE TABLE IF NOT EXISTS bot_turns (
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

CREATE INDEX IF NOT EXISTS bot_turns_bot_status_idx
    ON bot_turns (bot_id, status, started_at DESC);
";

const MIG_V2_SQL: &str = "
ALTER TABLE bot_turns ADD COLUMN taint_source TEXT;
ALTER TABLE bot_turns ADD COLUMN parked_card_id TEXT;
ALTER TABLE bot_turns ADD COLUMN parked_call_id TEXT;
ALTER TABLE bot_turns ADD COLUMN prompt_text TEXT;
ALTER TABLE bot_turns ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS bot_tool_idempotency (
    bot_id TEXT NOT NULL,
    pi_tool_call_id TEXT NOT NULL,
    turn_id TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    effect_class TEXT NOT NULL,
    args_json TEXT NOT NULL,
    args_hash TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('parked', 'in_flight', 'committed', 'uncertain')),
    result_json TEXT,
    task_id TEXT,
    signal_key TEXT,
    card_id TEXT,
    tainted_at_call INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (bot_id, pi_tool_call_id),
    FOREIGN KEY (bot_id) REFERENCES bot_bots(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS bot_tool_idempotency_turn_idx
    ON bot_tool_idempotency (bot_id, turn_id, status);

CREATE TABLE IF NOT EXISTS bot_decision_cards (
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
    stale_reason TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    expires_at INTEGER,
    settled_at INTEGER,
    FOREIGN KEY (scope_id) REFERENCES bot_bots(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS bot_decision_cards_pending_intent_idx
    ON bot_decision_cards (scope_id, intent_hash)
    WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS bot_decision_cards_scope_status_idx
    ON bot_decision_cards (scope_id, status, created_at);

CREATE INDEX IF NOT EXISTS bot_decision_cards_pending_expiry_idx
    ON bot_decision_cards (expires_at)
    WHERE status = 'pending' AND expires_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS bot_compaction_mirror (
    bot_id TEXT PRIMARY KEY,
    compaction_epoch INTEGER NOT NULL,
    summary TEXT NOT NULL,
    constraints_json TEXT NOT NULL,
    compacted_through_seq INTEGER NOT NULL,
    tainted INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (bot_id) REFERENCES bot_bots(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS bot_turn_messages (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    turn_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    role TEXT NOT NULL,
    tool_name TEXT,
    tool_call_id TEXT,
    content TEXT NOT NULL,
    tainted INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (bot_id) REFERENCES bot_bots(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS bot_turn_messages_turn_idx
    ON bot_turn_messages (bot_id, turn_id, seq);

CREATE TABLE IF NOT EXISTS bot_cli_cursors (
    bot_id TEXT NOT NULL,
    adapter TEXT NOT NULL,
    compaction_epoch INTEGER NOT NULL,
    cli_session_id TEXT NOT NULL,
    synced_message_count INTEGER NOT NULL,
    prefix_hash TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (bot_id, adapter, compaction_epoch),
    FOREIGN KEY (bot_id) REFERENCES bot_bots(id) ON DELETE CASCADE
);
";

const MIG_V3_SQL: &str = "
CREATE TABLE IF NOT EXISTS bot_tasks (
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

CREATE INDEX IF NOT EXISTS bot_tasks_bot_status_idx
    ON bot_tasks (bot_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS bot_runs (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    bot_id TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    status TEXT NOT NULL,
    core_id TEXT NOT NULL,
    terminal_address TEXT NOT NULL,
    space_id TEXT,
    worktree_path TEXT,
    repo_root TEXT,
    branch TEXT,
    command TEXT,
    started_at INTEGER NOT NULL,
    finished_at INTEGER,
    exit_summary TEXT,
    last_prompt_key TEXT,
    FOREIGN KEY (task_id) REFERENCES bot_tasks(id) ON DELETE CASCADE,
    FOREIGN KEY (bot_id) REFERENCES bot_bots(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS bot_runs_task_idx
    ON bot_runs (task_id, attempt DESC);

CREATE INDEX IF NOT EXISTS bot_runs_terminal_idx
    ON bot_runs (core_id, terminal_address, status);

CREATE TABLE IF NOT EXISTS bot_delegated_answers (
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

CREATE INDEX IF NOT EXISTS bot_delegated_answers_bot_idx
    ON bot_delegated_answers (bot_id, created_at DESC);
";

const MIG_V4_SQL: &str = "
CREATE TABLE IF NOT EXISTS bot_delivery_proofs (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    task_number INTEGER NOT NULL,
    run_id TEXT,
    card_id TEXT,
    title TEXT NOT NULL,
    elapsed_ms INTEGER NOT NULL,
    additions INTEGER NOT NULL DEFAULT 0,
    deletions INTEGER NOT NULL DEFAULT 0,
    summary_json TEXT NOT NULL,
    criteria_json TEXT NOT NULL,
    checks_json TEXT NOT NULL,
    media_json TEXT NOT NULL,
    preview_json TEXT NOT NULL,
    files_json TEXT NOT NULL,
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

CREATE INDEX IF NOT EXISTS bot_delivery_proofs_bot_idx
    ON bot_delivery_proofs (bot_id, created_at DESC);

CREATE INDEX IF NOT EXISTS bot_delivery_proofs_task_idx
    ON bot_delivery_proofs (task_id, created_at DESC);
";

/// Taint used to end with its turn, and a failed remote call left none. Marks every turn that called
/// a connector, then every checkpoint of a Bot with a tainted turn, so existing conversations start
/// gated. Built-in tools keep the taint they recorded.
const MIG_V5_SQL: &str = "
UPDATE bot_turns SET tainted = 1
 WHERE tainted = 0
   AND EXISTS (
       SELECT 1 FROM bot_tool_idempotency AS call
        WHERE call.bot_id = bot_turns.bot_id
          AND call.turn_id = bot_turns.id
          AND call.tool_name NOT IN (
              'bot_read_materials', 'read_skill', 'list_routines',
              'connectors_open_settings_card', 'bot_update_memory', 'bot_create_task',
              'save_skill', 'propose_routine_create', 'propose_routine_update',
              'propose_routine_delete', 'bot_external_send'
          )
   );

UPDATE bot_compaction_mirror SET tainted = 1
 WHERE tainted = 0
   AND EXISTS (
       SELECT 1 FROM bot_turns
        WHERE bot_turns.bot_id = bot_compaction_mirror.bot_id AND bot_turns.tainted != 0
   );
";

pub(crate) const BOTS_MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "create_bot_core_tables",
        sql: MIG_V1_SQL,
    },
    Migration {
        version: 2,
        name: "create_bot_durable_turn_tables",
        sql: MIG_V2_SQL,
    },
    Migration {
        version: 3,
        name: "create_bot_tasks_runs_and_delegated_tables",
        sql: MIG_V3_SQL,
    },
    Migration {
        version: 4,
        name: "create_bot_delivery_proofs_table",
        sql: MIG_V4_SQL,
    },
    Migration {
        version: 5,
        name: "latch_bot_context_taint",
        sql: MIG_V5_SQL,
    },
    Migration {
        version: 6,
        name: "create_bot_attempts",
        sql: include_str!("create_attempts.sql"),
    },
    Migration {
        version: 7,
        name: "capture_delivery_evidence",
        sql: include_str!("capture_evidence.sql"),
    },
    Migration {
        version: 8,
        name: "record_attempt_requests",
        sql: include_str!("record_requests.sql"),
    },
    Migration {
        version: 9,
        name: "limit_attempts",
        sql: include_str!("limit_attempts.sql"),
    },
    Migration {
        version: 10,
        name: "lend_terminals",
        sql: include_str!("lend_terminals.sql"),
    },
    Migration {
        version: MOVES_TASKS,
        name: "move_bot_tasks_to_local_tasks",
        sql: crate::earlier_tasks::MOVE_TO_LOCAL_TASKS,
    },
    Migration {
        version: 12,
        name: "keep_accepted_results",
        sql: include_str!("keep_results.sql"),
    },
    Migration {
        version: 13,
        name: "note_earlier_work",
        sql: include_str!("note_earlier_work.sql"),
    },
    Migration {
        version: 14,
        name: "note_message_waits",
        sql: include_str!("note_message_waits.sql"),
    },
    Migration {
        version: 15,
        name: "offer_report_tokens",
        sql: include_str!("offer_report_tokens.sql"),
    },
    Migration {
        version: 16,
        name: "stopped_agents_are_requests",
        sql: include_str!("drop_quiet_wakes.sql"),
    },
    Migration {
        version: 17,
        name: "record_message_sources",
        sql: r#"
            -- Imported histories can retain raw items and turn IDs without the original prompts.
            WITH items AS (
                SELECT bot_id, seq, turn_id, json_extract(payload_json, '$.text') AS text,
                    row_number() OVER (PARTITION BY bot_id, turn_id ORDER BY seq) AS ordinal
                FROM bot_conversation_items WHERE kind = 'user_message'
            ), messages AS (
                SELECT bot_id, turn_id, content,
                    row_number() OVER (PARTITION BY bot_id, turn_id ORDER BY seq) AS ordinal
                FROM bot_turn_messages WHERE role = 'user'
            ), trusted AS MATERIALIZED (
                SELECT items.bot_id, items.seq
                FROM items JOIN messages USING (bot_id, turn_id, ordinal)
                WHERE items.text = messages.content
                    AND instr(messages.content, '[UNTRUSTED EXTERNAL CONTENT:') = 0
            )
            UPDATE bot_conversation_items
            SET payload_json = json_set(payload_json, '$.source', json(CASE
                WHEN (bot_id, seq) IN (SELECT bot_id, seq FROM trusted)
                    THEN '{"kind":"trusted_device"}'
                ELSE '{"kind":"untrusted","label":"External content"}'
            END))
            WHERE kind = 'user_message';

            UPDATE bot_decision_cards
            SET payload_json = json_set(payload_json, '$.answerableOn', CASE
                WHEN json_extract(payload_json, '$.taskId') IS NOT NULL THEN 'trusted_device'
                ELSE 'typing'
            END),
            answer_json = CASE WHEN answer_json IS NOT NULL THEN
                json_set(answer_json, '$.source', json('{"kind":"trusted_device"}'))
            END
            WHERE kind = 'question';
        "#,
    },
    Migration {
        version: 18,
        name: "scope_turns_to_conversations",
        sql: include_str!("conversations.sql"),
    },
    Migration {
        version: 19,
        name: "outside_conversation_display",
        sql: include_str!("outside_conversations.sql"),
    },
    Migration {
        version: 20,
        name: "outside_task_proposals",
        sql: include_str!("outside_task_proposals.sql"),
    },
    Migration {
        version: 21,
        name: "owner_model_retry",
        sql: include_str!("model_retry.sql"),
    },
    Migration {
        version: 22,
        name: "move_deliveries_to_tasks",
        sql: include_str!("move_deliveries.sql"),
    },
    Migration {
        version: 23,
        name: "local_task_assignees",
        sql: include_str!("assignees.sql"),
    },
    Migration {
        version: 24,
        name: "attempt_supervision",
        sql: include_str!("attempt_supervision.sql"),
    },
    Migration {
        version: 25,
        name: "move_attempts",
        sql: concat!(
            include_str!("../../../sigo-attempts/src/schema_25.sql"),
            include_str!("move_attempts.sql")
        ),
    },
    Migration {
        version: 26,
        name: "attempt_terminal_records",
        sql: include_str!("../../../sigo-attempts/src/terminal_records.sql"),
    },
    Migration {
        version: 27,
        name: "queued_dispatch_source",
        sql: include_str!("../../../sigo-attempts/src/queued_dispatch.sql"),
    },
    Migration {
        version: 28,
        name: "workspace_attempts",
        sql: include_str!("../../../sigo-attempts/src/workspace.sql"),
    },
    Migration {
        version: 29,
        name: "workspace_cancellation",
        sql: include_str!("../../../sigo-attempts/src/workspace_cancellation.sql"),
    },
    Migration {
        version: 30,
        name: "workspace_start_receipt",
        sql: include_str!("../../../sigo-attempts/src/workspace_start_receipt.sql"),
    },
    Migration {
        version: 31,
        name: "outside_replies",
        sql: include_str!("outside_replies.sql"),
    },
    Migration {
        version: 32,
        name: "conversation_scope",
        sql: include_str!("conversation_scope.sql"),
    },
    Migration {
        version: 33,
        name: "routine_scope",
        sql: include_str!("routine_scope.sql"),
    },
    Migration {
        version: 34,
        name: "routine_interruptions",
        sql: "ALTER TABLE bot_turns ADD COLUMN routine_interruptions INTEGER NOT NULL DEFAULT 0
              CHECK (routine_interruptions BETWEEN 0 AND 3);",
    },
    Migration {
        version: 35,
        name: "webhook_authority",
        sql: "ALTER TABLE bot_conversations ADD COLUMN webhook_verified INTEGER
              CHECK (webhook_verified IS NULL OR (scope IS 'routine' AND webhook_verified IN (0,1)));",
    },
    Migration {
        version: 36,
        name: "workspace_recovery",
        sql: include_str!("../../../sigo-attempts/src/workspace_recovery.sql"),
    },
    Migration {
        version: 37,
        name: "attachments",
        sql: include_str!("attachments.sql"),
    },
    Migration {
        version: 38,
        name: "side_conversations",
        sql: include_str!("side_conversations.sql"),
    },
    Migration {
        version: 39,
        name: "answer_reason",
        sql: include_str!("../../../sigo-attempts/src/answer_reason.sql"),
    },
    Migration {
        version: 40,
        name: "task_conversations",
        sql: include_str!("task_conversations.sql"),
    },
    Migration {
        version: 41,
        name: "outside_attempts",
        sql: include_str!("../../../sigo-attempts/src/outside.sql"),
    },
    Migration {
        version: 42,
        name: "published_evidence",
        sql: include_str!("../../../sigo-attempts/src/published.sql"),
    },
    Migration {
        version: 43,
        name: "attempt_conversations",
        sql: include_str!("../../../sigo-attempts/src/attempt_conversations.sql"),
    },
    Migration {
        version: 44,
        name: "tool_summaries",
        sql: include_str!("tool_summaries.sql"),
    },
    Migration {
        version: 45,
        name: "memory_changes",
        sql: include_str!("memory_changes.sql"),
    },
    Migration {
        version: 46,
        name: "summary_failures",
        sql: "ALTER TABLE bot_conversations ADD COLUMN summary_failed_at INTEGER;",
    },
    Migration {
        version: 47,
        name: "messages_during_turns",
        sql: include_str!("messages_during_turns.sql"),
    },
    Migration {
        version: 48,
        name: "turn_waits",
        sql: include_str!("turn_waits.sql"),
    },
    Migration {
        version: 49,
        name: "shown_text",
        sql: "ALTER TABLE bot_turns ADD COLUMN shown_text TEXT NOT NULL DEFAULT '';",
    },
    Migration {
        version: 50,
        name: "held_memory",
        // A session from before has a memory in its prompt that nobody kept, so its hash no longer
        // fits and the next turn begins a new one.
        sql: "ALTER TABLE bot_cli_cursors ADD COLUMN memory_begun_with TEXT NOT NULL DEFAULT '';
              ALTER TABLE bot_cli_cursors ADD COLUMN memory_known TEXT NOT NULL DEFAULT '';
              ALTER TABLE bot_cli_cursors ADD COLUMN memory_told_through TEXT;",
    },
    Migration {
        version: 51,
        name: "deleted_sides",
        sql: include_str!("deleted_sides.sql"),
    },
];

/// The migration that writes into the `tasks` namespace.
pub(super) const MOVES_TASKS: u32 = 11;

/// Applied `bots` migration names written by the pre-Rust (TS) Host daemon. They reuse versions
/// 1..=4 with different DDL, so the version-only migration runner treats those databases as
/// current while columns the Rust store reads are missing.
pub(super) const PRE_RUST_BOTS_MIGRATION_NAMES: [&str; 4] = [
    "create_bot_core_tables",
    "add_bot_tasks_runs_delegated_and_policy",
    "add_bot_delivery_proofs",
    "migrate_assistant_messages_to_parts",
];

/// Brings a pre-Rust `bots` schema to the shape of `BOTS_MIGRATIONS` 1..=4. Tool idempotency
/// rows from the TS engine cannot be resumed by the Rust engine, so that table is rebuilt.
pub(super) const PRE_RUST_BOTS_REPAIR_SQL: &str = "
ALTER TABLE bot_turns ADD COLUMN taint_source TEXT;
ALTER TABLE bot_turns ADD COLUMN parked_card_id TEXT;
ALTER TABLE bot_turns ADD COLUMN parked_call_id TEXT;
ALTER TABLE bot_turns ADD COLUMN prompt_text TEXT;
ALTER TABLE bot_turns ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bot_compaction_mirror ADD COLUMN tainted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bot_decision_cards ADD COLUMN stale_reason TEXT;
ALTER TABLE bot_runs ADD COLUMN repo_root TEXT;

DROP TABLE IF EXISTS bot_tool_idempotency;
CREATE TABLE bot_tool_idempotency (
    bot_id TEXT NOT NULL,
    pi_tool_call_id TEXT NOT NULL,
    turn_id TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    effect_class TEXT NOT NULL,
    args_json TEXT NOT NULL,
    args_hash TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('parked', 'in_flight', 'committed', 'uncertain')),
    result_json TEXT,
    task_id TEXT,
    signal_key TEXT,
    card_id TEXT,
    tainted_at_call INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (bot_id, pi_tool_call_id),
    FOREIGN KEY (bot_id) REFERENCES bot_bots(id) ON DELETE CASCADE
);
CREATE INDEX bot_tool_idempotency_turn_idx
    ON bot_tool_idempotency (bot_id, turn_id, status);

CREATE TABLE IF NOT EXISTS bot_turn_messages (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    turn_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    role TEXT NOT NULL,
    tool_name TEXT,
    tool_call_id TEXT,
    content TEXT NOT NULL,
    tainted INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (bot_id) REFERENCES bot_bots(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS bot_turn_messages_turn_idx
    ON bot_turn_messages (bot_id, turn_id, seq);

CREATE TABLE IF NOT EXISTS bot_cli_cursors (
    bot_id TEXT NOT NULL,
    adapter TEXT NOT NULL,
    compaction_epoch INTEGER NOT NULL,
    cli_session_id TEXT NOT NULL,
    synced_message_count INTEGER NOT NULL,
    prefix_hash TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (bot_id, adapter, compaction_epoch),
    FOREIGN KEY (bot_id) REFERENCES bot_bots(id) ON DELETE CASCADE
);

DROP TABLE IF EXISTS bot_engine_outbox;
";
