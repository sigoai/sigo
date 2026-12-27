//! Narrow constructor-injected ports for cross-domain dependencies (ADR-0082 section 3).

use herdr_client::events::CoreEventType;
use herdr_client::session::CoreSession;
use herdr_client::types::{MachineView, Terminal as CoreTerminal};
use sigo_types::BoxFuture;
use sigo_types::id::{CoreId, EnvironmentId, TerminalId};
use sigo_types::peer::PeerCredentials;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

use crate::agent_context::AgentContext;
use crate::approvals::ApprovalAuthority;
use crate::handler::HandlerHolder;
use crate::handoff::HandoffTarget;
use crate::inbox::{InboxPermissionPrompt, InboxRequest};

/// One live `herdr-core` session returned by [`TerminalCorePort`].
#[derive(Clone)]
pub struct CoreSessionRef {
    pub core_id: CoreId,
    pub session: CoreSession,
}

/// Origin of a full core feed snapshot.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CoreFeedOrigin {
    Initial,
    Missed,
}

/// Shared per-core event feed consumed by the Agent projection.
pub enum CoreFeedEvent {
    Snapshot {
        core_id: CoreId,
        core_name: Option<String>,
        session: CoreSession,
        seq: u64,
        terminals: Vec<CoreTerminal>,
        machines: Vec<MachineView>,
        machine_ids: Vec<CoreId>,
        origin: CoreFeedOrigin,
    },
    Event {
        core_id: CoreId,
        session: CoreSession,
        seq: u64,
        event_type: CoreEventType,
        terminal: String,
        prefetched: Option<Box<CoreTerminal>>,
    },
    Removed {
        core_id: CoreId,
    },
}

/// Narrow port for `herdr-core` sessions and terminal facts needed by Inbox.
pub trait TerminalCorePort: Send + Sync + 'static {
    fn local_environment_id(&self) -> BoxFuture<'_, EnvironmentId>;

    fn list_core_sessions(&self) -> BoxFuture<'_, Vec<CoreSessionRef>>;

    fn live_core_sessions(&self) -> BoxFuture<'_, Vec<CoreSessionRef>>;

    /// Whether a local core may run, also one that does not answer.
    fn is_core_running(&self) -> BoxFuture<'_, bool>;

    fn find_core_session<'a>(
        &'a self,
        core_id: &'a CoreId,
    ) -> BoxFuture<'a, Option<CoreSessionRef>>;

    fn subscribe_core_feed(
        &self,
        environment_id: EnvironmentId,
        shutdown: CancellationToken,
    ) -> BoxFuture<'_, mpsc::Receiver<CoreFeedEvent>>;

    fn is_machine_target<'a>(
        &'a self,
        core_id: &'a CoreId,
        terminal_id: &'a TerminalId,
    ) -> BoxFuture<'a, bool>;
}

/// Narrow access-authority port for Workbench caller identity and per-device approvals.
pub trait InboxAccessPort: Send + Sync + 'static {
    fn holder<'a>(
        &'a self,
        session_id: &'a sigo_types::id::WorkbenchSession,
    ) -> BoxFuture<'a, HandlerHolder>;
    fn is_authorized_workbench<'a>(
        &'a self,
        session_id: &'a sigo_types::id::WorkbenchSession,
        context: &'a sigo_rpc::RpcContext,
    ) -> BoxFuture<'a, bool>;
    fn approval_authority<'a>(
        &'a self,
        session_id: &'a sigo_types::id::WorkbenchSession,
        context: &'a sigo_rpc::RpcContext,
    ) -> BoxFuture<'a, ApprovalAuthority>;
}

/// Narrow notification hook invoked before a quick reply is sent.
pub trait InboxNotificationsPort: Send + Sync + 'static {
    fn record_replied(&self, session_id: &sigo_types::id::WorkbenchSession, request: &InboxRequest);
}

/// Narrow classifier port returning the fail-closed Agent context of a local caller.
pub trait CallerClassifierPort: Send + Sync + 'static {
    fn classify(&self, peer: PeerCredentials) -> BoxFuture<'_, AgentContext>;
}

/// Narrow title lookup port for Desktop handoff resolution (daemon uses projection/core; tests use fake).
pub trait HandoffTitlePort: Send + Sync + 'static {
    fn title<'a>(&'a self, target: &'a HandoffTarget) -> BoxFuture<'a, Option<String>>;
}

/// What an agent's screen waits for, as far as a Quick reply has to know.
#[derive(Debug, Clone, PartialEq)]
pub enum InboxScreen {
    /// Its message field is open.
    Open,
    /// It asks this, and these keys answer.
    Asks(InboxPermissionPrompt),
    /// Anything else. No key is safe without looking.
    Other,
}

/// Reads agents' screens (implemented by the daemon over `sigo-conversations`).
pub trait AgentScreenPort: Send + Sync + 'static {
    /// The agent does not say what it waits for, except on its screen.
    fn asks_silently(&self, app: &str) -> bool;
    /// None for an agent Sigo does not know.
    fn read(&self, app: &str, text: &str) -> Option<InboxScreen>;
}
