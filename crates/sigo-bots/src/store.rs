//! SQLite WAL store for Bots inside `<state_dir>/bots.sqlite` using `sigo-store` (ADR-0072).
//!
//! Enforces WAL mode, 1 dedicated writer thread, a `query_only` reader pool, explicit
//! `PRAGMA cache_size` (`-2048` KiB writer, `-1024` KiB readers), and copy-rehearsal migrations.

use std::path::{Path, PathBuf};

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use sigo_protocol::bots::v1::{
    BotAvatar, BotConversationItem, BotGuardrailRule, BotReplyPart, BotSummary,
};
use sigo_store::{
    Migration, SchemaPlan, SqliteStore, StoreConfig, StoreError, rehearse_and_apply,
    verify_migration_ledger,
};

use crate::presets::{AutonomyLevel, DEFAULT_AUTONOMY_LEVEL, create_default_bot_guardrails};

/// Counts what waits for the owner and what is being worked on, inside an existing transaction.
pub(crate) fn sync_bot_task_counts_tx(conn: &Connection, bot_id: &str) -> Result<(), StoreError> {
    conn.execute(
        "UPDATE bot_bots SET
            needs_you_count = (
                SELECT COUNT(*) FROM bot_decision_cards
                WHERE scope_id = ?1 AND status = 'pending' AND kind != 'setting'
            ) + (
                SELECT COUNT(*) FROM bot_task_work work
                JOIN bot_delivery_revisions revision USING (task_id)
                WHERE work.bot_id = ?1 AND revision.review = '\"open\"'
            ) + (
                SELECT COUNT(*) FROM bot_task_work work
                JOIN bot_attempts attempt USING (task_id)
                WHERE work.bot_id = ?1 AND attempt.failure_question = 'open'
            ) + (
                SELECT COUNT(*) FROM bot_task_work work
                JOIN bot_attempt_requests request USING (task_id)
                WHERE work.bot_id = ?1 AND request.status = 'open' AND request.asked_of != 'bot'
            ),
            in_progress_count = (
                SELECT COUNT(*) FROM bot_task_work work
                JOIN bot_attempts attempt USING (task_id)
                WHERE work.bot_id = ?1 AND attempt.ended_at IS NULL
            )
         WHERE id = ?1",
        params![bot_id],
    )?;
    Ok(())
}

/// Default database filename inside the Host daemon state directory.
pub(crate) const BOTS_SQLITE_FILE: &str = "bots.sqlite";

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
        sql: crate::attempts::CREATE_ATTEMPTS,
    },
    Migration {
        version: 7,
        name: "capture_delivery_evidence",
        sql: crate::attempts::CAPTURE_EVIDENCE,
    },
    Migration {
        version: 8,
        name: "record_attempt_requests",
        sql: crate::attempts::RECORD_REQUESTS,
    },
    Migration {
        version: 9,
        name: "limit_attempts",
        sql: crate::attempts::LIMIT_ATTEMPTS,
    },
    Migration {
        version: 10,
        name: "lend_terminals",
        sql: crate::attempts::LEND_TERMINALS,
    },
    Migration {
        version: MOVES_TASKS,
        name: "move_bot_tasks_to_local_tasks",
        sql: crate::earlier_tasks::MOVE_TO_LOCAL_TASKS,
    },
];

/// The migration that writes into the `tasks` namespace.
const MOVES_TASKS: u32 = 11;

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

/// Applied `bots` migration names written by the pre-Rust (TS) Host daemon. They reuse versions
/// 1..=4 with different DDL, so the version-only migration runner treats those databases as
/// current while columns the Rust store reads are missing.
const PRE_RUST_BOTS_MIGRATION_NAMES: [&str; 4] = [
    "create_bot_core_tables",
    "add_bot_tasks_runs_delegated_and_policy",
    "add_bot_delivery_proofs",
    "migrate_assistant_messages_to_parts",
];

/// Brings a pre-Rust `bots` schema to the shape of `BOTS_MIGRATIONS` 1..=4. Tool idempotency
/// rows from the TS engine cannot be resumed by the Rust engine, so that table is rebuilt.
const PRE_RUST_BOTS_REPAIR_SQL: &str = "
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

fn is_pre_rust_ledger(conn: &Connection) -> Result<bool, StoreError> {
    let applied: Vec<String> = conn
        .prepare("SELECT name FROM schema_migrations WHERE namespace = 'bots' ORDER BY version")?
        .query_map([], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    Ok(applied == PRE_RUST_BOTS_MIGRATION_NAMES)
}

/// Checks the `bots` ledger without writing. A pre-Rust ledger is not drift: the next Runtime
/// start repairs it.
pub fn verify_bots_ledger(path: &Path, conn: &Connection) -> Result<(), StoreError> {
    match verify_migration_ledger(path, conn, &BOTS_SCHEMA_PLAN) {
        Err(StoreError::MigrationDrift(_)) if is_pre_rust_ledger(conn)? => Ok(()),
        outcome => outcome,
    }
}

/// Repairs a pre-Rust `bots.sqlite` in one transaction before the migration runner opens it, then
/// records the current migration names so the repair runs once. Other databases are untouched.
fn repair_pre_rust_bots_schema(path: &Path) -> Result<(), StoreError> {
    if !path.exists() {
        return Ok(());
    }
    let mut conn = Connection::open(path)?;
    let has_ledger: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations')",
        [],
        |r| r.get(0),
    )?;
    if !has_ledger {
        return Ok(());
    }
    if !is_pre_rust_ledger(&conn)? {
        return Ok(());
    }
    let tx = conn.transaction()?;
    tx.execute_batch(PRE_RUST_BOTS_REPAIR_SQL)?;
    for migration in BOTS_MIGRATIONS
        .iter()
        .take(PRE_RUST_BOTS_MIGRATION_NAMES.len())
    {
        tx.execute(
            "UPDATE schema_migrations SET name = ?1 WHERE namespace = 'bots' AND version = ?2",
            params![migration.name, migration.version],
        )?;
    }
    tx.commit()?;
    Ok(())
}

