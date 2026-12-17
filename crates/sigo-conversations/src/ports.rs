//! Narrow ports and public DTOs for the Conversations domain (ADR-0082 section 3).

use std::any::Any;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;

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

/// Everything Conversations needs from the host runtime to drive an agent terminal.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TerminalFacts {
    pub app: Option<String>,
    pub working: bool,
    pub pid: Option<u32>,
    pub remote_machine: bool,
    pub codex_chat: Option<String>,
    pub claude_chat: Option<String>,
}

impl TerminalFacts {
    pub fn with_state(self, state: Option<&str>) -> Self {
        let working = state == Some("working");
        Self { working, ..self }
    }
}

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
    fn native_caller_input<'a>(
        &'a self,
        peer: Arc<dyn Any + Send + Sync>,
    ) -> PortFuture<'a, NativeCallerInput>;
}

/// Terminal input, transcription, and file-placement port (implemented by the daemon adapter).
pub trait TerminalInputPort: Send + Sync {
    fn environment_id(&self) -> String;

    fn resolve_terminal_facts<'a>(
        &'a self,
        reference: &'a TerminalRef,
    ) -> PortFuture<'a, Option<TerminalFacts>>;

    fn read_terminal_text<'a>(
        &'a self,
        reference: &'a TerminalRef,
    ) -> PortFuture<'a, Option<String>>;

    fn send_chat_message<'a>(
        &'a self,
        reference: &'a TerminalRef,
        text: String,
    ) -> PortFuture<'a, Result<(), SendFailureReason>>;

    fn stop_turn<'a>(
        &'a self,
        reference: &'a TerminalRef,
    ) -> PortFuture<'a, Result<(), StopFailureReason>>;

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
}

impl ConversationsConfig {
    pub fn new(claude_home: PathBuf, codex_reports_dir: PathBuf, bridges_dir: PathBuf) -> Self {
        Self {
            claude_home,
            codex_reports_dir,
            bridges_dir,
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
}

impl ConversationCatalog {
    pub fn new(config: ConversationsConfig, terminal: Arc<dyn TerminalInputPort>) -> Self {
        Self { config, terminal }
    }

    pub async fn resolve_caller_context(
        &self,
        input: NativeCallerInput,
    ) -> (GetCallerContextResponse, Option<u64>) {
        crate::rpc::terminal::resolve_caller_context(&self.config, &self.terminal, input).await
    }

    pub async fn caller_conversation(
        &self,
        pane: &NativeCallerPane,
        terminal: &TerminalRef,
    ) -> Option<CallerConversation> {
        crate::rpc::terminal::caller_conversation(&self.config, &self.terminal, pane, terminal)
            .await
    }

    /// Synchronous lookup helper for the explainer pipeline.
    pub fn claude_session_id(&self, pid: Option<u32>) -> Result<String, UnavailableReason> {
        crate::claude::resolve_claude_conversation(&self.config.claude_home, pid)
            .map(|conversation| conversation.session_id)
    }

    pub fn codex_report_path(&self, token: &str) -> Option<PathBuf> {
        crate::codex::codex_report_path(&self.config.codex_reports_dir, token)
    }

    pub fn codex_session_id(&self, report_path: &Path) -> Result<String, UnavailableReason> {
        crate::codex::resolve_codex_conversation(report_path)
            .map(|conversation| conversation.session_id)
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
        }
    }

    pub fn catalog(&self) -> ConversationCatalog {
        ConversationCatalog::new(self.config.clone(), Arc::clone(&self.terminal))
    }

    pub fn resolve_claude_home() -> PathBuf {
        crate::resolve_claude_home()
    }
}
