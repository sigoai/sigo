//! Bot execution aggregate crate (ADR-0082 Layer 3).
//!
//! Owns the durable Turn engine, Tasks/Run supervision, Proofs/git diff, Bots service,
//! and encrypted Snapshots. The public facade exposes only service handles, [`Config`],
//! narrow Port traits, public DTOs and errors, [`schema_plan()`], and generated service
//! trait implementations.

mod approval_text;
mod bots_rpc;
mod bots_service;
mod config;
mod conversions;
mod core;
mod error;
mod files;
mod presets;
mod proofs;
mod records;
mod skills_sink;
mod snapshots;
mod store;
mod stream_inbox;
mod tasks;
mod turn_machine;
mod turns;

pub use bots_rpc::BotsRpc;
pub use bots_service::BotsServiceState;
pub use config::{
    ActivityLease, ActivityPort, Config, ConnectorsPort, ModelAccessPort, ProposalCardOpener,
    RoutinesPort, SavedCoreSelectionPort, SkillsPort,
};
pub use error::BotsOpenError;
pub use presets::BOT_CONVERSATION_PROTOCOL_VERSION;
pub use proofs::{
    BotDeliveryProof, BotLivePreviewSpec, BotProofFileChange, BotProofMedia, LivePreview,
    ProofCoordinator, ProofError,
};
pub use records::{
    BotAvatar, BotConversationItem, BotDocument, BotGuardrailRule, BotReplyPart, BotSummary,
};
pub use skills_sink::BotSkillsEventSink;
pub use snapshots::crypto::{
    SnapshotCryptoError, SnapshotKeyMaterial, StoredSnapshotKey, generate_snapshot_key,
    load_or_create_snapshot_key,
};
pub use snapshots::migration::{BotMigrationBundle, BotMigrationGrantRecord};
pub use snapshots::publisher::{
    BotSnapshotPublisher, DEFAULT_ARCHIVE_PAGE_SIZE, DEFAULT_HOT_WINDOW_SIZE,
    DEFAULT_PUBLISH_DEBOUNCE_MS, PublishResult, RevocationEpochPort, SnapshotPublisherConfig,
    split_conversation_archive_pages,
};
pub use snapshots::service::{BotSnapshotsRpc, BotSnapshotsServiceState};
pub use store::{
    BotStore, BotsStore, InsertBotRecord, repair_bots_for_rehearsal, verify_bots_ledger,
};
pub use tasks::store::{BotDelegatedAnswer, BotTask, BotTaskCriterion, BotTerminalRef};
pub use tasks::{CreateTaskToolError, StartRunError, TaskCoordinator, TaskError, TaskStoreHandle};
pub use turn_machine::{
    BotDurableState, CardStatus, CliCursorState, ConstraintCandidate, DecisionCardState,
    ToolCallState, ToolCallStatus, ToolEffect, ToolExecutionResultState, TurnEffect, TurnError,
    TurnEvent, TurnSnapshot, TurnState, TurnStatus, apply_effect, pending_intent_counts,
    reconcile_on_startup, sorted_cards, sorted_tool_calls, sorted_turns, step,
};
pub use turns::provider::ResolvedBrainTarget;
pub use turns::store::{DecisionCardView, TurnStore};
pub use turns::{StreamEventEnvelope, TurnEngine, TurnSnapshotError, TurnSupervisor};

/// Copy-rehearsed schema migration plan for the `bots` namespace inside `bots.sqlite`.
pub const fn schema_plan() -> sigo_store::SchemaPlan {
    store::BOTS_SCHEMA_PLAN
}