/// Brings `bots` to this build. Migration 11 moves the old Tasks into the `task_` tables, so those
/// are brought up to date first. While they have drifted nothing can be moved, and `bots` stays as
/// it is. Once the Tasks are moved, drift there is no matter of `bots`.
fn migrate(path: &Path, conn: &mut Connection) -> Result<(), StoreError> {
    let tasks = rehearse_and_apply(path, conn, &sigo_tasks::schema_plan());
    if !matches!(tasks, Err(StoreError::MigrationDrift(_))) || !has_moved_tasks(conn)? {
        tasks?;
    }
    rehearse_and_apply(path, conn, &BOTS_SCHEMA_PLAN)?;
    Ok(())
}

fn has_moved_tasks(conn: &Connection) -> Result<bool, StoreError> {
    Ok(conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE namespace = 'bots' AND version = ?1)",
        [MOVES_TASKS],
        |row| row.get(0),
    )?)
}

/// Copy-rehearsed schema migration plan for the `bots` namespace inside `bots.sqlite`.
pub(crate) const BOTS_SCHEMA_PLAN: SchemaPlan = SchemaPlan {
    namespace: "bots",
    migrations: BOTS_MIGRATIONS,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredGuardrailRule {
    id: String,
    label: String,
    description: String,
    enabled: bool,
    non_delegable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    max_duration_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pattern: Option<String>,
}

impl From<&BotGuardrailRule> for StoredGuardrailRule {
    fn from(rule: &BotGuardrailRule) -> Self {
        Self {
            id: rule.id.clone(),
            label: rule.label.clone(),
            description: rule.description.clone(),
            enabled: rule.enabled,
            non_delegable: rule.non_delegable,
            max_duration_ms: rule.has_max_duration_ms.then_some(rule.max_duration_ms),
            pattern: (!rule.pattern.is_empty()).then(|| rule.pattern.clone()),
        }
    }
}

impl From<StoredGuardrailRule> for BotGuardrailRule {
    fn from(rule: StoredGuardrailRule) -> Self {
        Self {
            id: rule.id,
            label: rule.label,
            description: rule.description,
            enabled: rule.enabled,
            non_delegable: rule.non_delegable,
            has_max_duration_ms: rule.max_duration_ms.is_some(),
            max_duration_ms: rule.max_duration_ms.unwrap_or(0),
            pattern: rule.pattern.unwrap_or_default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredReplyPart {
    id: String,
    kind: String,
    #[serde(default)]
    text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredItemPayload {
    kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    turn_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    parts: Vec<StoredReplyPart>,
}

/// Parameters for inserting a brand-new Bot along with its initial opening conversation items.
#[derive(Debug, Clone)]
pub struct InsertBotRecord {
    pub id: String,
    pub environment_id: String,
    pub name: String,
    pub preset: String,
    pub avatar_seed: u32,
    pub avatar_tone: u32,
    pub responsibility: String,
    pub runtime: String,
    pub agent_driver: String,
    pub now_ms: i64,
    pub memory_note_count: u32,
    pub notice_item_id: String,
    pub created_notice_text: String,
    pub greeting_item_id: String,
    pub opening_turn_id: String,
    pub opening_text: String,
    pub opening_preview: String,
}

/// Thread-safe Bots SQLite store backed by `sigo-store`.
#[derive(Clone)]
pub struct BotStore {
    sqlite: SqliteStore,
}

impl BotStore {
    /// Opens `<state_dir>/bots.sqlite` with ADR-0072 WAL, single writer thread, `query_only`
    /// reader pool, explicit `cache_size`, and copy-rehearsed migrations.
    pub fn open_in_state_dir(state_dir: &Path) -> Result<Self, StoreError> {
        Self::open_path(state_dir.join(BOTS_SQLITE_FILE))
    }

    pub fn open_path(path: PathBuf) -> Result<Self, StoreError> {
        repair_pre_rust_bots_schema(&path)?;
        let config = StoreConfig {
            writer_cache_size_kib: -2048,
            reader_cache_size_kib: -1024,
            reader_pool_size: 2,
            ..StoreConfig::default()
        };
        let sqlite = SqliteStore::open(path, None, config)?;
        let path = sqlite.path().to_path_buf();
        sqlite.write(move |conn| migrate(&path, conn))?;
        Ok(Self { sqlite })
    }

    /// Exposes the underlying `SqliteStore` for future Runtime slices (Model access, Routines, Connectors).
    pub fn sqlite(&self) -> &SqliteStore {
        &self.sqlite
    }

    pub fn close(&self) {
        self.sqlite.close();
    }

    pub fn list_bots(&self) -> Result<Vec<BotSummary>, StoreError> {
        self.sqlite.read(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, environment_id, name, preset, avatar_seed, avatar_tone,
                        responsibility, runtime, agent_driver, status,
                        created_at, updated_at, last_activity_at, last_message_preview,
                        last_message_seq, read_seq, needs_you_count, in_progress_count,
                        paused_at, soul_updated_at, soul_updated_by,
                        memory_updated_at, memory_updated_by, memory_note_count,
                        autonomy_level, guardrails_json
                 FROM bot_bots
                 ORDER BY last_activity_at DESC, created_at DESC",
            )?;
            let rows = stmt.query_map([], map_bot_row)?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            Ok(out)
        })
    }

    pub fn get_bot(&self, bot_id: &str) -> Result<Option<BotSummary>, StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite.read(|conn| query_bot_by_id(conn, &bot_id))
    }

    pub fn list_items(&self, bot_id: &str) -> Result<Vec<BotConversationItem>, StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite.read(|conn| query_items_by_bot(conn, &bot_id))
    }

    pub fn insert_bot_with_opening(
        &self,
        input: InsertBotRecord,
    ) -> Result<(BotSummary, Vec<BotConversationItem>), StoreError> {
        self.sqlite.write(move |conn| {
            let tx = conn.transaction()?;
            let guardrails: Vec<StoredGuardrailRule> = create_default_bot_guardrails()
                .iter()
                .map(StoredGuardrailRule::from)
                .collect();
            let guardrails_json = serde_json::to_string(&guardrails)
                .map_err(|err| StoreError::Io(std::io::Error::other(err)))?;

            tx.execute(
                "INSERT INTO bot_bots (
                    id, environment_id, name, preset, avatar_seed, avatar_tone,
                    responsibility, runtime, agent_driver, status,
                    created_at, updated_at, last_activity_at, last_message_preview,
                    last_message_seq, read_seq, needs_you_count, in_progress_count,
                    paused_at, soul_updated_at, soul_updated_by,
                    memory_updated_at, memory_updated_by, memory_note_count,
                    autonomy_level, guardrails_json
                ) VALUES (
                    ?1, ?2, ?3, ?4, ?5, ?6,
                    ?7, ?8, ?9, 'active',
                    ?10, ?10, ?10, ?11,
                    2, 2, 0, 0,
                    NULL, ?10, 'user',
                    ?10, 'user', ?12,
                    ?13, ?14
                )",
                params![
                    input.id,
                    input.environment_id,
                    input.name,
                    input.preset,
                    input.avatar_seed,
                    input.avatar_tone,
                    input.responsibility,
                    input.runtime,
                    input.agent_driver,
                    input.now_ms,
                    input.opening_preview,
                    input.memory_note_count,
                    DEFAULT_AUTONOMY_LEVEL,
                    guardrails_json,
                ],
            )?;

            let notice_payload = serde_json::to_string(&StoredItemPayload {
                kind: "system_notice".to_owned(),
                turn_id: None,
                code: Some("created".to_owned()),
                text: Some(input.created_notice_text),
                parts: Vec::new(),
            })
            .map_err(|err| StoreError::Io(std::io::Error::other(err)))?;

            tx.execute(
                "INSERT INTO bot_conversation_items (bot_id, seq, id, kind, turn_id, payload_json, created_at)
                 VALUES (?1, 1, ?2, 'system_notice', NULL, ?3, ?4)",
                params![input.id, input.notice_item_id, notice_payload, input.now_ms],
            )?;

            let greeting_payload = serde_json::to_string(&StoredItemPayload {
                kind: "assistant_message".to_owned(),
                turn_id: Some(input.opening_turn_id.clone()),
                code: None,
                text: None,
                parts: vec![StoredReplyPart {
                    id: "reply".to_owned(),
                    kind: "text".to_owned(),
                    text: input.opening_text,
                }],
            })
            .map_err(|err| StoreError::Io(std::io::Error::other(err)))?;

            tx.execute(
                "INSERT INTO bot_conversation_items (bot_id, seq, id, kind, turn_id, payload_json, created_at)
                 VALUES (?1, 2, ?2, 'assistant_message', ?3, ?4, ?5)",
                params![
                    input.id,
                    input.greeting_item_id,
                    input.opening_turn_id,
                    greeting_payload,
                    input.now_ms,
                ],
            )?;

            let bot = query_bot_by_id(&tx, &input.id)?.ok_or_else(|| {
                StoreError::Io(std::io::Error::other("Inserted bot could not be reloaded"))
            })?;
            let items = query_items_by_bot(&tx, &input.id)?;
            tx.commit()?;
            Ok((bot, items))
        })
    }

    pub fn set_status(
        &self,
        bot_id: &str,
        status: &str,
        now_ms: i64,
    ) -> Result<Option<BotSummary>, StoreError> {
        let bot_id = bot_id.to_owned();
        let status = status.to_owned();
        let paused_at = (status == "paused").then_some(now_ms);
        self.sqlite.write(move |conn| {
            let changed = conn.execute(
                "UPDATE bot_bots SET status = ?1, paused_at = ?2, updated_at = ?3 WHERE id = ?4",
                params![status, paused_at, now_ms, bot_id],
            )?;
            if changed == 0 {
                return Ok(None);
            }
            query_bot_by_id(conn, &bot_id)
        })
    }

    pub(crate) fn update_policy(
        &self,
        bot_id: &str,
        level: Option<AutonomyLevel>,
        guardrails: Option<&[BotGuardrailRule]>,
        now_ms: i64,
    ) -> Result<Option<BotSummary>, StoreError> {
        let bot_id = bot_id.to_owned();
        let guardrails = guardrails
            .map(|rules| {
                let rules: Vec<_> = rules.iter().map(StoredGuardrailRule::from).collect();
                serde_json::to_string(&rules)
            })
            .transpose()
            .map_err(|error| StoreError::Io(std::io::Error::other(error)))?;
        self.sqlite.write(move |conn| {
            conn.execute(
                "UPDATE bot_bots
                 SET autonomy_level = COALESCE(?1, autonomy_level),
                     guardrails_json = COALESCE(?2, guardrails_json),
                     updated_at = ?3
                 WHERE id = ?4",
                params![level.map(AutonomyLevel::as_str), guardrails, now_ms, bot_id],
            )?;
            query_bot_by_id(conn, &bot_id)
        })
    }

    pub fn rename_bot(
        &self,
        bot_id: &str,
        name: &str,
        now_ms: i64,
    ) -> Result<Option<BotSummary>, StoreError> {
        let bot_id = bot_id.to_owned();
        let name = name.to_owned();
        self.sqlite.write(move |conn| {
            let changed = conn.execute(
                "UPDATE bot_bots SET name = ?1, updated_at = ?2 WHERE id = ?3",
                params![name, now_ms, bot_id],
            )?;
            if changed == 0 {
                return Ok(None);
            }
            query_bot_by_id(conn, &bot_id)
        })
    }

    pub fn record_document_saved(
        &self,
        bot_id: &str,
        kind: &str,
        updated_by: &str,
        now_ms: i64,
        memory_note_count: Option<u32>,
    ) -> Result<Option<BotSummary>, StoreError> {
        let bot_id = bot_id.to_owned();
        let kind = kind.to_owned();
        let updated_by = updated_by.to_owned();
        self.sqlite.write(move |conn| {
            let changed = if kind == "soul" {
                conn.execute(
                    "UPDATE bot_bots
                     SET soul_updated_at = ?1, soul_updated_by = ?2, updated_at = ?1
                     WHERE id = ?3",
                    params![now_ms, updated_by, bot_id],
                )?
            } else {
                conn.execute(
                    "UPDATE bot_bots
                     SET memory_updated_at = ?1,
                         memory_updated_by = ?2,
                         memory_note_count = COALESCE(?3, memory_note_count),
                         updated_at = ?1
                     WHERE id = ?4",
                    params![now_ms, updated_by, memory_note_count, bot_id],
                )?
            };
            if changed == 0 {
                return Ok(None);
            }
            query_bot_by_id(conn, &bot_id)
        })
    }

    pub fn delete_bot(&self, bot_id: &str) -> Result<bool, StoreError> {
        let bot_id = bot_id.to_owned();
        self.sqlite.write(move |conn| delete_bot_in(conn, &bot_id))
    }

    /// Checks whether durable active turns prevent idle exit.
    /// Parked decision turns (`parked_decision`) persist in SQLite and do NOT block idle exit.
    pub fn has_pending_durable_work(&self) -> Result<bool, StoreError> {
        self.sqlite.read(|conn| {
            let running_turn: Option<i32> = conn
                .query_row(
                    "SELECT 1 FROM bot_turns WHERE status IN ('running', 'compacting') LIMIT 1",
                    [],
                    |r| r.get(0),
                )
                .optional()?;
            Ok(running_turn.is_some())
        })
    }
}

