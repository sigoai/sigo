//! Zero-boot `BotPushSource` reading Bot DecisionCards, Routine hit outputs, and Task Live
//! Activity counts directly from `<state_dir>/bots.sqlite` in `query_only` mode (ADR-0068,
//! ADR-0072, SIGO-867).
//!
//! Guarantees:
//! - Never creates `bots.sqlite` and never spawns `sigo-runtime` when idle.
//! - Honors per-Bot `notifications_muted` (`routine_bot_preferences`) and Routine cooldown
//!   (`push_suppressed_reason IS NULL`).
//! - Maps all 4 Bot push categories (`guardrail`, `delivery`, `error`, `question`) and Routine
//!   hit notifications into `BotPushAlert` and aggregates running/waiting counts for iOS Live
//!   Activity.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, params};
use serde_json::Value;
use sigo_store::open_query_only_existing;

use crate::notifications::BotPushAlert;
use crate::notifications::BotPushSource;
use crate::notifications::crypto::{BotPushCategory, BotPushOption, PUSH_TTL_SECONDS};
use crate::notifications::transport::BotLiveActivitySummary;
use crate::relay_link::read_environment_snapshot;

const BOTS_SQLITE_FILE: &str = "bots.sqlite";
const MAX_RETAINED_ROUTINE_ALERTS: i64 = 100;

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().min(u128::from(u64::MAX)) as u64)
        .unwrap_or(0)
}

fn table_exists(conn: &Connection, name: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1",
        params![name],
        |_| Ok(true),
    )
    .unwrap_or(false)
}

fn parse_push_category(kind: &str) -> Option<BotPushCategory> {
    match kind {
        "guardrail" => Some(BotPushCategory::Guardrail),
        "delivery" => Some(BotPushCategory::Delivery),
        "error" => Some(BotPushCategory::Error),
        "question" => Some(BotPushCategory::Question),
        _ => None,
    }
}

fn format_card_subtitle(
    category: BotPushCategory,
    payload: &Value,
    task_number: Option<u64>,
) -> String {
    let title = payload
        .get("title")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or("Bot decision");
    let prefix = match task_number {
        Some(num) => format!("#{num} "),
        None => String::new(),
    };
    let suffix = match category {
        BotPushCategory::Guardrail => "Guardrail",
        BotPushCategory::Delivery => "delivery",
        BotPushCategory::Error => "failed",
        BotPushCategory::Question => "question",
    };
    format!("{prefix}{title} · {suffix}")
}

fn format_card_tail(category: BotPushCategory, payload: &Value) -> Vec<String> {
    match category {
        BotPushCategory::Guardrail => {
            let lead = payload
                .get("detail")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .or_else(|| payload.get("ruleLabel").and_then(Value::as_str))
                .unwrap_or("Approval required.")
                .to_owned();
            vec![lead, "Open Sigo to review, then approve.".to_owned()]
        }
        BotPushCategory::Delivery => {
            let first = payload
                .get("summary")
                .and_then(Value::as_array)
                .and_then(|arr| arr.first())
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty());
            match first {
                Some(line) => vec![format!("{line} Ready for your review.")],
                None => vec!["Ready for your review.".to_owned()],
            }
        }
        BotPushCategory::Error => {
            let summary = payload
                .get("summary")
                .and_then(Value::as_str)
                .unwrap_or("Bot turn failed.")
                .to_owned();
            vec![summary]
        }
        BotPushCategory::Question => {
            let prompt = payload
                .get("prompt")
                .and_then(Value::as_str)
                .unwrap_or("Bot asked a question.")
                .to_owned();
            vec![prompt]
        }
    }
}

fn extract_question_options(category: BotPushCategory, payload: &Value) -> Vec<BotPushOption> {
    if category != BotPushCategory::Question {
        return Vec::new();
    }
    let Some(arr) = payload.get("options").and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter(|item| item.get("typed").and_then(Value::as_bool) != Some(true))
        .take(3)
        .filter_map(|item| {
            let key = item.get("key")?.as_str()?.to_owned();
            let label = item.get("label")?.as_str()?.to_owned();
            Some(BotPushOption { key, label })
        })
        .collect()
}

