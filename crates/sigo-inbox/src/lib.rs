//! Layer 3 Inbox domain crate (ADR-0082 sections 1-4, ADR-0085 section 2).
//!
//! Owns Agent projection, Inbox arrangement and marks (`inbox.sqlite`), Desktop handoff tracking,
//! Agent context classification, and Operation Approvals. The public facade exposes only service
//! constructors and handles, [`Config`], narrow port traits, public DTOs and errors,
//! [`schema_plan()`], and generated service trait implementations.

mod agent_context;
mod approvals;
mod cache;
mod collation;
mod config;
mod display;
mod error;
mod handler;
mod handoff;
mod inbox;
mod marks;
mod ports;
mod projection;
mod proto;
mod replay;
mod service;

pub use agent_context::{
    AgentContext, CallerPane, classify_lineage, classify_native_caller, is_bot_owned_terminal,
    read_caller_panes, runs_outside_of_terminals, walk_ancestry,
};
pub use approvals::{
    APPROVAL_MAX_EXECUTION_MS, APPROVAL_REQUEST_LIFETIME_MS, APPROVAL_SETTLED_LIFETIME_MS,
    ApprovalAuthority, ApprovalExecutionOutcome, ApprovalScope, ExplainerApprovalTarget,
    MAX_APPROVAL_REQUESTS, OperationAdmissionError, OperationApproval, OperationApprovalDecision,
    OperationApprovalFacts, OperationApprovalState, OperationApprovals, sanitize_display,
};
pub use cache::{
    CachedLocalAgent, CachedLocalAgentsSnapshot, LOCAL_AGENT_CACHE_FILE, MAX_CACHE_BYTES,
    MAX_CACHED_NAME_BYTES, MAX_CACHED_NAMES, MAX_TIMESTAMP, build_local_agents_snapshot,
    read_local_agents_cache, write_local_agents_cache,
};
pub use collation::icu_root_cmp;
pub use config::{Config, INBOX_DB_FILE, InboxEvent, schema_plan};
pub use error::InboxError;
pub use handler::{HandlerHolder, InboxHandlerRecord, ReplyInput};
pub use handoff::{DesktopHandoffTracker, HANDOFF_DWELL_MS, HANDOFF_TTL_MS, HandoffTarget};
pub use inbox::{
    AgentState, BOT_OWNED_TERMINAL_LABEL, CoreMachineInfo, CoreTerminals, HERDR_PINNED_LABEL,
    HERDR_SEEN_LABEL, HeldTerminal, INBOX_GROUPS, InboxEntry, InboxGroup, InboxHandoff,
    InboxHelper, InboxLoan, InboxMark, InboxPermissionOption, InboxPermissionPrompt, InboxRequest,
    InboxResolution, InboxRow, InboxSection, InboxTerminal, ProjectedInbox, SCRATCH_TERMINAL_LABEL,
    TerminalInbox, TerminalReference, agent_state_label, arrange_inbox, attention_order,
    compare_inbox_entries, effective_agent_state_label, inbox_entry_title, inbox_fallback_title,
    inbox_group_of, next_attention, partition_snoozed, project_inbox, project_lent_inbox,
};
pub use marks::{
    DEFAULT_SNOOZE_MS, INBOX_MARKS_MODULE, INBOX_MARKS_SCHEMA, InboxEntryIdentity, InboxMarksStore,
    PersistedMarkAction, snooze_ms_from_env,
};
pub use ports::{
    AgentScreenPort, CallerClassifierPort, CoreFeedEvent, CoreFeedOrigin, CoreSessionRef,
    HandoffTitlePort, InboxAccessPort, InboxNotificationsPort, InboxScreen, TerminalCorePort,
};
pub use projection::{
    ANSWER_KEY_PAUSE_MS, AgentEvent, AgentProjectionManager, AgentReplyResult, AgentRpcService,
    AgentStopResult, DocInvalidatedEvent, DocInvalidationReason, MAX_AGENT_WAIT_MS,
    MAX_QUICK_REPLY_TEXT, ProjectionOrigin, QUICK_REPLY_KEYS, QUICK_REPLY_MAX_KEYS,
    QUICK_REPLY_SEQUENCE_KEYS, is_valid_quick_reply_key, is_valid_quick_reply_keys,
    is_valid_quick_reply_text,
};
pub use proto::{entry_from_proto, entry_to_proto};
pub use service::{InboxRpcService, InboxService};

/// Apply this store's migrations to the updater's isolated copy.
pub fn rehearse_store(copy_dir: &std::path::Path) -> Result<(), sigo_store::StoreError> {
    sigo_store::maintenance::Database::Inbox.rehearse(copy_dir, &schema_plan())
}
