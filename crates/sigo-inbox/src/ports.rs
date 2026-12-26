//! Narrow constructor-injected ports for cross-domain dependencies (ADR-0082 section 3).

use std::any::Any;
use std::sync::Arc;

use herdr_client::events::CoreEventType;
use herdr_client::session::CoreSession;
use herdr_client::types::{MachineView, Terminal as CoreTerminal};
use serde_json::Value;
use sigo_types::BoxFuture;
use sigo_types::peer::PeerCredentials;
use tokio::sync::{mpsc, watch};

use crate::agent_context::AgentContext;
use crate::approvals::ApprovalAuthority;
use crate::handler::HandlerHolder;
use crate::handoff::HandoffTarget;
use crate::inbox::{InboxPermissionPrompt, InboxRequest};

/// One live `herdr-core` session returned by [`TerminalCorePort`].
#[derive(Clone)]
pub struct CoreSessionRef {
    pub core_id: String,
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
        core_id: String,
        core_name: Option<String>,
        session: CoreSession,
        seq: u64,
        terminals: Vec<CoreTerminal>,
        machines: Vec<MachineView>,
        machine_ids: Vec<String>,
        origin: CoreFeedOrigin,
    },
    Event {
        core_id: String,
        session: CoreSession,
        seq: u64,
        event_type: CoreEventType,
        terminal: String,
        data: Value,
        prefetched: Option<Box<CoreTerminal>>,
    },
    Removed {
        core_id: String,
    },
}

/// Narrow port for `herdr-core` sessions and terminal facts needed by Inbox.
pub trait TerminalCorePort: Send + Sync + 'static {
    fn local_environment_id(&self) -> BoxFuture<'_, String>;

    fn list_core_sessions(&self) -> BoxFuture<'_, Vec<CoreSessionRef>>;

    fn live_core_sessions(&self) -> BoxFuture<'_, Vec<CoreSessionRef>>;

    fn find_core_session<'a>(&'a self, core_id: &'a str) -> BoxFuture<'a, Option<CoreSessionRef>>;

    fn subscribe_core_feed(
        &self,
        environment_id: String,
        shutdown: watch::Receiver<bool>,
    ) -> BoxFuture<'_, mpsc::UnboundedReceiver<CoreFeedEvent>>;

    fn is_machine_target<'a>(
        &'a self,
        core_id: &'a str,
        terminal_id: &'a str,
    ) -> BoxFuture<'a, bool>;
}

/// Narrow access-authority port for Workbench caller identity and per-device approvals.
pub trait InboxAccessPort: Send + Sync + 'static {
    fn holder<'a>(&'a self, session_id: &'a str) -> BoxFuture<'a, HandlerHolder>;
    fn is_authorized_workbench<'a>(
        &'a self,
        session_id: &'a str,
        context: &'a sigo_rpc::RpcContext,
    ) -> BoxFuture<'a, bool>;
    fn approval_authority<'a>(
        &'a self,
        session_id: &'a str,
        context: &'a sigo_rpc::RpcContext,
    ) -> BoxFuture<'a, ApprovalAuthority>;
}

/// Narrow notification hook invoked before a quick reply is sent.
pub trait InboxNotificationsPort: Send + Sync + 'static {
    fn record_replied(&self, session_id: &str, request: &InboxRequest);
}

/// Converts an opaque Local-owner peer token into Inbox caller credentials.
pub trait CallerIdentityPort: Send + Sync + 'static {
    fn identify(&self, peer: Arc<dyn Any + Send + Sync>) -> Option<PeerCredentials>;
}

/// Narrow classifier port returning the fail-closed Agent context of a local caller.
pub trait CallerClassifierPort: Send + Sync + 'static {
    fn classify(&self, peer: PeerCredentials) -> BoxFuture<'_, AgentContext>;
}

/// Narrow origin display-name port for Operation Approval cards.
pub trait ApprovalOriginPort: Send + Sync + 'static {
    fn origin(&self) -> BoxFuture<'_, String>;
}

/// Narrow account-link scope fence port for pending Operation Approvals.
pub trait ApprovalScopePort: Send + Sync + 'static {
    fn scope(&self) -> BoxFuture<'_, String>;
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