struct BotRow {
    name: String,
    status: String,
}

fn load_bots_map(conn: &Connection) -> HashMap<String, BotRow> {
    if !table_exists(conn, "bot_bots") {
        return HashMap::new();
    }
    let Ok(mut stmt) = conn.prepare("SELECT id, name, status FROM bot_bots") else {
        return HashMap::new();
    };
    let Ok(rows) = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            BotRow {
                name: row.get(1)?,
                status: row.get(2)?,
            },
        ))
    }) else {
        return HashMap::new();
    };
    rows.filter_map(Result::ok).collect()
}

fn load_muted_bots(conn: &Connection) -> HashSet<String> {
    if !table_exists(conn, "routine_bot_preferences") {
        return HashSet::new();
    }
    let Ok(mut stmt) =
        conn.prepare("SELECT bot_id FROM routine_bot_preferences WHERE notifications_muted = 1")
    else {
        return HashSet::new();
    };
    let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(0)) else {
        return HashSet::new();
    };
    rows.filter_map(Result::ok).collect()
}

/// Read-only SQLite `BotPushSource` that inspects `bots.sqlite` without ever waking `sigo-runtime`.
#[derive(Debug, Clone)]
pub struct SqliteBotPushSource {
    state_dir: PathBuf,
    fallback_environment_id: String,
}

impl SqliteBotPushSource {
    pub fn new(state_dir: PathBuf, fallback_environment_id: String) -> Self {
        Self {
            state_dir,
            fallback_environment_id,
        }
    }

    fn environment_id(&self) -> String {
        read_environment_snapshot(&self.state_dir)
            .ok()
            .flatten()
            .map(|s| s.environment_id)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| self.fallback_environment_id.clone())
    }

    fn open_readonly(&self) -> Option<Connection> {
        let db_path = self.state_dir.join(BOTS_SQLITE_FILE);
        if !db_path.exists() {
            return None;
        }
        open_query_only_existing(&db_path, -1024, Duration::from_millis(500)).ok()
    }
}

