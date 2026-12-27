//! Environment-side Inbox marks store (`inbox.sqlite` / `inbox_marks`) and zero-poll
//! Remind-later reconciliation loop (ADR-0014, ADR-0068, ADR-0072, ADR-0082).
//!
//! Stores Read state for `Needs you` / `Error`, Remind later (`snooze`), and Mute in SQLite via
//! `sigo-store::SqliteStore` (WAL, single writer thread, `query_only` reader pool, explicit
//! `cache_size`). Wakes ONLY on projection changes, mark writes, or the exact earliest pending
//! Remind-later deadline via `tokio::time::sleep_until` — zero periodic polling when idle.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio_util::sync::CancellationToken;

use rusqlite::{OptionalExtension, params};
use sigo_host_state::DegradedCode;
use sigo_store::{Migration, SchemaPlan, SqliteStore, StoreConfig, StoreError};
use sigo_types::error::DomainError;
use sigo_types::id::{CoreId, TerminalId};
use tokio::sync::{Mutex, Notify, OwnedMutexGuard, watch};

use crate::config::{Config, INBOX_DB_FILE, InboxEvent};
use crate::error::InboxError;
use crate::inbox::{
    AgentState, InboxEntry, InboxGroup, InboxMark, InboxResolution, ProjectedInbox, TerminalInbox,
    TerminalReference,
};
use crate::projection::AgentProjectionManager;
use sigo_host_state::SupervisionRegistry;

/// Supervision module name reported in `HelloResponse.degraded` if `inbox.sqlite` is corrupt.
pub const INBOX_MARKS_MODULE: &str = "inbox_marks";

/// Default "Remind in 1 hour" snooze duration in milliseconds.
pub const DEFAULT_SNOOZE_MS: u64 = 60 * 60 * 1000;

const INBOX_MARKS_MIGRATIONS: &[Migration] = &[Migration {
    version: 1,
    name: "create_inbox_marks",
    sql: "CREATE TABLE IF NOT EXISTS inbox_marks (
            core_id TEXT NOT NULL,
            address TEXT NOT NULL,
            kind TEXT NOT NULL CHECK (kind IN ('read', 'snooze', 'mute')),
            created_at INTEGER,
            turn INTEGER,
            state TEXT,
            since INTEGER,
            until INTEGER,
            fired INTEGER NOT NULL DEFAULT 0,
            marked_at INTEGER NOT NULL,
            PRIMARY KEY (core_id, address, kind)
          );",
}];

pub const INBOX_MARKS_SCHEMA: SchemaPlan = SchemaPlan {
    namespace: "inbox_marks",
    migrations: INBOX_MARKS_MIGRATIONS,
};

/// Entry identity keying Read and Remind-later marks: `(terminal, created_at, turn, state, since)`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxEntryIdentity {
    pub reference: TerminalReference,
    pub created_at: Option<u64>,
    pub turn: u64,
    pub state: Option<AgentState>,
    pub since: Option<u64>,
}

impl InboxEntryIdentity {
    pub fn from_entry(entry: &InboxEntry) -> Self {
        Self {
            reference: entry.reference.clone(),
            created_at: entry.created_at,
            turn: entry.turn,
            state: entry.state,
            since: entry.since,
        }
    }
}

/// Persisted Environment-side mark actions stored in `inbox_marks`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PersistedMarkAction {
    Read,
    Unread,
    Snooze,
    Unsnooze,
    Mute,
    Unmute,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MarkKind {
    Read,
    Snooze,
    Mute,
}

