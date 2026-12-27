//! Construction-time configuration and narrow constructor-injected Ports for `sigo-skills`.

use std::path::PathBuf;
use std::sync::Arc;

use sigo_store::SqliteStore;
use sigo_types::id::{BotId, SkillId, SkillVersionId};
use sigo_types::time::{Clock, SystemClock, UnixMs};

/// RAII lease guard keeping the owning Runtime process from idle-exiting during skill work.
pub type ActivityLease = Box<dyn Send + Sync + 'static>;

/// Narrow port for Runtime activity leases.
pub trait ActivityPort: Send + Sync + 'static {
    fn acquire_lease(&self) -> ActivityLease;
}

/// Untrusted-content wrapper returned by the Runtime taint fence.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WrappedUntrustedContent {
    pub wrapped: String,
    pub nonce: String,
    pub source: String,
    pub tainted: bool,
}

/// Skill lifecycle events emitted to the owning Runtime turn/bot engine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SkillRuntimeEvent {
    UntrustedSkillRead {
        bot_id: BotId,
        skill_id: SkillId,
        slug: String,
        taint_source: String,
    },
    SkillSaved {
        bot_id: BotId,
        skill_id: SkillId,
        slug: String,
        version_id: SkillVersionId,
        tainted: bool,
    },
}

/// Narrow port replacing the former `sigo-skills -> turn engine` reverse dependency.
pub trait RuntimeEventSink: Send + Sync + 'static {
    /// Wraps untrusted skill content with a nonce fence from the Runtime taint layer.
    fn wrap_untrusted_content(
        &self,
        content: &str,
        source: Option<&str>,
    ) -> WrappedUntrustedContent;

    /// Notifies the Runtime of a skill lifecycle event.
    fn on_event(&self, event: SkillRuntimeEvent);
}

/// Result DTO returned by skill tool execution, converted by Runtime to its turn tool result.
#[derive(Debug, Clone, PartialEq)]
pub struct SkillToolResult {
    pub text: String,
    pub is_error: bool,
    pub details: Option<serde_json::Value>,
}

/// Immutable dependencies and configuration for `SkillsServiceState`.
#[derive(Clone)]
pub struct Config {
    pub state_dir: PathBuf,
    pub sqlite: SqliteStore,
    pub clock: Arc<dyn Clock>,
    pub activity: Arc<dyn ActivityPort>,
    pub runtime_events: Arc<dyn RuntimeEventSink>,
}

impl Config {
    pub fn new(
        state_dir: impl Into<PathBuf>,
        sqlite: SqliteStore,
        activity: Arc<dyn ActivityPort>,
        runtime_events: Arc<dyn RuntimeEventSink>,
    ) -> Self {
        Self {
            state_dir: state_dir.into(),
            sqlite,
            clock: Arc::new(SystemClock),
            activity,
            runtime_events,
        }
    }

    #[must_use]
    pub fn with_clock(mut self, clock: Arc<dyn Clock>) -> Self {
        self.clock = clock;
        self
    }

    pub fn now(&self) -> UnixMs {
        self.clock.now()
    }
}