impl BotPushSource for SqliteBotPushSource {
    fn list_alerts(&self) -> Vec<BotPushAlert> {
        let Some(conn) = self.open_readonly() else {
            return Vec::new();
        };
        let bots = load_bots_map(&conn);
        if bots.is_empty() {
            return Vec::new();
        }
        let muted = load_muted_bots(&conn);
        let env_id = self.environment_id();
        let mut alerts = Vec::new();

        // 1. DecisionCard alerts across all 4 pushable categories.
        if table_exists(&conn, "bot_decision_cards")
            && let Ok(mut stmt) = conn.prepare(
                "SELECT id, scope_id, kind, status, version, payload_json, created_at
                 FROM bot_decision_cards
                 WHERE kind IN ('guardrail', 'delivery', 'error', 'question')
                 ORDER BY created_at ASC",
            )
            && let Ok(rows) = stmt.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, i64>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, i64>(6)?,
                ))
            })
        {
            for row in rows.filter_map(Result::ok) {
                let (card_id, bot_id, kind, status, version, payload_json, created_at) = row;
                let Some(bot) = bots.get(&bot_id) else {
                    continue;
                };
                let Some(category) = parse_push_category(&kind) else {
                    continue;
                };
                let payload =
                    serde_json::from_str::<Value>(&payload_json).unwrap_or_else(|_| Value::Null);
                let task_id = payload
                    .get("taskId")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                let task_number = payload.get("taskNumber").and_then(Value::as_u64);
                let options = extract_question_options(category, &payload);
                let is_muted = muted.contains(&bot_id);
                alerts.push(BotPushAlert {
                    key: format!("bot:{env_id}:{bot_id}:{card_id}"),
                    category,
                    environment_id: env_id.clone(),
                    bot_id: bot_id.clone(),
                    bot_name: bot.name.clone(),
                    card_id,
                    card_version: version.max(1) as u64,
                    task_id,
                    task_number,
                    title: bot.name.clone(),
                    message: format_card_subtitle(category, &payload, task_number),
                    tail: format_card_tail(category, &payload),
                    options,
                    created_at: created_at.max(0) as u64,
                    resolved: is_muted || status != "pending",
                });
            }
        }

        // 2. Non-suppressed Routine hit outputs within the push TTL window.
        if table_exists(&conn, "routine_outputs")
            && table_exists(&conn, "routine_routines")
            && let Ok(mut stmt) = conn.prepare(
                "SELECT o.id, o.routine_id, o.bot_id, o.turn_id, r.name,
                        o.trigger_summary, o.output_text, o.created_at
                 FROM routine_outputs o
                 INNER JOIN routine_routines r ON r.id = o.routine_id
                 WHERE o.push_suppressed_reason IS NULL
                   AND o.created_at >= ?1
                 ORDER BY o.created_at DESC
                 LIMIT ?2",
            )
        {
            let cutoff = now_unix_ms().saturating_sub(PUSH_TTL_SECONDS * 1000) as i64;
            if let Ok(rows) = stmt.query_map(params![cutoff, MAX_RETAINED_ROUTINE_ALERTS], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, i64>(7)?,
                ))
            }) {
                for row in rows.filter_map(Result::ok) {
                    let (
                        output_id,
                        routine_id,
                        bot_id,
                        turn_id,
                        routine_name,
                        trigger_summary,
                        output_text,
                        created_at,
                    ) = row;
                    let Some(bot) = bots.get(&bot_id) else {
                        continue;
                    };
                    let token = turn_id
                        .as_deref()
                        .filter(|s| !s.is_empty())
                        .unwrap_or(&output_id);
                    let card_id = format!("routine:{routine_id}:{token}");
                    let trimmed = output_text.trim();
                    let tail_line = if trimmed.is_empty() {
                        "Routine completed.".to_owned()
                    } else {
                        trimmed.to_owned()
                    };
                    let resolved = muted.contains(&bot_id) || bot.status == "paused";
                    alerts.push(BotPushAlert {
                        key: format!("bot:{env_id}:{bot_id}:{card_id}"),
                        category: BotPushCategory::Delivery,
                        environment_id: env_id.clone(),
                        bot_id,
                        bot_name: bot.name.clone(),
                        card_id,
                        card_version: 1,
                        task_id: None,
                        task_number: None,
                        title: bot.name.clone(),
                        message: format!("{routine_name} · {trigger_summary}"),
                        tail: vec![tail_line],
                        options: Vec::new(),
                        created_at: created_at.max(0) as u64,
                        resolved,
                    });
                }
            }
        }

        alerts
    }

    fn live_activity(&self) -> BotLiveActivitySummary {
        let Some(conn) = self.open_readonly() else {
            return BotLiveActivitySummary::default();
        };
        let bots = load_bots_map(&conn);
        if bots.is_empty() {
            return BotLiveActivitySummary::default();
        }
        let muted = load_muted_bots(&conn);

        let mut running = 0u32;
        let mut waiting = 0u32;
        let mut latest_since: Option<u64> = None;
        let mut front_title: Option<String> = None;
        let mut front_message: Option<String> = None;
        let mut needs_you_task_ids: HashSet<String> = HashSet::new();

        if table_exists(&conn, "bot_tasks")
            && let Ok(mut stmt) =
                conn.prepare("SELECT id, bot_id, number, title, status, updated_at FROM bot_tasks")
            && let Ok(rows) = stmt.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, i64>(5)?,
                ))
            })
        {
            for (task_id, bot_id, number, title, status, updated_at) in rows.filter_map(Result::ok)
            {
                let Some(bot) = bots.get(&bot_id) else {
                    continue;
                };
                if status == "in_progress" || status == "waiting" {
                    running = running.saturating_add(1);
                } else if status == "needs_you" {
                    waiting = waiting.saturating_add(1);
                    needs_you_task_ids.insert(task_id);
                    let ts = updated_at.max(0) as u64;
                    if latest_since.is_none_or(|prev| ts > prev) {
                        latest_since = Some(ts);
                        front_title = Some(bot.name.clone());
                        front_message = Some(format!("#{number} {title}"));
                    }
                }
            }
        }

        // Also surface pending non-muted DecisionCards that are not already represented by a
        // `needs_you` task so standalone guardrail/question/error cards drive Live Activity too.
        if table_exists(&conn, "bot_decision_cards")
            && let Ok(mut stmt) = conn.prepare(
                "SELECT scope_id, kind, payload_json, created_at
                 FROM bot_decision_cards
                 WHERE status = 'pending'
                   AND kind IN ('guardrail', 'delivery', 'error', 'question')",
            )
            && let Ok(rows) = stmt.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            })
        {
            for (bot_id, kind, payload_json, created_at) in rows.filter_map(Result::ok) {
                if muted.contains(&bot_id) {
                    continue;
                }
                let Some(bot) = bots.get(&bot_id) else {
                    continue;
                };
                let Some(category) = parse_push_category(&kind) else {
                    continue;
                };
                let payload =
                    serde_json::from_str::<Value>(&payload_json).unwrap_or_else(|_| Value::Null);
                if let Some(tid) = payload.get("taskId").and_then(Value::as_str)
                    && needs_you_task_ids.contains(tid)
                {
                    continue;
                }
                waiting = waiting.saturating_add(1);
                let ts = created_at.max(0) as u64;
                if latest_since.is_none_or(|prev| ts > prev) {
                    let task_number = payload.get("taskNumber").and_then(Value::as_u64);
                    latest_since = Some(ts);
                    front_title = Some(bot.name.clone());
                    front_message = Some(format_card_subtitle(category, &payload, task_number));
                }
            }
        }

        BotLiveActivitySummary {
            running,
            waiting,
            front_title,
            front_message,
            front_since: latest_since,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use uuid::Uuid;

    use super::*;

    fn temp_dir(prefix: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("{prefix}-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn missing_bots_sqlite_returns_empty_and_never_creates_file() {
        let dir = temp_dir("sigo-bot-push-empty");
        let source = SqliteBotPushSource::new(dir.clone(), "env-1".to_owned());
        assert!(source.list_alerts().is_empty());
        assert_eq!(source.live_activity(), BotLiveActivitySummary::default());
        assert!(!dir.join(BOTS_SQLITE_FILE).exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn reads_decision_cards_routine_hits_mute_and_live_activity_query_only() {
        let dir = temp_dir("sigo-bot-push-full");
        let db = dir.join(BOTS_SQLITE_FILE);
        let conn = Connection::open(&db).unwrap();
        let now = now_unix_ms() as i64;
        conn.execute_batch(
            "CREATE TABLE bot_bots (id TEXT PRIMARY KEY, name TEXT NOT NULL, status TEXT NOT NULL);
             CREATE TABLE bot_tasks (
                 id TEXT PRIMARY KEY,
                 bot_id TEXT NOT NULL,
                 number INTEGER NOT NULL,
                 title TEXT NOT NULL,
                 status TEXT NOT NULL,
                 updated_at INTEGER NOT NULL
             );
             CREATE TABLE bot_decision_cards (
                 id TEXT PRIMARY KEY,
                 scope_id TEXT NOT NULL,
                 kind TEXT NOT NULL,
                 status TEXT NOT NULL,
                 version INTEGER NOT NULL,
                 payload_json TEXT NOT NULL,
                 created_at INTEGER NOT NULL
             );
             CREATE TABLE routine_routines (
                 id TEXT PRIMARY KEY,
                 bot_id TEXT NOT NULL,
                 name TEXT NOT NULL
             );
             CREATE TABLE routine_outputs (
                 id TEXT PRIMARY KEY,
                 routine_id TEXT NOT NULL,
                 bot_id TEXT NOT NULL,
                 turn_id TEXT,
                 trigger_summary TEXT NOT NULL,
                 output_text TEXT NOT NULL,
                 push_suppressed_reason TEXT,
                 created_at INTEGER NOT NULL
             );
             CREATE TABLE routine_bot_preferences (
                 bot_id TEXT PRIMARY KEY,
                 notifications_muted INTEGER NOT NULL DEFAULT 0
             );",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO bot_bots VALUES ('bot_1', 'Iris', 'active'), ('bot_2', 'MutedBot', 'active')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO routine_bot_preferences VALUES ('bot_2', 1)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO bot_tasks VALUES
             ('t1', 'bot_1', 1, 'Run tests', 'in_progress', ?1),
             ('t2', 'bot_1', 2, 'Approve deploy', 'needs_you', ?2)",
            params![now - 1000, now],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO bot_decision_cards VALUES
             ('c1', 'bot_1', 'guardrail', 'pending', 1, ?1, ?2),
             ('c2', 'bot_2', 'question', 'pending', 1, ?3, ?2)",
            params![
                r#"{"title":"Merge main","taskId":"t2","taskNumber":2,"ruleLabel":"No unapproved merge"}"#,
                now,
                r#"{"title":"Pick branch","prompt":"Which branch?","options":[{"key":"a","label":"main"}]}"#,
            ],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO routine_routines VALUES ('rtn_1', 'bot_1', 'Sentry Watch')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO routine_outputs VALUES
             ('ro_1', 'rtn_1', 'bot_1', 'turn_1', 'Webhook hit', 'Found PAY-404', NULL, ?1),
             ('ro_2', 'rtn_1', 'bot_1', 'turn_2', 'Cooldown hit', 'Suppressed', 'cooldown', ?1)",
            params![now],
        )
        .unwrap();
        drop(conn);

        let source = SqliteBotPushSource::new(dir.clone(), "env-test".to_owned());
        let alerts = source.list_alerts();
        assert_eq!(alerts.len(), 3);

        let guardrail = alerts.iter().find(|a| a.card_id == "c1").unwrap();
        assert_eq!(guardrail.category, BotPushCategory::Guardrail);
        assert!(!guardrail.resolved);
        assert_eq!(guardrail.message, "#2 Merge main · Guardrail");

        let muted_q = alerts.iter().find(|a| a.card_id == "c2").unwrap();
        assert!(muted_q.resolved);
        assert_eq!(muted_q.options.len(), 1);

        let routine = alerts
            .iter()
            .find(|a| a.card_id == "routine:rtn_1:turn_1")
            .unwrap();
        assert_eq!(routine.category, BotPushCategory::Delivery);
        assert!(!routine.resolved);
        assert_eq!(routine.message, "Sentry Watch · Webhook hit");
        assert_eq!(routine.tail, vec!["Found PAY-404"]);

        let la = source.live_activity();
        assert_eq!(la.running, 1);
        assert_eq!(la.waiting, 1); // t2 + c1 share taskId t2 so no double count; c2 is muted
        assert_eq!(la.front_title.as_deref(), Some("Iris"));
        assert_eq!(la.front_message.as_deref(), Some("#2 Approve deploy"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn omits_typed_question_options_from_lock_screen_push_buttons() {
        let payload = serde_json::json!({
            "options": [
                { "key": "1", "label": "Yes" },
                { "key": "2", "label": "Other reply…", "typed": true },
                { "key": "3", "label": "Always" },
                { "key": "4", "label": "Never" }
            ]
        });
        let options = extract_question_options(BotPushCategory::Question, &payload);
        let keys: Vec<&str> = options.iter().map(|o| o.key.as_str()).collect();
        assert_eq!(keys, vec!["1", "3", "4"]);
    }
}
