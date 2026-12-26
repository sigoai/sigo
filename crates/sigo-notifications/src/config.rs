//! Construction-time configuration and `notifications.sqlite` schema plan.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use sigo_store::{Migration, SchemaPlan};
use sigo_types::time::{Clock, SystemClock};
use tokio_util::task::TaskTracker;

use crate::BotPushSnapshotPort;
use crate::transport::PushTransportConfig;
use tokio::sync::Notify;

#[derive(Clone)]
pub struct BotPushFeed {
    pub source: Arc<dyn BotPushSnapshotPort>,
    pub changed: Arc<Notify>,
}

/// SQLite database filename owned exclusively by `sigo-notifications`.
pub const NOTIFICATIONS_DB_FILE: &str = "notifications.sqlite";

const NOTIFICATIONS_MIGRATIONS: &[Migration] = &[Migration {
    version: 1,
    name: "initial_notifications_schema",
    sql: "
CREATE TABLE IF NOT EXISTS registrations (
    device TEXT PRIMARY KEY,
    registration TEXT NOT NULL,
    key TEXT NOT NULL,
    token TEXT NOT NULL,
    platform TEXT NOT NULL DEFAULT 'unknown',
    registered_at INTEGER NOT NULL DEFAULT 0,
    done_only_when_away INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS deliveries (
    id TEXT PRIMARY KEY,
    device TEXT NOT NULL REFERENCES registrations(device) ON DELETE CASCADE,
    request_key TEXT NOT NULL,
    request TEXT NOT NULL,
    state TEXT NOT NULL,
    ticket TEXT,
    receipt_due INTEGER,
    sent_to TEXT NOT NULL,
    sent_at INTEGER NOT NULL,
    read_at INTEGER,
    handled_at INTEGER,
    alert TEXT NOT NULL DEFAULT 'blocked',
    replaced_at INTEGER,
    via TEXT NOT NULL DEFAULT '',
    UNIQUE (device, request_key)
);
CREATE TABLE IF NOT EXISTS gateway_registrations (
    device TEXT PRIMARY KEY,
    service TEXT NOT NULL,
    token TEXT NOT NULL,
    platform TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS live_activity_keys (
    device TEXT PRIMARY KEY REFERENCES registrations(device) ON DELETE CASCADE,
    installation TEXT NOT NULL,
    key TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS done_turns (
    day TEXT NOT NULL,
    turn TEXT NOT NULL,
    PRIMARY KEY (day, turn)
);
CREATE TABLE IF NOT EXISTS gateway_credentials (
    credential TEXT PRIMARY KEY,
    device TEXT NOT NULL,
    gateway TEXT NOT NULL,
    registration TEXT NOT NULL,
    current INTEGER NOT NULL
);
",
}];

const NOTIFICATIONS_SCHEMA_PLAN: SchemaPlan = SchemaPlan {
    namespace: "notifications",
    migrations: NOTIFICATIONS_MIGRATIONS,
};

/// Canonical `sigo-store` schema plan for `notifications.sqlite` (ADR-0082).
pub const fn schema_plan() -> &'static SchemaPlan {
    &NOTIFICATIONS_SCHEMA_PLAN
}

pub(crate) const SQL_BUSY_TIMEOUT: Duration = Duration::from_secs(5);

/// Construction-time configuration shared by Notifications handles.
#[derive(Clone)]
pub struct Config {
    pub state_dir: PathBuf,
    pub clock: Arc<dyn Clock>,
    pub tasks: TaskTracker,
    pub transport: PushTransportConfig,
    pub bot_push: Option<BotPushFeed>,
}

impl Config {
    pub fn new(state_dir: impl Into<PathBuf>, tasks: TaskTracker) -> Self {
        Self {
            state_dir: state_dir.into(),
            clock: Arc::new(SystemClock),
            tasks,
            transport: PushTransportConfig::from_env(),
            bot_push: None,
        }
    }

    pub fn with_bot_push(
        mut self,
        source: Arc<dyn BotPushSnapshotPort>,
        changed: Arc<Notify>,
    ) -> Self {
        self.bot_push = Some(BotPushFeed { source, changed });
        self
    }

    pub fn with_clock(mut self, clock: Arc<dyn Clock>) -> Self {
        self.clock = clock;
        self
    }

    pub fn with_transport_config(mut self, transport: PushTransportConfig) -> Self {
        self.transport = transport;
        self
    }
}