/// Public handle for the `bots.sqlite` store owned by the Runtime shell and used by `sigo-bots`
/// plus narrow Bot directory Ports.
#[derive(Clone)]
pub struct BotsStore {
    inner: BotStore,
}

impl BotsStore {
    pub fn open_in_state_dir(state_dir: &Path) -> Result<Self, StoreError> {
        Ok(Self {
            inner: BotStore::open_in_state_dir(state_dir)?,
        })
    }

    pub fn open_path(path: PathBuf) -> Result<Self, StoreError> {
        Ok(Self {
            inner: BotStore::open_path(path)?,
        })
    }

    pub fn sqlite(&self) -> &SqliteStore {
        self.inner.sqlite()
    }

    pub fn close(&self) {
        self.inner.close();
    }

    pub fn bot_exists(
        &self,
        bot_id: &sigo_types::id::BotId,
    ) -> Result<bool, sigo_types::error::DomainError> {
        self.inner
            .get_bot(bot_id.as_str())
            .map(|bot| bot.is_some())
            .map_err(|err| {
                sigo_types::error::DomainError::new(
                    sigo_types::error::ErrorKind::Internal,
                    "",
                    err.to_string(),
                )
            })
    }

    pub fn is_bot_active(
        &self,
        bot_id: &sigo_types::id::BotId,
    ) -> Result<bool, sigo_types::error::DomainError> {
        let bot = self.inner.get_bot(bot_id.as_str()).map_err(|err| {
            sigo_types::error::DomainError::new(
                sigo_types::error::ErrorKind::Internal,
                "",
                err.to_string(),
            )
        })?;
        Ok(match bot {
            Some(bot) => bot.status == "active",
            None => true,
        })
    }

