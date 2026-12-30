//! Skills domain crate (ADR-0082 Layer 3).
//!
//! Owns the Skill catalog, Official skills, disk-synced skill files, and immutable Skill versions.
//! The public facade exposes only service handles, [`Config`], narrow Port traits, public DTOs and
//! errors, [`schema_plan()`], and the generated service trait implementation.

mod catalog;
mod config;
mod error;
mod files;
mod model;
mod official;
mod records;
mod service;
mod store;

pub use config::{
    ActivityLease, ActivityPort, Config, RuntimeEventSink, SkillRuntimeEvent, SkillToolResult,
    WrappedUntrustedContent,
};
pub use error::SkillError;
pub use service::{
    ExecutedSkillTool, PreprocessedSkillMessage, ProposalSkill, SkillsRpc, SkillsServiceState,
    TurnTaintLineage,
};

/// Copy-rehearsed schema migration plan for the `skills` namespace inside `bots.sqlite`.
pub const fn schema_plan() -> sigo_store::SchemaPlan {
    store::SKILLS_SCHEMA_PLAN
}

/// Runtime migration bridge: exports one Bot's skill bindings from `bots.sqlite`.
pub fn export_migration_bindings(
    conn: &rusqlite::Connection,
    bot_id: &sigo_types::id::BotId,
) -> Result<Vec<(String, bool)>, SkillError> {
    store::export_bot_bindings(conn, bot_id).map_err(SkillError::from)
}

/// Runtime migration bridge: imports one Bot's skill bindings inside an atomic transaction.
pub fn import_migration_bindings(
    conn: &rusqlite::Connection,
    bot_id: &sigo_types::id::BotId,
    bindings: &[(String, bool)],
    now_ms: i64,
) -> Result<u32, SkillError> {
    store::import_bot_bindings(conn, bot_id, bindings, now_ms).map_err(SkillError::from)
}
