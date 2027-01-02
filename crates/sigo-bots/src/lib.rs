//! Bot execution aggregate crate (ADR-0107 Layer 4).
//!
//! Owns the durable Turn engine, the Bot adapter for Attempt supervision,
//! the Bots service, and encrypted Snapshots. The public facade exposes only service handles, [`Config`],
//! narrow Port traits, public DTOs and errors, [`schema_plan()`], and generated service
//! trait implementations.

mod approval_text;
mod attachments;
use sigo_attempts::attempt_machine;
use sigo_attempts::attempts;
mod bots_rpc;
mod bots_service;
mod cli_sessions;
mod config;
mod conversions;
mod core;
mod core_sessions;
mod earlier_tasks;
mod error;
use sigo_attempts::evidence;
mod files;
mod foreman;
mod lending;
mod live_preview;
mod local_tasks;
mod memory;
mod presets;
mod records;
mod skills_sink;
mod snapshots;
mod store;
mod turn_machine;
mod turns;

pub use attachments::{
    Attachment, AttachmentBytes, AttachmentKind, ForModel, MAX_ATTACHMENT_BYTES,
    MAX_MESSAGE_ATTACHMENTS, MAX_OUTSIDE_STORED_BYTES, MAX_OWNER_STORED_BYTES, MessageAttachments,
    PICTURE_WORKER_ARGUMENT, Picture, PictureFrom, PicturePort, PictureRead, PictureRefusal,
    Preview, RemovedReason, SkippedAttachment, SkippedReason, StageAttachment, prepare_picture,
    run_picture_worker,
};
pub use attempt_machine::{
    AgentReply, AgentRequest, AnswerStatus, AskedOf, Attempt, AttemptEffect, AttemptEnd, AttemptId,
    AttemptInput, AttemptOrigin, AttemptPlace, AttemptRefused, AttemptStatus, AttemptTerminal,
    BlankFeedback, BotTerminal, CannotLend, DeliveryRevision, EventId, EvidenceId, FailureQuestion,
    Feedback, GuardrailDecision, Judge, LentTerminal, LossReason, MAX_SEND_BACKS, OwnerCommand,
    OwnerDecision, QuestionReply, RequestClass, RequestId, RequestStatus, ReviewStatus,
    RevisionNumber, StartPlace, Supervision, SupervisorAnswer, SupervisorCommand, SupervisorWake,
    SystemEvent, TaskDisplay, TaskOutcome, TaskWork, TerminalHold, WorkDirectory, step_attempt,
};
pub use attempts::{
    ActiveWorkspaceWork, AttemptExecutor, AttemptRecord, Attempts, AttemptsError, EffectOutcome,
    PendingEffect, Supervisor, TaskPort, WorkspaceStart, WorkspaceStarted, WorkspaceWorkObserver,
    WorkspaceWorkStatus, WorkspaceWrite,
};
pub use bots_rpc::{AttemptWorkPort, BotsRpc, TasksRpc};
pub use bots_service::BotsServiceState;
pub use cli_sessions::CliSessionFolders;
pub use config::{
    ActivityLease, ActivityPort, Config, ConnectorsPort, Held, MigrationPort, ModelAccessPort,
    ProposalCardOpener, RoutinesPort, SavedCoreSelectionPort, SkillsPort,
};
pub use conversions::BOT_CONVERSATION_PROTOCOL_VERSION;
pub use error::BotsOpenError;
pub use evidence::{CommandOutcome, RanCommand};
pub use foreman::{
    AgentConversation, AgentLimits, AgentPanel, AgentPhase, AgentRecord, AgentRefusal, AgentStatus,
    AgentTerminal, AnsweredRequest, AttemptTerminalsPort, BotsTerminal, LendObstacle, LimitWindow,
    Patience, RefusalCode, RequestAnswer, RequestFile, RequestOption, RequestQuestion,
    ShownRequest, ShownRequestKind, TerminalAssignee, TerminalCallError, TerminalFacts,
};
pub use lending::{PermissionMode, ShownLoan};
pub use live_preview::LivePreview;
pub use local_tasks::LocalTaskWork;
pub use records::{
    BotAvatar, BotConversationItem, BotDocument, BotGuardrailRule, BotReplyPart, BotSummary,
    WaitReason,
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
pub use store::{BotStore, BotsStore, InsertBotRecord, rehearse_bots, verify_bots_ledger};
pub use turn_machine::{
    BotDurableState, CardStatus, CliCursorState, ConnectionWait, ConnectionWaitEnd,
    ConnectionWaitKind, ConstraintCandidate, ConversationKind, DecisionCardState, OutsideAccess,
    OwnerScope, ToolCallState, ToolCallStatus, ToolEffect, ToolExecutionResultState, TurnEffect,
    TurnError, TurnEvent, TurnSnapshot, TurnState, TurnStatus, apply_effect, compaction_cut,
    pending_intent_counts, reconcile_on_startup, sorted_cards, sorted_tool_calls, sorted_turns,
    step,
};
pub use turns::adapters::kept::KeepCliProcesses;
pub use turns::adapters::{cli_sees_images, minimum_isolated_cli_version};
pub use turns::provider::ResolvedBrainTarget;
pub use turns::store::{
    DecisionCardView, DeletedSide, NotSide, OwnerChange, TurnStore, UnreadReply,
    context_tainted_conn,
};
pub use turns::{
    ChatMessage, ChatTarget, DecisionEvents, DecisionOpened, DirectReply, FailureCause,
    FinishedTurn, MessageSource, OutsideError, OutsideMessage, OutsideReply, Overheard,
    OwnerMessages, ProposalLine, QuestionAccess, StreamEventEnvelope, TurnEngine, TurnFailure,
    TurnSnapshotError, TurnSupervisor,
};

/// Copy-rehearsed schema migration plan for the `bots` namespace inside `bots.sqlite`.
pub const fn schema_plan() -> sigo_store::SchemaPlan {
    store::BOTS_SCHEMA_PLAN
}
