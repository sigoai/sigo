//! Skills RuntimeEventSink adapter owned by the Bots aggregate: wraps untrusted skill content
//! with the Bots taint fence and logs skill lifecycle events.

use sigo_skills::{RuntimeEventSink, SkillRuntimeEvent, WrappedUntrustedContent};

use crate::turns::taint::wrap_untrusted_content;

/// Constructor-injected `sigo_skills::RuntimeEventSink` backed by the Bots taint fence.
pub struct BotSkillsEventSink;

impl RuntimeEventSink for BotSkillsEventSink {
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
                version_id = version_id.as_str(),
                tainted,
                "skill saved"
            ),
        }
    }
}
