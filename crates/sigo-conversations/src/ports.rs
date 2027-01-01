//! What the Conversations domain needs from the Host daemon (ADR-0082 section 3).

use std::path::PathBuf;

use herdr_client::session::CoreSession;
use sigo_types::BoxFuture;
use sigo_types::id::{AccountId, CoreId, EnvironmentId, TerminalId};
use tokio::sync::mpsc;

use crate::adapter::{AdapterPaths, TerminalFacts};

/// Why keys or text did not reach a terminal.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InputFailure {
    /// The agent waits for an answer, so core does not type into it.
    Blocked,
    /// The terminal ended, or its core cannot be reached. Nothing was pressed.
    Unavailable,
    /// It may have arrived.
    Unknown,
}

/// A checked terminal address within one Environment.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatTerminal {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
}

/// A terminal as Chat reads it and types into it.
pub trait TerminalPort: Send + Sync {
    fn environment_id(&self) -> BoxFuture<'_, EnvironmentId>;

    /// None when there is no such terminal.
    fn facts<'a>(&'a self, terminal: &'a ChatTerminal) -> BoxFuture<'a, Option<TerminalFacts>>;

    /// The bytes that draw its whole screen, with styles and the cursor. `None` when not all of it can be read: a
    /// part would look like a screen that asks something else.
    fn paint<'a>(&'a self, terminal: &'a ChatTerminal) -> BoxFuture<'a, Option<String>>;

    /// Its text without styles, with up to `lines` of what scrolled off the top.
    fn text<'a>(&'a self, terminal: &'a ChatTerminal, lines: u32) -> BoxFuture<'a, Option<String>>;

    fn keys<'a>(
        &'a self,
        terminal: &'a ChatTerminal,
        keys: Vec<String>,
    ) -> BoxFuture<'a, Result<(), InputFailure>>;

    /// Pastes `text` and presses Enter, with `force` also while the agent waits for an answer. Tells whether the agent
    /// went to work within a few seconds; none when it does not report that.
    fn send<'a>(
        &'a self,
        terminal: &'a ChatTerminal,
        text: String,
        force: bool,
    ) -> BoxFuture<'a, Result<Option<bool>, InputFailure>>;

    /// Interrupts the agent and tells whether it stopped.
    fn stop<'a>(&'a self, terminal: &'a ChatTerminal) -> BoxFuture<'a, Result<bool, InputFailure>>;

    /// Says when core reports something new about the terminal. It ends when the receiver is dropped.
    fn changes<'a>(&'a self, terminal: &'a ChatTerminal) -> BoxFuture<'a, mpsc::Receiver<()>>;

    /// Saves an image where the terminal's programs can read it, and gives its path as a shell argument.
    fn save_image<'a>(
        &'a self,
        terminal: &'a ChatTerminal,
        media_type: &'a str,
        data: &'a [u8],
    ) -> BoxFuture<'a, Result<String, InputFailure>>;
}

/// The Inbox answers the same requests by Quick reply, so the two know of each other.
pub trait InboxPort: Send + Sync {
    /// This device is about to answer. Quick replies to this terminal wait until the guard is dropped.
    fn answering<'a>(
        &'a self,
        terminal: &'a ChatTerminal,
        session_id: &'a sigo_types::id::WorkbenchSession,
    ) -> BoxFuture<'a, Box<dyn Send + 'a>>;

    /// This device typed into the terminal.
    fn typed<'a>(
        &'a self,
        terminal: &'a ChatTerminal,
        session_id: &'a sigo_types::id::WorkbenchSession,
    ) -> BoxFuture<'a, ()>;

    /// This device answered the request the terminal has waited on since `blocked_at`.
    fn answered<'a>(
        &'a self,
        terminal: &'a ChatTerminal,
        turn: u64,
        blocked_at: u64,
        session_id: &'a sigo_types::id::WorkbenchSession,
    ) -> BoxFuture<'a, ()>;
}

