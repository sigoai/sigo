//! Narrow ports and public DTOs for the Conversations domain (ADR-0082 section 3).

use std::any::Any;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;

use herdr_client::types::AgentStatusState;
use sigo_protocol::conversations::v1::{
    CallerConversation, GetCallerContextResponse, ImageFailureReason, SendFailureReason,
    StopFailureReason, UnavailableReason,
};
use sigo_protocol::terminals::v1::TerminalRef;
use sigo_types::error::DomainError;
use sigo_types::id::{CoreId, EnvironmentId, TerminalId};
use sigo_types::time::UnixMs;
use tokio::sync::watch;

pub type PortFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

pub(crate) use crate::adapter::TerminalFacts;

/// Inbox handler identity, matching `ControlHolder` at the daemon boundary.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChatHandlerHolder {
    Computer,
    Device { name: Option<String> },
}

/// Opaque claim token returned by [`InboxSeenPort::claim_answer_handler`].
pub struct AnswerClaim(Box<dyn Any + Send + Sync>);

impl AnswerClaim {
    pub fn new<T: Any + Send + Sync + 'static>(value: T) -> Self {
        Self(Box::new(value))
    }

    pub fn downcast_ref<T: Any>(&self) -> Option<&T> {
        self.0.downcast_ref()
    }

    pub fn into_inner<T: Any + Send + Sync + 'static>(self) -> Result<T, Self> {
        self.0.downcast::<T>().map(|boxed| *boxed).map_err(Self)
    }
}

/// Per-request caller identity projected into the Conversations domain.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConversationCaller {
    session_id: String,
}

impl ConversationCaller {
    pub fn new(session_id: impl Into<String>) -> Self {
        Self {
            session_id: session_id.into(),
        }
    }

    pub fn session_id(&self) -> &str {
        &self.session_id
    }
}

/// Per-caller control permission and Inbox handler identity (daemon adapter).
pub trait ConversationAccessPort: Send + Sync {
    fn may_control(&self, session_id: &str) -> bool;
    fn holder(&self, session_id: &str) -> ChatHandlerHolder;
}

/// Host-side native caller attribution input (daemon adapter).
pub trait CallerContextPort: Send + Sync {
    fn native_caller_input(
        &self,
        peer: Arc<dyn Any + Send + Sync>,
    ) -> PortFuture<'_, NativeCallerInput>;
}

/// Terminal input, transcription, and file-placement port (implemented by the daemon adapter).
pub trait TerminalInputPort: Send + Sync {
    fn environment_id(&self) -> String;

    /// Live local core session for a terminal, used by Chat adapters and screen guards.
    fn live_core_session<'a>(
        &'a self,
        _reference: &'a TerminalRef,
    ) -> PortFuture<'a, Option<herdr_client::session::CoreSession>> {
        Box::pin(async { None })
    }

    fn resolve_terminal_facts<'a>(
        &'a self,
        reference: &'a TerminalRef,
    ) -> PortFuture<'a, Option<TerminalFacts>>;

    fn read_terminal_text<'a>(
        &'a self,
        reference: &'a TerminalRef,
    ) -> PortFuture<'a, Option<String>>;

    /// Pastes `text` and presses Enter. Returns whether the agent went to work within a few seconds,
    /// or `None` when it does not report its status.
    fn send_chat_message<'a>(
        &'a self,
        reference: &'a TerminalRef,
        text: String,
        clear_lines: Option<usize>,
    ) -> PortFuture<'a, Result<Option<bool>, SendFailureReason>>;

    fn stop_turn<'a>(
        &'a self,
        reference: &'a TerminalRef,
    ) -> PortFuture<'a, Result<(), StopFailureReason>>;

    fn send_stop_keys<'a>(
        &'a self,
        _reference: &'a TerminalRef,
        _keys: Vec<String>,
    ) -> PortFuture<'a, Result<(), StopFailureReason>> {
        Box::pin(async { Err(StopFailureReason::Unavailable) })
    }

    fn terminal_status<'a>(
        &'a self,
        _reference: &'a TerminalRef,
    ) -> PortFuture<'a, Option<TerminalStatusSnapshot>> {
        Box::pin(async { None })
    }

    fn press_answer_key<'a>(
        &'a self,
        reference: &'a TerminalRef,
        key: &'a str,
    ) -> PortFuture<'a, Result<(), AnswerKeyFailure>>;

    fn save_terminal_image<'a>(
        &'a self,
        reference: &'a TerminalRef,
        media_type: &'a str,
        bytes: &'a [u8],
        cancel: watch::Receiver<bool>,
    ) -> PortFuture<'a, Result<String, ImageFailureReason>>;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AnswerKeyFailure {
    Unknown,
    Unavailable,
}

/// Inbox seen/handler attribution port (implemented by the daemon adapter).
pub trait InboxSeenPort: Send + Sync {
    fn credit_chat_handler(&self, reference: &TerminalRef, holder: ChatHandlerHolder);

    fn claim_answer_handler(
        &self,
        reference: &TerminalRef,
        holder: ChatHandlerHolder,
        since_ms: Option<UnixMs>,
    ) -> Result<AnswerClaim, DomainError>;

    fn restore_answer_handler(&self, reference: &TerminalRef, claim: AnswerClaim);

    /// `question` names the answered question as clients do in `ReplyInbox`, so that they are told only of that one.
    fn record_answered_request(
        &self,
        _reference: &TerminalRef,
        _turn: u64,
        _blocked_at: u64,
        _question: String,
        _holder: ChatHandlerHolder,
        _input: Option<sigo_protocol::terminals::v1::InboxQuickReplyInput>,
    ) {
    }
}