    pub fn has_pending_durable_work(&self) -> Result<bool, StoreError> {
        self.inner.has_pending_durable_work()
    }

    pub(crate) fn inner(&self) -> &BotStore {
        &self.inner
    }
}

/// Deletes a Bot and, through foreign keys, everything `bot_` that belongs to it.
pub(crate) fn delete_bot_in(conn: &Connection, bot_id: &str) -> Result<bool, StoreError> {
    Ok(conn.execute("DELETE FROM bot_bots WHERE id = ?1", params![bot_id])? > 0)
}

pub(crate) fn query_bot_by_id(
    conn: &Connection,
    bot_id: &str,
) -> Result<Option<BotSummary>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT id, environment_id, name, preset, avatar_seed, avatar_tone,
                responsibility, runtime, agent_driver, status,
                created_at, updated_at, last_activity_at, last_message_preview,
                last_message_seq, read_seq, needs_you_count, in_progress_count,
                paused_at, soul_updated_at, soul_updated_by,
                memory_updated_at, memory_updated_by, memory_note_count,
                autonomy_level, guardrails_json
         FROM bot_bots
         WHERE id = ?1",
    )?;
    let bot = stmt.query_row(params![bot_id], map_bot_row).optional()?;
    Ok(bot)
}

pub(crate) fn query_items_by_bot(
    conn: &Connection,
    bot_id: &str,
) -> Result<Vec<BotConversationItem>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT id, bot_id, seq, kind, turn_id, payload_json, created_at
         FROM bot_conversation_items
         WHERE bot_id = ?1
         ORDER BY seq ASC",
    )?;
    let rows = stmt.query_map(params![bot_id], map_item_row)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