/// What the device behind a session may do, and its name.
pub trait AccessPort: Send + Sync {
    fn may_type<'a>(
        &'a self,
        session_id: &'a sigo_types::id::WorkbenchSession,
    ) -> BoxFuture<'a, bool>;
    /// As people know it: "MacBook Pro". Empty when it has none.
    fn device_name<'a>(
        &'a self,
        session_id: &'a sigo_types::id::WorkbenchSession,
    ) -> BoxFuture<'a, String>;
}

/// What the service for the Attempts of Bots needs beside the terminals themselves.
pub trait AttemptPort: Send + Sync {
    /// The process of the Runtime that this daemon started, the only one that may call.
    fn runtime_pid(&self) -> Option<u32>;

    /// Every core of this computer that answers.
    fn cores(&self) -> BoxFuture<'_, Vec<(CoreId, CoreSession)>>;

    /// One core of this computer. None when it does not answer.
    fn core<'a>(&'a self, core: &'a CoreId) -> BoxFuture<'a, Option<CoreSession>>;

    /// The agents that `Agents` lists, with their titles. Bot and Scratch terminals are not in it.
    fn agents(&self) -> BoxFuture<'_, Vec<(ChatTerminal, String)>>;

    /// The Remote machine that holds a core. None for a core of this computer.
    fn machine_of<'a>(&'a self, terminal: &'a ChatTerminal) -> BoxFuture<'a, Option<String>>;
}

/// Host-side native caller attribution input (daemon adapter).
pub trait CallerContextPort: Send + Sync {
    fn native_caller_input(
        &self,
        peer: sigo_types::peer::PeerCredentials,
    ) -> BoxFuture<'_, NativeCallerInput>;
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
    pub environment_id: Option<EnvironmentId>,
    pub account_id: Option<AccountId>,
    pub service_origin: Option<String>,
    pub pane: Option<NativeCallerPane>,
}

/// Conversations owns no SQLite database; this empty plan lets hosts aggregate schema plans.
pub fn schema_plan() -> sigo_store::SchemaPlan {
    sigo_store::SchemaPlan {
        namespace: "conversations",
        migrations: &[],
    }
}

fn agent_home(variables: &[&str], folder: &str) -> PathBuf {
    let variable = |name: &&str| std::env::var_os(name).filter(|value| !value.is_empty());
    variables.iter().find_map(variable).map_or_else(
        || PathBuf::from(variable(&"HOME").unwrap_or_default()).join(folder),
        PathBuf::from,
    )
}

/// `SIGO_CLAUDE_HOME`, or `~/.claude`.
pub fn resolve_claude_home() -> PathBuf {
    agent_home(&["SIGO_CLAUDE_HOME"], ".claude")
}

/// `SIGO_CODEX_HOME`, Codex's own `CODEX_HOME`, or `~/.codex`.
fn resolve_codex_home() -> PathBuf {
    agent_home(&["SIGO_CODEX_HOME", "CODEX_HOME"], ".codex")
}

/// `OpenCode` follows the XDG folders on every system.
fn opencode_folder(own: &str, shared: &str, folder: &str) -> PathBuf {
    let own = std::env::var_os(own).filter(|value| !value.is_empty());
    own.map_or_else(
        || agent_home(&[shared], folder).join("opencode"),
        PathBuf::from,
    )
}

impl AdapterPaths {
    /// `reports` is where the hooks of launched agents write.
    pub fn new(claude_home: PathBuf, reports: PathBuf) -> Self {
        Self {
            claude_home,
            codex_home: resolve_codex_home(),
            agy_home: crate::agy::resolve::resolve_agy_home(),
            opencode_data: opencode_folder("SIGO_OPENCODE_DATA", "XDG_DATA_HOME", ".local/share"),
            opencode_config: opencode_folder("SIGO_OPENCODE_CONFIG", "XDG_CONFIG_HOME", ".config"),
            reports,
        }
    }
}