/// Minimal live terminal status snapshot used by screen monitoring and answered-request identity.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalStatusSnapshot {
    pub state: Option<AgentStatusState>,
    pub status_ms: Option<u64>,
    pub turn: u64,
}

/// Host facts gathered for `ConversationsService/GetCallerContext`.
#[derive(Debug, Clone)]
pub struct NativeCallerPane {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
    pub agent: Option<String>,
    pub foreground_pid: Option<u32>,
    pub created_at: Option<u64>,
}

#[derive(Debug, Clone, Default)]
pub struct NativeCallerInput {
    pub is_native_unix: bool,
    pub environment_id: Option<String>,
    pub account_id: Option<String>,
    pub service_origin: Option<String>,
    pub pane: Option<NativeCallerPane>,
}

/// Constructor configuration for Conversations (no ambient path discovery outside the daemon).
#[derive(Debug, Clone)]
pub struct ConversationsConfig {
    pub claude_home: PathBuf,
    pub codex_reports_dir: PathBuf,
    pub bridges_dir: PathBuf,
    pub state_dir: PathBuf,
    pub agy_home: PathBuf,
}

impl ConversationsConfig {
    pub fn new(claude_home: PathBuf, codex_reports_dir: PathBuf, bridges_dir: PathBuf) -> Self {
        let state_dir = codex_reports_dir
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_default();
        Self {
            claude_home,
            codex_reports_dir,
            bridges_dir,
            state_dir,
            agy_home: crate::resolve_agy_home(),
        }
    }

    pub fn adapter_paths(&self) -> crate::AdapterPaths {
        crate::AdapterPaths {
            state_dir: self.state_dir.clone(),
            claude_home: self.claude_home.clone(),
            agy_home: self.agy_home.clone(),
            hook_reports_dir: self.codex_reports_dir.clone(),
        }
    }
}

/// Conversations owns no SQLite database; this empty plan lets hosts aggregate schema plans.
pub fn schema_plan() -> sigo_store::SchemaPlan {
    sigo_store::SchemaPlan {
        namespace: "conversations",
        migrations: &[],
    }
}

/// Public resolution handle used by the daemon composition root and explainers.
#[derive(Clone)]
pub struct ConversationCatalog {
    pub(crate) config: ConversationsConfig,
    terminal: Arc<dyn TerminalInputPort>,
    chat_adapters: Arc<crate::ChatAdapterRegistry>,
}

impl ConversationCatalog {
    pub fn new(config: ConversationsConfig, terminal: Arc<dyn TerminalInputPort>) -> Self {
        Self {
            config,
            terminal,
            chat_adapters: Arc::new(crate::ChatAdapterRegistry::with_builtin_adapters()),
        }
    }

    pub async fn resolve_caller_context(
        &self,
        input: NativeCallerInput,
    ) -> (GetCallerContextResponse, Option<u64>) {
        crate::rpc::terminal::resolve_caller_context(
            &self.config,
            &self.terminal,
            &self.chat_adapters,
            input,
        )
        .await
    }

    pub async fn caller_conversation(
        &self,
        pane: &NativeCallerPane,
        terminal: &TerminalRef,
    ) -> Option<CallerConversation> {
        crate::rpc::terminal::caller_conversation(
            &self.config,
            &self.terminal,
            &self.chat_adapters,
            pane,
            terminal,
        )
        .await
    }

    /// Synchronous lookup helper for the explainer pipeline.
    pub fn claude_session_id(&self, pid: Option<u32>) -> Result<String, UnavailableReason> {
        crate::claude::resolve_claude_conversation(&self.config.claude_home, pid)
            .map(|conversation| conversation.session_id)
    }

    pub async fn resolve_chat(&self, facts: &TerminalFacts) -> crate::ResolvedConversation {
        let paths = self.config.adapter_paths();
        self.chat_adapters.resolve(facts, &paths).await
    }
}

/// Public service handle implementing the generated `ConversationsService` trait.
#[derive(Clone)]
pub struct Conversations {
    pub(crate) config: ConversationsConfig,
    pub(crate) terminal: Arc<dyn TerminalInputPort>,
    pub(crate) inbox: Arc<dyn InboxSeenPort>,
    pub(crate) access: Arc<dyn ConversationAccessPort>,
    pub(crate) context: Arc<dyn CallerContextPort>,
    pub(crate) chat_adapters: Arc<crate::ChatAdapterRegistry>,
}

impl Conversations {
    pub fn new(
        config: ConversationsConfig,
        terminal: Arc<dyn TerminalInputPort>,
        inbox: Arc<dyn InboxSeenPort>,
        access: Arc<dyn ConversationAccessPort>,
        context: Arc<dyn CallerContextPort>,
    ) -> Self {
        Self {
            config,
            terminal,
            inbox,
            access,
            context,
            chat_adapters: Arc::new(crate::ChatAdapterRegistry::with_builtin_adapters()),
        }
    }

    pub fn with_chat_adapters(mut self, chat_adapters: Arc<crate::ChatAdapterRegistry>) -> Self {
        self.chat_adapters = chat_adapters;
        self
    }

    pub fn chat_adapters(&self) -> Arc<crate::ChatAdapterRegistry> {
        Arc::clone(&self.chat_adapters)
    }

    pub fn catalog(&self) -> ConversationCatalog {
        ConversationCatalog {
            config: self.config.clone(),
            terminal: Arc::clone(&self.terminal),
            chat_adapters: Arc::clone(&self.chat_adapters),
        }
    }

    pub fn resolve_claude_home() -> PathBuf {
        crate::resolve_claude_home()
    }
}
