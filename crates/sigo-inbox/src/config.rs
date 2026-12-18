//! Constructor-injected configuration, broadcast events, and SQLite schema plan.

use std::path::PathBuf;
use std::sync::Arc;

use sigo_store::SchemaPlan;
use sigo_types::time::{Clock, SystemClock};
use tokio::sync::broadcast;
use tokio_util::task::TaskTracker;

use crate::marks::INBOX_MARKS_SCHEMA;
use crate::projection::ProjectionOrigin;

/// SQLite database filename owned exclusively by `sigo-inbox`.
pub const INBOX_DB_FILE: &str = "inbox.sqlite";

const INBOX_EVENT_CAPACITY: usize = 64;

/// Domain events broadcast by the Inbox crate to downstream subscribers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InboxEvent {
    /// A new Agent projection snapshot was published.
    ProjectionPublished { origin: ProjectionOrigin },
    /// Persisted Inbox marks changed (read, snooze, mute) or a snooze fired.
    MarkChanged,
    /// Desktop handoff presence, focus, or entry state changed.
    HandoffChanged,
    /// Operation approval requests were created, decided, expired, or evicted.
    ApprovalsChanged,
}

/// Construction-time configuration for all Inbox components.
#[derive(Clone)]
pub struct Config {
    pub environment_id: String,
    pub state_dir: PathBuf,
    pub clock: Arc<dyn Clock>,
    pub tasks: TaskTracker,
    events: broadcast::Sender<InboxEvent>,
}

impl Config {
    pub fn new(
        environment_id: impl Into<String>,
        state_dir: impl Into<PathBuf>,
        tasks: TaskTracker,
    ) -> Self {
        let (events, _) = broadcast::channel(INBOX_EVENT_CAPACITY);
        Self {
            environment_id: environment_id.into(),
            state_dir: state_dir.into(),
            clock: Arc::new(SystemClock),
            tasks,
            events,
        }
    }

    pub fn with_clock(mut self, clock: Arc<dyn Clock>) -> Self {
        self.clock = clock;
        self
    }

    /// Subscribes to broadcast domain events emitted by this Inbox instance.
    pub fn subscribe_events(&self) -> broadcast::Receiver<InboxEvent> {
        self.events.subscribe()
    }

    pub(crate) fn publish_event(&self, event: InboxEvent) {
        let _ = self.events.send(event);
    }

    pub(crate) fn now_ms(&self) -> u64 {
        let now = self.clock.now().0;
        u64::try_from(now.max(0)).unwrap_or(0)
    }
}

/// Inbox owns `inbox.sqlite` (marks, read/snooze/mute state) through this schema plan.
pub const fn schema_plan() -> SchemaPlan {
    let plan = INBOX_MARKS_SCHEMA;
    SchemaPlan {
        namespace: plan.namespace,
        migrations: plan.migrations,
    }
}
