//! Consumer-owned async transport ports for `sigo-conversation-client` (ADR-0087 §9).
//!
//! Enables full deterministic unit testing of `ConversationSession` with in-memory fakes while
//! keeping `sigo-protocol` strictly encapsulated inside `proto_edge.rs`.

use std::future::Future;
use std::pin::Pin;

use sigo_environment_client::EnvironmentConnectionSnapshot;
use tokio::sync::watch;

use crate::agent_limits::{AgentLimits, LimitsAgent};
use crate::types::{
    ConversationChannelCommand, ConversationChannelEvent, ConversationClientError,
    ConversationTarget, InboxPermissionDetail, InboxReplyOutcome, InboxRequestToken,
    InboxStreamEvent,
};

/// Heap-allocated `Send` future alias used by object-safe async ports.
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Outbound command half of a `ConversationsService/Channel` stream.
pub trait ConversationChannelSender: Send + Sync {
    /// Sends one domain command frame on the open conversation channel.
    fn send(
        &self,
        command: ConversationChannelCommand,
    ) -> BoxFuture<'_, Result<(), ConversationClientError>>;

    /// Half-closes the outbound request stream cleanly.
    fn close(&self);
}

/// Inbound event half of a `ConversationsService/Channel` stream.
pub trait ConversationChannelReceiver: Send {
    /// Receives the next domain event frame, or `None` on clean stream end.
    fn recv(
        &mut self,
    ) -> BoxFuture<'_, Result<Option<ConversationChannelEvent>, ConversationClientError>>;

    /// Cancels the stream cleanly.
    fn cancel(&self);
}

/// Filtered `InboxService/StreamInbox` stream scoped to one terminal.
pub trait InboxStreamPort: Send {
    /// Receives the next inbox update for the target terminal, or `None` on stream end.
    fn recv(&mut self) -> BoxFuture<'_, Result<Option<InboxStreamEvent>, ConversationClientError>>;

    /// Cancels the inbox stream cleanly.
    fn cancel(&self);
}

/// Split bidirectional `ConversationsService/Channel` stream pair.
pub type ConversationChannelPair = (
    Box<dyn ConversationChannelSender>,
    Box<dyn ConversationChannelReceiver>,
);

/// Transport port bridging `ConversationSession` to `sigo-environment-client` (or in-memory fakes).
pub trait ConversationTransportPort: Send + Sync {
    /// Opens a fresh split `ConversationsService/Channel` bidirectional stream.
    fn open_channel(
        &self,
    ) -> BoxFuture<'_, Result<ConversationChannelPair, ConversationClientError>>;

    /// Opens an `InboxService/StreamInbox` stream filtered to `target`.
    fn open_inbox_stream(
        &self,
        target: ConversationTarget,
    ) -> BoxFuture<'_, Result<Box<dyn InboxStreamPort>, ConversationClientError>>;

    /// Executes `InboxService/ReplyInbox` for an active `AgentRequest` (never auto-replayed).
    fn reply_inbox(
        &self,
        request: InboxRequestToken,
        keys: Vec<String>,
    ) -> BoxFuture<'_, Result<InboxReplyOutcome, ConversationClientError>>;

    /// Executes `InboxService/PreviewInbox` to fetch structured permission details when absent.
    fn preview_inbox(
        &self,
        request: InboxRequestToken,
    ) -> BoxFuture<'_, Result<Option<InboxPermissionDetail>, ConversationClientError>>;

    /// Executes `WorktreeService/GetAgentLimits` for one agent on the machine running `core_id`.
    /// `None` when the agent reported no windows.
    fn read_agent_limits(
        &self,
        core_id: String,
        agent: LimitsAgent,
    ) -> BoxFuture<'_, Result<Option<AgentLimits>, ConversationClientError>>;

    /// Optional watch subscription to underlying Environment connection generation changes so
    /// sessions automatically reopen after Host daemon restarts (`DP-079`).
    fn subscribe_connection(&self) -> Option<watch::Receiver<EnvironmentConnectionSnapshot>> {
        None
    }
}