fn map_bot_row(row: &Row<'_>) -> rusqlite::Result<BotSummary> {
    let last_message_seq: u32 = row.get(14)?;
    let read_seq: u32 = row.get(15)?;
    let paused_at: Option<i64> = row.get(18)?;
    let guardrails_raw: String = row.get(25)?;
    let guardrails: Vec<BotGuardrailRule> =
        serde_json::from_str::<Vec<StoredGuardrailRule>>(&guardrails_raw).map_or_else(
            |_| create_default_bot_guardrails(),
            |items| items.into_iter().map(BotGuardrailRule::from).collect(),
        );

    Ok(BotSummary {
        id: row.get(0)?,
        environment_id: row.get(1)?,
        name: row.get(2)?,
        preset: row.get(3)?,
        avatar: Some(BotAvatar {
            seed: row.get(4)?,
            tone: row.get(5)?,
        }),
        responsibility: row.get(6)?,
        runtime: row.get(7)?,
        agent_driver: row.get(8)?,
        status: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
        last_activity_at: row.get(12)?,
        last_message_preview: row.get(13)?,
        last_message_seq,
        read_seq,
        unread: last_message_seq > read_seq,
        needs_you_count: row.get(16)?,
        in_progress_count: row.get(17)?,
        has_paused_at: paused_at.is_some(),
        paused_at: paused_at.unwrap_or(0),
        soul_updated_at: row.get(19)?,
        soul_updated_by: row.get(20)?,
        memory_updated_at: row.get(21)?,
        memory_updated_by: row.get(22)?,
        memory_note_count: row.get(23)?,
        autonomy_level: AutonomyLevel::of_stored(&row.get::<_, String>(24)?)
            .as_str()
            .to_owned(),
        guardrails,
    })
}

pub(crate) fn map_item_row(row: &Row<'_>) -> rusqlite::Result<BotConversationItem> {
    let id: String = row.get(0)?;
    let bot_id: String = row.get(1)?;
    let seq: u32 = row.get(2)?;
    let kind: String = row.get(3)?;
    let turn_id: Option<String> = row.get(4)?;
    let payload_json: String = row.get(5)?;
    let created_at: i64 = row.get(6)?;

    let parsed = serde_json::from_str::<StoredItemPayload>(&payload_json).ok();
    let code = parsed
        .as_ref()
        .and_then(|p| p.code.clone())
        .unwrap_or_default();
    let text = parsed
        .as_ref()
        .and_then(|p| p.text.clone())
        .unwrap_or_default();
    let parts = parsed
        .as_ref()
        .map(|p| {
            p.parts
                .iter()
                .map(|part| BotReplyPart {
                    id: part.id.clone(),
                    kind: part.kind.clone(),
                    text: part.text.clone(),
                })
                .collect()
        })
        .unwrap_or_default();
    let effective_turn_id = turn_id
        .or_else(|| parsed.and_then(|p| p.turn_id))
        .unwrap_or_default();

    Ok(BotConversationItem {
        kind,
        id,
        bot_id,
        seq,
        turn_id: effective_turn_id,
        code,
        text,
        parts,
        created_at,
        payload_json,
    })
}

#[cfg(test)]
mod tests {
    use std::fs;
    use uuid::Uuid;

    use sigo_tasks::{NewLocalTask, TaskAuthor, TaskDescription, TaskTitle};
    use sigo_types::id::{BotId, TaskId};
    use sigo_types::time::SystemClock;
    use std::sync::Arc;

    use crate::local_tasks::LocalTaskWork;

    use super::*;

