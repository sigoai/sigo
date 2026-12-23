//! Layer 3 desktop client for Sigo's native Chat view (ADR-0086, ADR-0087).
//!
//! Speaks `ConversationsService/Channel` (bidirectional stream) and `InboxService`
//! (`StreamInbox`, `PreviewInbox`, `ReplyInbox`), and reads Agent limits from `WorktreeService`,
//! through `sigo-environment-client`, projecting
//! plain acyclic view-model snapshots for `sigo-native` and TSX. Generated `sigo-protocol` types
//! stay strictly inside the private `proto_edge` module and never appear in the public API.

mod agent_limits;
mod image_upload;
mod port;
mod projection;
mod proto_edge;
mod session;
mod types;

pub use agent_limits::{AgentLimits, LimitWindow, LimitWindowKind, LimitsAgent};
pub use port::{
    BoxFuture, ConversationChannelPair, ConversationChannelReceiver, ConversationChannelSender,
    ConversationTransportPort, InboxStreamPort,
};
pub use projection::ConversationProjection;
pub use proto_edge::{EnvironmentConversationTransport, format_unified_diff};
pub use session::{ConversationSession, ConversationSessionOptions};
pub use types::{
    ActionFailure, AgentConfigChoice, AgentConfigMore, AgentConfigOption, AnswerFailureKind,
    AnswerPermissionOutcome, ChatEntryKind, ChatRow, ChatToolCallRow, ComposerState,
    ConfigFailureKind, ConversationAskDomain, ConversationAskOptionDomain,
    ConversationAskQuestionDomain, ConversationChannelCommand, ConversationChannelEvent,
    ConversationClientError, ConversationEntryDomain, ConversationSnapshot, ConversationStats,
    ConversationStatus, ConversationTarget, ImageFailureKind, ImageSlice, InboxAgentState,
    InboxPermissionDetail, InboxPermissionOptionDetail, InboxReplyOutcome, InboxReplyStatus,
    InboxRequestToken, InboxStreamEntry, InboxStreamEvent, LoadOlderOutcome, MessageKindDomain,
    NeedsTerminalReason, NoticeTone, PermissionOption, PermissionPrompt, PermissionSource,
    PlanTask, PlanTaskStatus, SendFailureKind, SendMessageOutcome, SetConfigOutcome, SlashCommand,
    StopFailureKind, StopTurnOutcome, ToolHunkDomain, ToolInputPair, ToolKind, ToolStatus,
    UnavailableReason, UploadImageOutcome,
};
