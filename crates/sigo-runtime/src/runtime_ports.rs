//! Port adapters wiring `sigo-routines` and `sigo-skills` to the Runtime process shell.

use sigo_routines::{ActivityLease as RoutineLease, BotDirectoryPort, RoutineActivityPort};
use sigo_skills::{
    ActivityLease as SkillLease, ActivityPort, RuntimeEventSink, SkillRuntimeEvent,
    WrappedUntrustedContent,
};
use sigo_types::error::{DomainError, ErrorKind};
use sigo_types::id::BotId;
use sigo_types::time::UnixMs;

use crate::store::BotStore;
use crate::turns::taint::wrap_untrusted_content;
use crate::wake::RuntimeActivityTracker;

impl RoutineActivityPort for RuntimeActivityTracker {
    fn acquire_lease(&self) -> RoutineLease {
        Box::new(RuntimeActivityTracker::acquire_lease(self))
    }

    fn set_next_wake_at_ms(&self, wake_at: Option<UnixMs>) {
        RuntimeActivityTracker::set_next_wake_at_ms(self, wake_at.map(|t| t.0));
    }
}

impl ActivityPort for RuntimeActivityTracker {
    fn acquire_lease(&self) -> SkillLease {
        Box::new(RuntimeActivityTracker::acquire_lease(self))
    }
}

/// Reads Bot activity through the Runtime-owned `BotStore` without exposing store queries.
pub struct BotStoreDirectory {
    store: BotStore,
}

impl BotStoreDirectory {
    pub fn new(store: BotStore) -> Self {
        Self { store }
    }
}

impl BotDirectoryPort for BotStoreDirectory {
    fn is_bot_active(&self, bot_id: &BotId) -> Result<bool, DomainError> {
        let bot = self
            .store
            .get_bot(bot_id.as_str())
            .map_err(|err| DomainError::new(ErrorKind::Internal, "", err.to_string()))?;
        Ok(match bot {
            Some(bot) => bot.status == "active",
            None => true,
        })
    }
}

/// Inverts the former skills -> turns dependency: Runtime provides taint wrapping and receives
/// skill lifecycle events.
pub struct RuntimeEventSinkAdapter;

impl RuntimeEventSink for RuntimeEventSinkAdapter {
    fn wrap_untrusted_content(
        &self,
        content: &str,
        source: Option<&str>,
    ) -> WrappedUntrustedContent {
        let wrapped = wrap_untrusted_content(content, source);
        WrappedUntrustedContent {
            wrapped: wrapped.wrapped,
            nonce: wrapped.nonce,
            source: wrapped.source,
            tainted: wrapped.tainted,
        }
    }

    fn on_event(&self, event: SkillRuntimeEvent) {
        match event {
            SkillRuntimeEvent::UntrustedSkillRead {
                bot_id,
                skill_id: skill_ref,
                slug,
                taint_source,
            } => tracing::debug!(
                bot_id = bot_id.as_str(),
                skill_id = skill_ref.as_str(),
                slug,
                taint_source,
                "untrusted skill read"
            ),
            SkillRuntimeEvent::SkillSaved {
                bot_id,
                skill_id: skill_ref,
                slug,
                version_id,
                tainted,
            } => tracing::debug!(
                bot_id = bot_id.as_str(),
                skill_id = skill_ref.as_str(),
                slug,
                version_id,
                tainted,
                "skill saved"
            ),
        }
    }
}