    fn bot_table_columns(store: &BotStore) -> Vec<(String, Vec<String>)> {
        store
            .sqlite()
            .write(|conn| {
                let mut tables = conn.prepare(
                    "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'bot_%' ORDER BY name",
                )?;
                let names: Vec<String> =
                    tables.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
                let mut out = Vec::new();
                for name in names {
                    let mut cols = conn.prepare(&format!("PRAGMA table_info(\"{name}\")"))?;
                    let mut columns: Vec<String> =
                        cols.query_map([], |r| r.get(1))?.collect::<Result<_, _>>()?;
                    columns.sort();
                    out.push((name, columns));
                }
                Ok(out)
            })
            .unwrap()
    }

    #[test]
    fn pre_rust_bots_database_is_repaired_to_the_current_schema() {
        use std::os::unix::fs::DirBuilderExt;

        let fresh_dir = std::env::temp_dir().join(format!("sigo-bots-fresh-{}", Uuid::new_v4()));
        let fresh = BotStore::open_in_state_dir(&fresh_dir).unwrap();

        let legacy_dir = std::env::temp_dir().join(format!("sigo-bots-legacy-{}", Uuid::new_v4()));
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&legacy_dir)
            .unwrap();
        {
            let conn = Connection::open(legacy_dir.join(BOTS_SQLITE_FILE)).unwrap();
            conn.execute_batch(include_str!("../tests/fixtures/pre_rust_bots_schema.sql"))
                .unwrap();
            conn.execute(
                "INSERT INTO bot_bots (id, environment_id, name, preset, avatar_seed, avatar_tone,
                    responsibility, runtime, agent_driver, status, created_at, updated_at,
                    last_activity_at, last_message_preview, soul_updated_at, soul_updated_by,
                    memory_updated_at, memory_updated_by)
                 VALUES ('b1', 'env', 'Iris', 'custom', 1, 1, '', 'local', 'pi', 'active',
                    1, 1, 1, '', 1, 'user', 1, 'user')",
                [],
            )
            .unwrap();
        }

        // The daemon must not report a ledger that the next Runtime start repairs.
        let legacy_db = legacy_dir.join(BOTS_SQLITE_FILE);
        verify_bots_ledger(&legacy_db, &Connection::open(&legacy_db).unwrap()).unwrap();
        // A crash after the repair leaves the current names without checksums.
        repair_pre_rust_bots_schema(&legacy_db).unwrap();
        verify_bots_ledger(&legacy_db, &Connection::open(&legacy_db).unwrap()).unwrap();

        let repaired = BotStore::open_in_state_dir(&legacy_dir).unwrap();
        assert_eq!(bot_table_columns(&repaired), bot_table_columns(&fresh));

        let (applied, bot_kept, stale_reason_readable): (Vec<(String, String)>, i64, i64) =
            repaired
                .sqlite()
                .write(|conn| {
                    let mut stmt = conn.prepare(
                        "SELECT name, checksum FROM schema_migrations
                     WHERE namespace = 'bots' ORDER BY version",
                    )?;
                    let applied = stmt
                        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                        .collect::<Result<_, _>>()?;
                    let kept = conn.query_row("SELECT count(*) FROM bot_bots", [], |r| r.get(0))?;
                    let stale = conn.query_row(
                        "SELECT count(stale_reason) FROM bot_decision_cards",
                        [],
                        |r| r.get(0),
                    )?;
                    Ok((applied, kept, stale))
                })
                .unwrap();
        let planned: Vec<(String, String)> = BOTS_MIGRATIONS
            .iter()
            .map(|m| (m.name.to_owned(), m.checksum()))
            .collect();
        assert_eq!(applied, planned);
        assert_eq!(bot_kept, 1);
        assert_eq!(stale_reason_readable, 0);
    }

    /// A result from before Sigo captured anything stays, and says that nothing was captured.
    #[test]
    fn upgrade_keeps_results_from_before_evidence_was_captured() {
        const BEFORE_EVIDENCE: SchemaPlan = SchemaPlan {
            namespace: "bots",
            migrations: BOTS_MIGRATIONS.split_at(6).0,
        };
        let dir = std::env::temp_dir().join(format!("sigo-bots-evidence-{}", Uuid::new_v4()));
        sigo_store::ensure_private_dir(&dir).unwrap();
        let path = dir.join(BOTS_SQLITE_FILE);
        let old = SqliteStore::open(path, Some(&BEFORE_EVIDENCE), StoreConfig::default()).unwrap();
        old.write(|conn| {
            conn.execute_batch(
                r#"INSERT INTO bot_bots (id, environment_id, name, preset, avatar_seed,
                    avatar_tone, responsibility, runtime, agent_driver, status, created_at,
                    updated_at, last_activity_at, last_message_preview, soul_updated_at,
                    soul_updated_by, memory_updated_at, memory_updated_by)
                 VALUES ('bot_old', 'env', 'Old', 'custom', 1, 1, '', 'local', 'pi', 'active',
                    1, 1, 1, '', 1, 'user', 1, 'user');
                 INSERT INTO bot_task_work VALUES ('t1', 'bot_old', 1, 1);
                 INSERT INTO bot_attempts (id, task_id, position, terminal, origin,
                    requirements_version, status, ending, created_at, started_at, ended_at)
                 VALUES ('a1', 't1', 0, '{"bot":"a1"}', '"dispatched"', 1, 'ended',
                    '{"delivered":"e1"}', 1, 2, 3);
                 INSERT INTO bot_delivery_evidence VALUES ('e1', 'a1', 'Fixed it', 3);
                 INSERT INTO bot_delivery_revisions VALUES ('t1', 1, 'a1', '"open"', 4);"#,
            )?;
            Ok(())
        })
        .unwrap();
        old.close();

        let upgraded = BotStore::open_in_state_dir(&dir).unwrap();
        let attempt = crate::AttemptId::new("a1");
        let evidence = upgraded
            .sqlite()
            .read(|conn| Ok(crate::attempts::Attempts::evidence_in(conn, &attempt).unwrap()))
            .unwrap()
            .unwrap();
        assert_eq!(evidence.summary, "Fixed it");
        assert_eq!(
            evidence.changes,
            crate::evidence::Changes::NotCaptured {
                why: "This was reported before Sigo captured changes.".to_owned()
            }
        );
        assert_eq!(evidence.checks, []);
        upgraded.close();
        let _ = fs::remove_dir_all(&dir);
    }

    /// An agent that was being started when Sigo was upgraded has its place, and a running one counts.
    #[test]
    fn upgrade_keeps_unfinished_attempts() {
        const BEFORE_LIMITS: SchemaPlan = SchemaPlan {
            namespace: "bots",
            migrations: BOTS_MIGRATIONS.split_at(8).0,
        };
        let dir = std::env::temp_dir().join(format!("sigo-bots-limits-{}", Uuid::new_v4()));
        sigo_store::ensure_private_dir(&dir).unwrap();
        let path = dir.join(BOTS_SQLITE_FILE);
        let old = SqliteStore::open(path, Some(&BEFORE_LIMITS), StoreConfig::default()).unwrap();
        old.write(|conn| {
            conn.execute_batch(
                r#"INSERT INTO bot_bots (id, environment_id, name, preset, avatar_seed,
                    avatar_tone, responsibility, runtime, agent_driver, status, created_at,
                    updated_at, last_activity_at, last_message_preview, soul_updated_at,
                    soul_updated_by, memory_updated_at, memory_updated_by, guardrails_json)
                 VALUES ('bot_old', 'env', 'Old', 'custom', 1, 1, '', 'local', 'pi', 'active',
                    1, 1, 1, '', 1, 'user', 1, 'user',
                    '[{"id":"max_run_duration","label":"Time","description":"","enabled":true,
                       "nonDelegable":true,"maxDurationMs":7200000},
                      {"id":"mine","label":"Mine","description":"","enabled":true,
                       "nonDelegable":true,"pattern":"deploy"}]');
                 INSERT INTO bot_task_work VALUES ('t1', 'bot_old', 1, 1), ('t2', 'bot_old', 1, 1);
                 INSERT INTO bot_attempts (id, task_id, position, terminal, origin,
                    requirements_version, status, created_at, started_at)
                 VALUES ('a1', 't1', 0, '{"bot":"a1"}', '"dispatched"', 1, 'running', 1, 2),
                    ('a2', 't2', 0, '{"bot":"a2"}', '"dispatched"', 1, 'queued', 1, NULL);
                 INSERT INTO bot_attempt_launches (attempt_id, core_id, directory)
                 VALUES ('a1', 'core', '/a'), ('a2', 'core', '/b');"#,
            )?;
            Ok(())
        })
        .unwrap();
        old.close();

        let upgraded = BotStore::open_in_state_dir(&dir).unwrap();
        let rows: Vec<(bool, Option<i64>, i64)> = upgraded
            .sqlite()
            .read(|conn| {
                let mut rows = conn.prepare(
                    "SELECT placed, limit_resets_at, limit_waited_ms FROM bot_attempts ORDER BY id",
                )?;
                let rows = rows.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
                Ok(rows.collect::<Result<_, _>>()?)
            })
            .unwrap();
        assert_eq!(rows, [(true, None, 0), (true, None, 0)]);
        // The time limit that was stored with the Bot is gone, and the owner's own rule stays.
        let rules = upgraded.get_bot("bot_old").unwrap().unwrap().guardrails;
        let ids: Vec<_> = rules.iter().map(|rule| rule.id.as_str()).collect();
        assert_eq!(ids, ["mine"]);
        upgraded.close();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_bot_from_before_attempts_takes_on_a_local_task() {
        const BEFORE_ATTEMPTS: SchemaPlan = SchemaPlan {
            namespace: "bots",
            migrations: BOTS_MIGRATIONS.split_at(5).0,
        };
        let dir = std::env::temp_dir().join(format!("sigo-bots-attempts-{}", Uuid::new_v4()));
        sigo_store::ensure_private_dir(&dir).unwrap();
        let path = dir.join(BOTS_SQLITE_FILE);
        let old = SqliteStore::open(path, Some(&BEFORE_ATTEMPTS), StoreConfig::default()).unwrap();
        old.write(|conn| {
            conn.execute(
                "INSERT INTO bot_bots (id, environment_id, name, preset, avatar_seed,
                    avatar_tone, responsibility, runtime, agent_driver, status, created_at,
                    updated_at, last_activity_at, last_message_preview, soul_updated_at,
                    soul_updated_by, memory_updated_at, memory_updated_by)
                 VALUES ('bot_old', 'env', 'Old', 'custom', 1, 1, '', 'local', 'pi', 'active',
                    1, 1, 1, '', 1, 'user', 1, 'user')",
                [],
            )?;
            Ok(())
        })
        .unwrap();
        old.close();

        let upgraded = BotStore::open_in_state_dir(&dir).unwrap();
        let work = LocalTaskWork::open(upgraded.sqlite(), Arc::new(SystemClock))
            .unwrap()
            .unwrap();
        let (bot, task): (BotId, TaskId) = ("bot_old".parse().unwrap(), "t1".parse().unwrap());
        let new = NewLocalTask {
            id: task.clone(),
            title: TaskTitle::try_from("Fix the login page").unwrap(),
            description: TaskDescription::try_from("").unwrap(),
            created_by: TaskAuthor::Person,
        };
        let tasks = work.tasks;
        work.attempts
            .take_on(&bot, &task, move |conn, now| {
                Ok(tasks.create(conn, &new, now)?)
            })
            .unwrap();
        assert_eq!(work.attempts.read(&task).unwrap().1, []);
        upgraded.close();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn upgrade_taints_existing_connector_turns_and_their_checkpoints() {
        const BEFORE_CONTEXT_TAINT: SchemaPlan = SchemaPlan {
            namespace: "bots",
            migrations: BOTS_MIGRATIONS.split_at(4).0,
        };
        let dir = std::env::temp_dir().join(format!("sigo-bots-taint-{}", Uuid::new_v4()));
        sigo_store::ensure_private_dir(&dir).unwrap();
        let path = dir.join(BOTS_SQLITE_FILE);
        let old =
            SqliteStore::open(path, Some(&BEFORE_CONTEXT_TAINT), StoreConfig::default()).unwrap();
        old.write(|conn| {
            for (bot, tool) in [
                ("used", "linear_list_issues"),
                ("unused", "bot_create_task"),
            ] {
                conn.execute(
                    "INSERT INTO bot_bots (id, environment_id, name, preset, avatar_seed,
                        avatar_tone, responsibility, runtime, agent_driver, status, created_at,
                        updated_at, last_activity_at, last_message_preview, soul_updated_at,
                        soul_updated_by, memory_updated_at, memory_updated_by)
                     VALUES (?1, 'env', ?1, 'custom', 1, 1, '', 'local', 'pi', 'active',
                        1, 1, 1, '', 1, 'user', 1, 'user')",
                    [bot],
                )?;
                conn.execute(
                    "INSERT INTO bot_turns (id, bot_id, operation_id, kind, status, tainted,
                        started_at, finished_at, updated_at)
                     VALUES (?1, ?1, ?1, 'user', 'done', 0, 1, 2, 2)",
                    [bot],
                )?;
                conn.execute(
                    "INSERT INTO bot_tool_idempotency (bot_id, pi_tool_call_id, turn_id, tool_name,
                        effect_class, args_json, args_hash, status, updated_at)
                     VALUES (?1, 'call', ?1, ?2, 'read', '{}', '', 'committed', 1)",
                    [bot, tool],
                )?;
                conn.execute(
                    "INSERT INTO bot_compaction_mirror (bot_id, compaction_epoch, summary,
                        constraints_json, compacted_through_seq, tainted, updated_at)
                     VALUES (?1, 1, 's', '[]', 1, 0, 1)",
                    [bot],
                )?;
            }
            Ok(())
        })
        .unwrap();
        old.close();

        let upgraded = BotStore::open_in_state_dir(&dir).unwrap();
        let tainted: Vec<(String, i64, i64)> = upgraded
            .sqlite()
            .read(|conn| {
                let mut stmt = conn.prepare(
                    "SELECT t.bot_id, t.tainted, m.tainted FROM bot_turns t
                     JOIN bot_compaction_mirror m ON m.bot_id = t.bot_id ORDER BY t.bot_id",
                )?;
                let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
                Ok(rows.collect::<Result<_, _>>()?)
            })
            .unwrap();
        assert_eq!(
            tainted,
            [("unused".to_owned(), 0, 0), ("used".to_owned(), 1, 1)]
        );
        upgraded.close();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn bot_store_enforces_wal_explicit_cache_size_and_query_only_readers() {
        let dir = std::env::temp_dir().join(format!("sigo-runtime-store-{}", Uuid::new_v4()));
        let store = BotStore::open_in_state_dir(&dir).unwrap();

        let (writer_mode, writer_cache): (String, i32) = store
            .sqlite()
            .write(|conn| {
                let mode: String = conn.query_row("PRAGMA journal_mode", [], |r| r.get(0))?;
                let cache: i32 = conn.query_row("PRAGMA cache_size", [], |r| r.get(0))?;
                Ok((mode, cache))
            })
            .unwrap();
        assert_eq!(writer_mode.to_ascii_lowercase(), "wal");
        assert_eq!(writer_cache, -2048);

        let (reader_qo, reader_cache): (i32, i32) = store
            .sqlite()
            .read(|conn| {
                let qo: i32 = conn.query_row("PRAGMA query_only", [], |r| r.get(0))?;
                let cache: i32 = conn.query_row("PRAGMA cache_size", [], |r| r.get(0))?;
                Ok((qo, cache))
            })
            .unwrap();
        assert_eq!(reader_qo, 1);
        assert_eq!(reader_cache, -1024);

        let write_on_reader = store.sqlite().read(|conn| {
            conn.execute("DELETE FROM bot_bots", [])?;
            Ok(())
        });
        assert!(write_on_reader.is_err());

        store.close();
        let _ = fs::remove_dir_all(&dir);
    }
}
