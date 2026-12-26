//! Native values exchanged between peer operations and local services.

use std::borrow::Cow;

use sigo_types::id::{CoreId, EnvironmentId, PaneId, SpaceId, TabId, TerminalId};

#[derive(Clone)]
pub(crate) struct Target {
    pub service_origin: String,
    pub environment_id: EnvironmentId,
    pub generation: String,
    pub bearer: String,
}

#[derive(Default)]
pub(crate) struct RemoteStatus {
    pub protocol_version: u32,
    pub app_version: String,
    pub features: Vec<String>,
    pub allow_remote_writes: bool,
}

#[derive(Debug, Clone)]
pub enum RemoteResult<T> {
    Ready(T),
    Pending { code: String, expires_at_ms: i64 },
    Error(Cow<'static, str>),
}

#[derive(Debug, Clone)]
pub struct TerminalReference {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
}

pub struct EnvironmentCatalog {
    pub environment_id: EnvironmentId,
    pub name: String,
    pub targets: Vec<CatalogTarget>,
}

pub struct CatalogTarget {
    pub id: CoreId,
    pub name: String,
    pub socket_path: String,
    pub status: String,
    pub spaces: Vec<CatalogSpace>,
    pub terminals: Vec<CatalogTerminal>,
}

pub struct CatalogSpace {
    pub id: SpaceId,
    pub name: String,
    pub checkout_directory: String,
    pub tabs: Vec<CatalogTab>,
}

pub struct CatalogTab {
    pub id: TabId,
    pub name: String,
    pub panes: Vec<CatalogPane>,
}

pub struct CatalogPane {
    pub id: PaneId,
    pub name: String,
    pub terminal_id: TerminalId,
}

pub struct CatalogTerminal {
    pub terminal_id: TerminalId,
    pub name: String,
    pub title: String,
    pub state: String,
}

pub struct ReadScreen {
    pub reference: Option<TerminalReference>,
    pub lines: u32,
}

#[derive(Debug, Clone)]
pub struct AgentRequest {
    pub reference: Option<TerminalReference>,
    pub created_at: u64,
    pub turn: u64,
    pub blocked_at: u64,
}

#[derive(Debug, Clone, Copy)]
pub enum AgentState {
    Blocked,
    Working,
    Done,
    Idle,
    Error,
    Unknown(i32),
}

#[derive(Debug, Clone, Copy)]
pub enum InboxGroup {
    Attention,
    Done,
    Active,
    Idle,
    Unknown(i32),
}

#[derive(Debug, Clone)]
pub struct AgentEntry {
    pub reference: Option<TerminalReference>,
    pub created_at: Option<u64>,
    pub group: InboxGroup,
    pub state: AgentState,
    pub title: String,
    pub agent: String,
    pub kind: String,
    pub message: Option<String>,
    pub progress: Option<u32>,
    pub since: Option<u64>,
    pub turn: u64,
    pub parent: Option<TerminalReference>,
    pub detached: bool,
    pub cwd: String,
    pub request: Option<AgentRequest>,
    pub pinned: bool,
}

pub struct AgentList {
    pub entries: Vec<AgentEntry>,
    pub error_code: String,
}

pub struct WaitAgent {
    pub reference: Option<TerminalReference>,
    pub created_at: Option<u64>,
    pub timeout_ms: u64,
}

#[derive(Debug, Clone, Copy)]
pub enum AgentEventKind {
    Agent,
    Done,
    Error,
    Unknown(i32),
}

pub struct AgentEvent {
    pub kind: AgentEventKind,
    pub entry: Option<AgentEntry>,
    pub error_code: String,
}

#[derive(Debug, Clone)]
pub enum ReplyInput {
    Key(String),
    Text(String),
    Unknown(i32, String),
}

#[derive(Debug, Clone)]
pub struct ReplyAgent {
    pub request: Option<AgentRequest>,
    pub input: ReplyInput,
}

#[derive(Debug, Clone, Default)]
pub struct AgentReply {
    pub status: String,
    pub error_code: String,
    pub agent: Option<AgentEntry>,
}

#[derive(Clone)]
pub struct StopAgent {
    pub reference: Option<TerminalReference>,
    pub created_at: Option<u64>,
    pub turn: u64,
    pub state: AgentState,
    pub since: Option<u64>,
}

#[derive(Debug, Clone, Default)]
pub struct AgentStopped {
    pub stopped: bool,
    pub error_code: String,
}

#[derive(Clone)]
pub struct SendInput {
    pub reference: Option<TerminalReference>,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, Default)]
pub struct InputSent {
    pub accepted: bool,
    pub error_code: String,
}

#[derive(Clone)]
pub struct ExecProgram {
    pub reference: Option<TerminalReference>,
    pub argv: Vec<String>,
    pub timeout_seconds: u32,
}

#[derive(Debug, Clone, Default)]
pub struct ProgramOutput {
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub truncated: bool,
    pub error_code: String,
}