impl MarkKind {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::Snooze => "snooze",
            Self::Mute => "mute",
        }
    }

    fn parse(raw: &str) -> Option<Self> {
        match raw {
            "read" => Some(Self::Read),
            "snooze" => Some(Self::Snooze),
            "mute" => Some(Self::Mute),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct MarkRow {
    core_id: CoreId,
    address: TerminalId,
    kind: MarkKind,
    created_at: Option<u64>,
    turn: Option<u64>,
    state: Option<AgentState>,
    since: Option<u64>,
    until: Option<u64>,
    fired: bool,
}

impl MarkRow {
    fn same_identity(&self, entry: &InboxEntry) -> bool {
        self.created_at == entry.created_at
            && self.turn == Some(entry.turn)
            && self.state == entry.state
            && self.since == entry.since
    }
}

fn state_to_str(state: AgentState) -> &'static str {
    match state {
        AgentState::Idle => "idle",
        AgentState::Working => "working",
        AgentState::Done => "done",
        AgentState::Blocked => "blocked",
        AgentState::Error => "error",
    }
}

fn str_to_state(raw: &str) -> Option<AgentState> {
    match raw {
        "idle" => Some(AgentState::Idle),
        "working" => Some(AgentState::Working),
        "done" => Some(AgentState::Done),
        "blocked" => Some(AgentState::Blocked),
        "error" => Some(AgentState::Error),
        _ => None,
    }
}

fn to_sql_opt_u64(val: Option<u64>) -> Option<i64> {
    val.map(to_sql_u64)
}

/// SQLite stores integers as `i64`; timestamps beyond `i64::MAX` saturate.
fn to_sql_u64(val: u64) -> i64 {
    i64::try_from(val).unwrap_or(i64::MAX)
}

fn from_sql_opt_u64(val: Option<i64>) -> Option<u64> {
    val.and_then(|v| u64::try_from(v).ok())
}

/// Parses optional `SIGO_INBOX_SNOOZE_MS` environment variable (positive integer milliseconds).
pub fn snooze_ms_from_env() -> u64 {
    std::env::var("SIGO_INBOX_SNOOZE_MS")
        .ok()
        .and_then(|raw| raw.trim().parse::<u64>().ok())
        .filter(|&ms| ms > 0)
        .unwrap_or(DEFAULT_SNOOZE_MS)
}

struct StoreState {
    store: Option<SqliteStore>,
    rows_cache: Option<Vec<MarkRow>>,
}

struct InboxMarksInner {
    config: Config,
    db_path: PathBuf,
    environment_id: sigo_types::id::EnvironmentId,
    snooze_ms: u64,
    supervision: SupervisionRegistry,
    state: Arc<Mutex<StoreState>>,
    version_tx: watch::Sender<u64>,
    loop_wake: Notify,
}

/// Environment-side Inbox marks store (read, snooze, mute) with in-memory decoration cache and
/// zero-poll Remind-later reconciliation loop.
#[derive(Clone)]
pub struct InboxMarksStore {
    inner: Arc<InboxMarksInner>,
}

impl InboxMarksStore {
    /// Creates a new marks store rooted at `<state_dir>/inbox.sqlite`.
    ///
    /// Lazily avoids creating `inbox.sqlite` until the first write when absent, keeping
    /// idle daemon memory footprint minimal; if the database already exists on disk, validates and
    /// opens it under per-module supervision so corruption degrades only `inbox_marks`.
    pub fn new(config: Config, supervision: SupervisionRegistry) -> Self {
        Self::with_snooze_ms(config, supervision, DEFAULT_SNOOZE_MS)
    }

    pub fn with_snooze_ms(
        config: Config,
        supervision: SupervisionRegistry,
        snooze_ms: u64,
    ) -> Self {
        let db_path = config.state_dir.join(INBOX_DB_FILE);
        let environment_id = config.environment_id.clone();
        let (version_tx, _) = watch::channel(0u64);
        Self {
            inner: Arc::new(InboxMarksInner {
                config,
                db_path,
                environment_id,
                snooze_ms: snooze_ms.max(1),
                supervision,
                state: Arc::new(Mutex::new(StoreState {
                    store: None,
                    rows_cache: None,
                })),
                version_tx,
                loop_wake: Notify::new(),
            }),
        }
    }

    /// Open an existing database before serving requests. An absent file stays absent until a write.
    pub async fn initialize(&self) {
        if self.inner.db_path.exists() {
            let mut state = self.inner.state.lock().await;
            let _ = self.ensure_open(&mut state).await;
        }
    }

    /// Subscribes to monotonic mark-change version ticks.
    pub fn subscribe(&self) -> watch::Receiver<u64> {
        self.inner.version_tx.subscribe()
    }

    fn now_ms(&self) -> u64 {
        self.inner.config.now_ms()
    }

    async fn ensure_open(&self, guard: &mut StoreState) -> Result<SqliteStore, StoreError> {
        if let Some(ref existing) = guard.store {
            return Ok(existing.clone());
        }
        match SqliteStore::open_async(
            self.inner.db_path.clone(),
            Some(&INBOX_MARKS_SCHEMA),
            StoreConfig::default(),
        )
        .await
        {
            Ok(store) => {
                self.inner.supervision.recover(INBOX_MARKS_MODULE);
                guard.store = Some(store.clone());
                Ok(store)
            }
            Err(err) => {
                let recovery = err.migration_drift().map_or_else(
                    || {
                        format!(
                            "rm '{}' && sigo daemon restart",
                            self.inner.db_path.display()
                        )
                    },
                    sigo_store::MigrationDrift::recovery_action,
                );
                self.inner.supervision.degrade(
                    INBOX_MARKS_MODULE,
                    DegradedCode::StoreDegraded,
                    err.to_string(),
                    recovery,
                );
                Err(err)
            }
        }
    }

    async fn load_rows(&self, guard: &mut StoreState) -> Result<Vec<MarkRow>, StoreError> {
        {
            if let Some(ref cached) = guard.rows_cache {
                return Ok(cached.clone());
            }
            if guard.store.is_none() && !self.inner.db_path.exists() {
                return Ok(Vec::new());
            }
        }
        let store = self.ensure_open(guard).await?;
        let rows = store
            .read_async(|conn| {
                let has_table: Option<i32> = conn
                    .query_row(
                        "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'inbox_marks'",
                        [],
                        |r| r.get(0),
                    )
                    .optional()?;
                if has_table.is_none() {
                    return Ok(Vec::new());
                }
                let mut stmt = conn.prepare(
                    "SELECT core_id, address, kind, created_at, turn, state, since, until, fired
                 FROM inbox_marks",
                )?;
                let mapped = stmt.query_map([], |row| {
                    let core_id = sigo_store::row_id::<CoreId>(row, 0)?;
                    let address = sigo_store::row_id::<TerminalId>(row, 1)?;
                    let kind_str: String = row.get(2)?;
                    let created_at: Option<i64> = row.get(3)?;
                    let turn: Option<i64> = row.get(4)?;
                    let state_str: Option<String> = row.get(5)?;
                    let since: Option<i64> = row.get(6)?;
                    let until: Option<i64> = row.get(7)?;
                    let fired_int: i64 = row.get(8)?;
                    Ok((
                        core_id, address, kind_str, created_at, turn, state_str, since, until,
                        fired_int,
                    ))
                })?;
                let mut out = Vec::new();
                for item in mapped {
                    let (
                        core_id,
                        address,
                        kind_str,
                        created_at,
                        turn,
                        state_str,
                        since,
                        until,
                        fired_int,
                    ) = item?;
                    let Some(kind) = MarkKind::parse(&kind_str) else {
                        continue;
                    };
                    out.push(MarkRow {
                        core_id,
                        address,
                        kind,
                        created_at: from_sql_opt_u64(created_at),
                        turn: from_sql_opt_u64(turn),
                        state: state_str.as_deref().and_then(str_to_state),
                        since: from_sql_opt_u64(since),
                        until: from_sql_opt_u64(until),
                        fired: fired_int != 0,
                    });
                }
                Ok(out)
            })
            .await?;
        guard.rows_cache = Some(rows.clone());
        Ok(rows)
    }

    // A caller can time out after the FIFO accepts a write. Keep exclusive access to
    // the cached rows through commit and publish from the writer even if the reply is lost.
    async fn write_change(
        &self,
        mut state: OwnedMutexGuard<StoreState>,
        operation: impl FnOnce(&mut rusqlite::Connection) -> Result<(), StoreError> + Send + 'static,
    ) -> Result<(), DomainError> {
        let store = self.ensure_open(&mut state).await.map_err(domain_error)?;
        let owner = self.clone();
        store
            .write_async(move |conn| {
                operation(conn)?;
                state.rows_cache = None;
                owner.notify_changed();
                Ok(())
            })
            .await
            .map_err(domain_error)
    }

    fn notify_changed(&self) {
        let next = self.inner.version_tx.borrow().wrapping_add(1);
        let _ = self.inner.version_tx.send(next);
        self.inner.loop_wake.notify_one();
        self.inner.config.publish_event(InboxEvent::MarkChanged);
    }

    /// Records a persisted user mark action (`read`, `unread`, `snooze`, `mute`, `unmute`).
    pub async fn mark(
        &self,
        action: PersistedMarkAction,
        entry: &InboxEntryIdentity,
    ) -> Result<(), DomainError> {
        let guard = Arc::clone(&self.inner.state).lock_owned().await;
        let core_id = entry.reference.core_id.clone();
        let address = entry.reference.address.clone();
        let now = self.now_ms();
        let snooze_ms = self.inner.snooze_ms;
        let created_at = to_sql_opt_u64(entry.created_at);
        let turn = to_sql_opt_u64(Some(entry.turn));
        let state = entry.state.map(|s| state_to_str(s).to_owned());
        let since = to_sql_opt_u64(entry.since);

        self.write_change(guard, move |conn| {
            match action {
                PersistedMarkAction::Unmute => {
                    conn.execute(
                        "DELETE FROM inbox_marks WHERE core_id = ?1 AND address = ?2 AND kind = 'mute'",
                        params![core_id.as_str(), address.as_str()],
                    )?;
                }
                PersistedMarkAction::Unread => {
                    conn.execute(
                        "DELETE FROM inbox_marks WHERE core_id = ?1 AND address = ?2 AND kind = 'read'",
                        params![core_id.as_str(), address.as_str()],
                    )?;
                }
                PersistedMarkAction::Unsnooze => {
                    conn.execute(
                        "DELETE FROM inbox_marks WHERE core_id = ?1 AND address = ?2 AND kind = 'snooze'",
                        params![core_id.as_str(), address.as_str()],
                    )?;
                }
                PersistedMarkAction::Mute => {
                    conn.execute(
                        "INSERT OR REPLACE INTO inbox_marks
                           (core_id, address, kind, created_at, turn, state, since, until, fired, marked_at)
                         VALUES (?1, ?2, 'mute', ?3, NULL, NULL, NULL, NULL, 0, ?4)",
                        params![core_id.as_str(), address.as_str(), created_at, to_sql_u64(now)],
                    )?;
                }
                PersistedMarkAction::Read => {
                    conn.execute(
                        "INSERT OR REPLACE INTO inbox_marks
                           (core_id, address, kind, created_at, turn, state, since, until, fired, marked_at)
                         VALUES (?1, ?2, 'read', ?3, ?4, ?5, ?6, NULL, 0, ?7)",
                        params![
                            core_id.as_str(),
                            address.as_str(),
                            created_at,
                            turn,
                            state,
                            since,
                            to_sql_u64(now)
                        ],
                    )?;
                }
                PersistedMarkAction::Snooze => {
                    let until = to_sql_u64(now.saturating_add(snooze_ms));
                    conn.execute(
                        "INSERT OR REPLACE INTO inbox_marks
                           (core_id, address, kind, created_at, turn, state, since, until, fired, marked_at)
                         VALUES (?1, ?2, 'snooze', ?3, ?4, ?5, ?6, ?7, 0, ?8)",
                        params![
                            core_id.as_str(),
                            address.as_str(),
                            created_at,
                            turn,
                            state,
                            since,
                            until,
                            to_sql_u64(now)
                        ],
                    )?;
                }
            }
            Ok(())
        }).await
    }

    /// Applies stored Environment-side marks onto a projected `TerminalInbox`.
    ///
    /// Inspects only cached rows and entries without checking the clock (due transitions are
    /// written back by `settle`).
    pub async fn decorate(&self, inbox: &TerminalInbox) -> TerminalInbox {
        let mut state = self.inner.state.lock().await;
        let rows = match self.load_rows(&mut state).await {
            Ok(rows) if !rows.is_empty() => rows,
            _ => return inbox.clone(),
        };
        let mut by_terminal: HashMap<(&str, &str), Vec<&MarkRow>> = HashMap::new();
        for row in &rows {
            by_terminal
                .entry((row.core_id.as_str(), row.address.as_str()))
                .or_default()
                .push(row);
        }
        let entries = inbox
            .entries
            .iter()
            .map(|entry| {
                let key = (
                    entry.reference.core_id.as_str(),
                    entry.reference.address.as_str(),
                );
                match by_terminal.get(&key) {
                    Some(marks) => {
                        let mut cloned = entry.clone();
                        cloned.mark = apply_marks_to_entry(entry, marks);
                        cloned
                    }
                    None => entry.clone(),
                }
            })
            .collect();
        TerminalInbox {
            entries,
            fallback: inbox.fallback.clone(),
            handoff: inbox.handoff.clone(),
            approvals: inbox.approvals.clone(),
        }
    }

    /// Reconciles stored marks against the current projection:
    /// - When a snooze is due and its entry identity is still active, marks it `fired = 1`
    ///   (setting `reminded_at = until`) and clears any matching `read` mark so it returns unread.
    /// - When a snooze is due (or already fired) and its entry changed, deletes the snooze row.
    /// - When a terminal is gone (`TerminalUnavailable` with a connected core), deletes all marks
    ///   for that terminal (including `mute`). Leaves marks untouched while core is disconnected.
    pub async fn settle(&self, projected: &ProjectedInbox) -> Result<bool, DomainError> {
        let mut state = Arc::clone(&self.inner.state).lock_owned().await;
        let rows = self.load_rows(&mut state).await.map_err(domain_error)?;
        if rows.is_empty() {
            return Ok(false);
        }
        let now = self.now_ms();
        let entries_by_terminal: HashMap<(&str, &str), &InboxEntry> = projected
            .inbox
            .entries
            .iter()
            .map(|entry| {
                (
                    (
                        entry.reference.core_id.as_str(),
                        entry.reference.address.as_str(),
                    ),
                    entry,
                )
            })
            .collect();

        let mut deletions: Vec<(CoreId, TerminalId, &'static str)> = Vec::new();
        let mut fires: Vec<(CoreId, TerminalId)> = Vec::new();

        for row in &rows {
            let key = (row.core_id.as_str(), row.address.as_str());
            let entry = entries_by_terminal.get(&key).copied();
            let gone = entry.is_none()
                && projected.resolve_reference(&TerminalReference {
                    environment_id: self.inner.environment_id.clone(),
                    core_id: row.core_id.clone(),
                    address: row.address.clone(),
                }) == InboxResolution::TerminalUnavailable;
            if gone {
                deletions.push((row.core_id.clone(), row.address.clone(), row.kind.as_str()));
                continue;
            }
            if row.kind != MarkKind::Snooze {
                continue;
            }
            let Some(entry) = entry else {
                continue;
            };
            let current = row.same_identity(entry);
            let due = row.until.is_some_and(|u| u <= now);
            if (due || row.fired) && !current {
                deletions.push((row.core_id.clone(), row.address.clone(), "snooze"));
            } else if !row.fired && due {
                fires.push((row.core_id.clone(), row.address.clone()));
                let has_matching_read = rows.iter().any(|other| {
                    other.kind == MarkKind::Read
                        && other.core_id == row.core_id
                        && other.address == row.address
                        && other.same_identity(entry)
                });
                if has_matching_read {
                    deletions.push((row.core_id.clone(), row.address.clone(), "read"));
                }
            }
        }

        if deletions.is_empty() && fires.is_empty() {
            return Ok(false);
        }

        self.write_change(state, move |conn| {
            let tx = conn.transaction()?;
            for (core_id, address, kind) in &deletions {
                tx.execute(
                    "DELETE FROM inbox_marks WHERE core_id = ?1 AND address = ?2 AND kind = ?3",
                    params![core_id.as_str(), address.as_str(), kind],
                )?;
            }
            for (core_id, address) in &fires {
                tx.execute(
                    "UPDATE inbox_marks SET fired = 1 WHERE core_id = ?1 AND address = ?2 AND kind = 'snooze'",
                    params![core_id.as_str(), address.as_str()],
                )?;
            }
            tx.commit()?;
            Ok(())
        }).await?;
        Ok(true)
    }

    /// Returns the earliest pending (unfired, future) snooze due timestamp in UNIX milliseconds.
    ///
    /// Returns `None` when no future snooze is scheduled so the background loop sets NO timer.
    pub async fn next_due_ms(&self) -> Option<u64> {
        let now = self.now_ms();
        let mut state = self.inner.state.lock().await;
        let rows = self.load_rows(&mut state).await.ok()?;
        rows.iter()
            .filter(|r| r.kind == MarkKind::Snooze && !r.fired)
            .filter_map(|r| r.until)
            .filter(|&until| until > now)
            .min()
    }

    /// Spawns the event-driven, zero-poll Inbox marks reconciliation loop.
    ///
    /// Uses exact `tokio::time::sleep_until(next_due)` ONLY when a Remind-later deadline exists.
    /// When no snooze is pending, parks completely on `proj_rx.changed()` / `loop_wake.notified()`
    /// with 0 periodic CPU wakeups.
    pub fn spawn_loop(
        &self,
        agents: AgentProjectionManager,
        shutdown: CancellationToken,
    ) -> tokio::task::JoinHandle<()> {
        let store = self.clone();
        self.inner.config.tasks.spawn(async move {
            let mut proj_rx = agents.subscribe_version();
            loop {
                if shutdown.is_cancelled() {
                    break;
                }
                if let Some(projected) = agents.current()
                    && let Err(err) = store.settle(&projected).await
                {
                    tracing::debug!(error = %err, "inbox marks settle failed; will retry on next change");
                }

                match store.next_due_ms().await {
                    Some(due_ms) => {
                        let wait_ms = due_ms.saturating_sub(store.now_ms()).saturating_add(1);
                        let deadline = tokio::time::Instant::now() + Duration::from_millis(wait_ms);
                        tokio::select! {
                            () = tokio::time::sleep_until(deadline) => {}
                            changed = proj_rx.changed() => {
                                if changed.is_err() {
                                    break;
                                }
                            }
                            () = store.inner.loop_wake.notified() => {}
                            () = shutdown.cancelled() => break,
                        }
                    }
                    None => {
                        tokio::select! {
                            changed = proj_rx.changed() => {
                                if changed.is_err() {
                                    break;
                                }
                            }
                            () = store.inner.loop_wake.notified() => {}
                            () = shutdown.cancelled() => break,
                        }
                    }
                }
            }
        })
    }

    /// Closes the underlying SQLite store if it was opened.
    pub async fn close(&self) {
        let mut guard = self.inner.state.lock().await;
        if let Some(store) = guard.store.take() {
            store.close_async().await;
        }
        guard.rows_cache = None;
    }
}

fn domain_error(err: StoreError) -> DomainError {
    InboxError::from(err).into()
}

fn apply_marks_to_entry(entry: &InboxEntry, rows: &[&MarkRow]) -> InboxMark {
    let read_row = rows.iter().copied().find(|r| r.kind == MarkKind::Read);
    let snooze_row = rows.iter().copied().find(|r| r.kind == MarkKind::Snooze);
    let mute_row = rows.iter().copied().find(|r| r.kind == MarkKind::Mute);

    let matching_snooze = snooze_row.filter(|r| r.same_identity(entry));
    InboxMark {
        read: entry.mark.read
            || (entry.group != InboxGroup::Done
                && read_row.is_some_and(|r| r.same_identity(entry))),
        snoozed_until: matching_snooze.filter(|r| !r.fired).and_then(|r| r.until),
        reminded_at: matching_snooze.filter(|r| r.fired).and_then(|r| r.until),
        muted: mute_row.is_some_and(|r| r.created_at == entry.created_at),
        pinned: entry.mark.pinned,
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use std::sync::Arc;

    use herdr_client::types::Terminal as CoreTerminal;
    use sigo_types::time::{FakeClock, UnixMs};
    use tokio_util::task::TaskTracker;
    use uuid::Uuid;

    use super::*;
    use crate::inbox::{CoreTerminals, project_inbox};
    use sigo_host_state::ensure_private_socket_dir;

    fn temp_dir(label: &str) -> PathBuf {
        let dir =
            PathBuf::from("/tmp").join(format!("sigo-inbox-store-{label}-{}", Uuid::new_v4()));
        ensure_private_socket_dir(&dir).unwrap();
        dir
    }

    fn make_terminal(
        address: &str,
        state: &str,
        turn: u64,
        created_ms: u64,
        status_ms: u64,
    ) -> CoreTerminal {
        serde_json::from_value(serde_json::json!({
            "address": address,
            "name": address,
            "title": address,
            "cwd": "/tmp",
            "state": "live",
            "screen": "exact",
            "argv": ["python3"],
            "cols": 80,
            "rows": 24,
            "labels": {},
            "keep": false,
            "reported": true,
            "status": {
                "state": state,
                "app": "claude",
                "msg": "Continue?"
            },
            "created_ms": created_ms,
            "status_ms": status_ms,
            "turn": turn,
            "foreground": {
                "pid": 1,
                "name": "python3",
                "argv": [],
                "cwd": "/tmp"
            }
        }))
        .expect("valid test CoreTerminal")
    }

    fn projected_from(terminals: Vec<CoreTerminal>) -> ProjectedInbox {
        project_inbox(
            &"env-1".parse().unwrap(),
            &[CoreTerminals {
                core_id: "core-1".parse().unwrap(),
                core_name: None,
                terminals,
                placed: None,
                machine: None,
            }],
        )
    }

    #[tokio::test]
    async fn an_accepted_mark_invalidates_cached_rows_even_when_the_caller_is_cancelled() {
        let dir = temp_dir("cancelled-mark");
        let store = InboxMarksStore::new(
            Config::new("env-1".parse().unwrap(), &dir, TaskTracker::new()),
            SupervisionRegistry::new(),
        );
        let mut changed = store.subscribe();
        let mut state = Arc::clone(&store.inner.state).lock_owned().await;
        store.ensure_open(&mut state).await.unwrap();
        assert_eq!(store.load_rows(&mut state).await.unwrap().len(), 0);
        let (started, ready) = tokio::sync::oneshot::channel();
        let (release, resume) = std::sync::mpsc::sync_channel(1);
        let owner = store.clone();
        let task = tokio::spawn(async move {
            owner.write_change(state, move |conn| {
                let _ = started.send(());
                resume.recv().unwrap();
                conn.execute(
                    "INSERT INTO inbox_marks (core_id, address, kind, marked_at) VALUES ('core-1', 't1', 'mute', 1)",
                    [],
                )?;
                Ok(())
            }).await
        });
        ready.await.unwrap();
        task.abort();
        assert!(task.await.unwrap_err().is_cancelled());
        release.send(()).unwrap();
        tokio::time::timeout(Duration::from_secs(2), changed.changed())
            .await
            .unwrap()
            .unwrap();
        let mut state = store.inner.state.lock().await;
        assert_eq!(store.load_rows(&mut state).await.unwrap().len(), 1);
        drop(state);
        store.close().await;
        fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn read_mark_tracks_entry_identity_and_resets_on_new_turn_or_state() {
        let dir = temp_dir("read-id");
        let clock = Arc::new(FakeClock::new(UnixMs(10_000)));
        let store = InboxMarksStore::with_snooze_ms(
            Config::new("env-1".parse().unwrap(), &dir, TaskTracker::new()).with_clock(Arc::<
                FakeClock,
            >::clone(
                &clock
            )),
            SupervisionRegistry::new(),
            60_000,
        );

        let p1 = projected_from(vec![make_terminal("t1", "blocked", 1, 100, 1000)]);
        let id = InboxEntryIdentity::from_entry(&p1.inbox.entries[0]);
        store.mark(PersistedMarkAction::Read, &id).await.unwrap();

        let dec = store.decorate(&p1.inbox).await;
        assert!(dec.entries[0].mark.read);

        // New turn resets read state.
        let p_new_turn = projected_from(vec![make_terminal("t1", "blocked", 2, 100, 1000)]);
        assert!(!store.decorate(&p_new_turn.inbox).await.entries[0].mark.read);

        // State change resets read state.
        let p_working = projected_from(vec![make_terminal("t1", "working", 1, 100, 2000)]);
        assert!(!store.decorate(&p_working.inbox).await.entries[0].mark.read);

        // New terminal at same address resets read state.
        let p_new_term = projected_from(vec![make_terminal("t1", "blocked", 1, 200, 1000)]);
        assert!(!store.decorate(&p_new_term.inbox).await.entries[0].mark.read);

        // Explicit unread clears read row.
        store.mark(PersistedMarkAction::Unread, &id).await.unwrap();
        assert!(!store.decorate(&p1.inbox).await.entries[0].mark.read);

        store.close().await;
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn snooze_hides_until_due_then_returns_unread_with_reminded_at_and_discards_when_handled()
    {
        let dir = temp_dir("snooze");
        let clock = Arc::new(FakeClock::new(UnixMs(10_000)));
        let store = InboxMarksStore::with_snooze_ms(
            Config::new("env-1".parse().unwrap(), &dir, TaskTracker::new()).with_clock(Arc::<
                FakeClock,
            >::clone(
                &clock
            )),
            SupervisionRegistry::new(),
            60_000,
        );

        let p1 = projected_from(vec![make_terminal("t1", "blocked", 1, 100, 1000)]);
        let id = InboxEntryIdentity::from_entry(&p1.inbox.entries[0]);
        store.mark(PersistedMarkAction::Read, &id).await.unwrap();
        store.mark(PersistedMarkAction::Snooze, &id).await.unwrap();

        let dec = store.decorate(&p1.inbox).await;
        assert!(dec.entries[0].mark.read);
        assert_eq!(dec.entries[0].mark.snoozed_until, Some(70_000));
        assert_eq!(dec.entries[0].mark.reminded_at, None);
        assert_eq!(store.next_due_ms().await, Some(70_000));

        // Cancelled: back at once, still read, and nothing is due.
        store
            .mark(PersistedMarkAction::Unsnooze, &id)
            .await
            .unwrap();
        let cancelled = store.decorate(&p1.inbox).await;
        assert_eq!(cancelled.entries[0].mark.snoozed_until, None);
        assert!(cancelled.entries[0].mark.read);
        assert_eq!(store.next_due_ms().await, None);
        store.mark(PersistedMarkAction::Snooze, &id).await.unwrap();

        // 1ms before due: still snoozed.
        clock.set(UnixMs(69_999));
        assert!(!store.settle(&p1).await.unwrap());
        assert_eq!(
            store.decorate(&p1.inbox).await.entries[0]
                .mark
                .snoozed_until,
            Some(70_000)
        );

        // At due time: returns unread + reminded_at set, next_due_ms becomes None (zero idle timer).
        clock.set(UnixMs(70_000));
        assert!(store.settle(&p1).await.unwrap());
        let after = store.decorate(&p1.inbox).await;
        assert!(!after.entries[0].mark.read);
        assert_eq!(after.entries[0].mark.snoozed_until, None);
        assert_eq!(after.entries[0].mark.reminded_at, Some(70_000));
        assert_eq!(store.next_due_ms().await, None);

        // Once handled (enters working), reminded_at clears.
        let p_working = projected_from(vec![make_terminal("t1", "working", 1, 100, 80_000)]);
        assert!(store.settle(&p_working).await.unwrap());
        assert_eq!(
            store.decorate(&p_working.inbox).await.entries[0]
                .mark
                .reminded_at,
            None
        );
        // Reappearing original blocked state does not re-remind because snooze row was deleted.
        assert_eq!(
            store.decorate(&p1.inbox).await.entries[0].mark.reminded_at,
            None
        );

        store.close().await;
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn mute_persists_across_turns_and_clears_when_terminal_exits() {
        let dir = temp_dir("mute");
        let store = InboxMarksStore::with_snooze_ms(
            Config::new("env-1".parse().unwrap(), &dir, TaskTracker::new())
                .with_clock(Arc::new(FakeClock::new(UnixMs(1_000)))),
            SupervisionRegistry::new(),
            60_000,
        );

        let p1 = projected_from(vec![make_terminal("t1", "blocked", 1, 100, 1000)]);
        let id = InboxEntryIdentity::from_entry(&p1.inbox.entries[0]);
        store.mark(PersistedMarkAction::Mute, &id).await.unwrap();

        // Survives new turn on same terminal.
        let p_turn5 = projected_from(vec![make_terminal("t1", "blocked", 5, 100, 2000)]);
        assert!(store.decorate(&p_turn5.inbox).await.entries[0].mark.muted);

        // Does not apply to a new terminal with different created_ms at same address.
        let p_new = projected_from(vec![make_terminal("t1", "blocked", 1, 300, 1000)]);
        assert!(!store.decorate(&p_new.inbox).await.entries[0].mark.muted);

        // Core disconnected (empty target list): marks stay untouched.
        let p_disconnected = project_inbox(&"env-1".parse().unwrap(), &[]);
        assert!(!store.settle(&p_disconnected).await.unwrap());
        assert!(store.decorate(&p1.inbox).await.entries[0].mark.muted);

        // Core connected, terminal gone: mute row is deleted from SQLite.
        let p_empty_core = projected_from(vec![]);
        assert!(store.settle(&p_empty_core).await.unwrap());
        assert!(!store.decorate(&p1.inbox).await.entries[0].mark.muted);

        store.close().await;
        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn corrupt_inbox_sqlite_degrades_only_inbox_marks_module() {
        let dir = temp_dir("corrupt");
        fs::write(dir.join(INBOX_DB_FILE), b"corrupt sqlite bytes").unwrap();
        let supervision = SupervisionRegistry::new();
        let store = InboxMarksStore::new(
            Config::new("env-1".parse().unwrap(), &dir, TaskTracker::new()),
            supervision.clone(),
        );
        store.initialize().await;
        let degraded = supervision.snapshot();
        assert_eq!(degraded.len(), 1);
        assert_eq!(degraded[0].module, INBOX_MARKS_MODULE);
        // Decorate gracefully falls back to unmarked inbox without panicking.
        let p1 = projected_from(vec![make_terminal("t1", "blocked", 1, 100, 1000)]);
        assert_eq!(store.decorate(&p1.inbox).await, p1.inbox);
        store.close().await;
        let _ = fs::remove_dir_all(&dir);
    }
}
