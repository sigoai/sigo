use sigo_types::id::{CoreId, EnvironmentId, ExplainerId, PaneId, TerminalId};

#[derive(Clone, Debug, PartialEq)]
pub enum EnvironmentEvent {
    Snapshot(EnvironmentSnapshot),
    Delta(EnvironmentDelta),
    Status(EnvironmentStatusUpdate),
    CaughtUp(EnvironmentTopicCursor),
    ExplainerReady(EnvironmentExplainerReady),
}

#[derive(Clone, Debug, PartialEq)]
pub enum TerminalLifecycle {
    Live,
    Finished,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LocalCoreConnectionState {
    Unspecified,
    Connecting,
    Connected,
    Reconnecting,
    Unreachable,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DirectoryFreshness {
    Unspecified,
    Fresh,
    Stale,
    Syncing,
}
#[derive(Clone, Debug, PartialEq)]
pub struct ProjectedTerminalProgram {
    pub key: String,
    pub name: String,
    pub agent: bool,
}
#[derive(Clone, Debug, PartialEq)]
pub struct ProjectedTerminalScratch {
    pub root: String,
    pub foreground_busy: Option<bool>,
}
#[derive(Clone, Debug, PartialEq)]
pub struct ProjectedShellCompletion {
    pub pane_id: PaneId,
    pub created_ms: u64,
}
#[derive(Clone, Debug, PartialEq)]
pub struct ProjectedTerminal {
    pub terminal_id: TerminalId,
    pub name: Option<String>,
    pub title: String,
    pub state: TerminalLifecycle,
    pub cwd: Option<String>,
    pub exit_code: Option<i32>,
    pub finished_at_ms: Option<i64>,
    pub program: Option<ProjectedTerminalProgram>,
    pub chat_hook: bool,
    pub scratch: Option<ProjectedTerminalScratch>,
    pub shell_completion: Option<ProjectedShellCompletion>,
}
#[derive(Clone, Debug, PartialEq)]
pub struct ProjectedMachineTarget {
    pub id: CoreId,
    pub name: String,
    pub state: String,
    pub raw_state: Option<String>,
    pub since_ms: Option<i64>,
    pub why: Option<String>,
    pub host: Option<String>,
    pub version: Option<String>,
    pub generation: Option<u64>,
    pub last_synced_at_ms: Option<i64>,
    pub expected_id: Option<CoreId>,
    pub actual_id: Option<CoreId>,
}
#[derive(Clone, Debug, PartialEq)]
pub struct ProjectedCoreDirectory {
    pub core_id: CoreId,
    pub name: String,
    pub machine: Option<ProjectedMachineTarget>,
    pub freshness: DirectoryFreshness,
    pub terminals: Vec<ProjectedTerminal>,
}
#[derive(Clone, Debug, PartialEq)]
pub struct LocalCoreStatus {
    pub state: LocalCoreConnectionState,
    pub generation: u64,
    pub freshness: DirectoryFreshness,
    pub last_synced_at_ms: Option<i64>,
    pub last_error_stage: Option<String>,
    pub last_error_code: Option<String>,
    pub attempt: Option<u32>,
    pub next_retry_at_ms: Option<i64>,
    pub suspended: Option<bool>,
    pub last_recovered_at_ms: Option<i64>,
}
#[derive(Clone, Debug, PartialEq)]
pub struct EnvironmentDirectory {
    pub environment_id: EnvironmentId,
    pub name: String,
    pub freshness: DirectoryFreshness,
    pub core_status: Option<LocalCoreStatus>,
    pub cores: Vec<ProjectedCoreDirectory>,
}
#[derive(Clone, Debug, PartialEq)]
pub struct EnvironmentTopicCursor {
    pub generation: String,
    pub seq: u64,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EnvironmentSnapshotReason {
    Unspecified,
    Initial,
    Resync,
    Lagged,
    Reconnect,
    Missed,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MachineTargetConnectionState {
    Unspecified,
    Connected,
    Reconnecting,
    Unreachable,
    IdentityMismatch,
}
#[derive(Clone, Debug, PartialEq)]
pub struct MachineTargetStatus {
    pub id: CoreId,
    pub name: String,
    pub source_core_id: CoreId,
    pub state: MachineTargetConnectionState,
    pub raw_state: Option<String>,
    pub freshness: DirectoryFreshness,
    pub since_ms: Option<i64>,
    pub why: Option<String>,
    pub host: Option<String>,
    pub version: Option<String>,
    pub generation: Option<u64>,
    pub last_synced_at_ms: Option<i64>,
    pub expected_id: Option<CoreId>,
    pub actual_id: Option<CoreId>,
}
#[derive(Clone, Debug, PartialEq)]
pub struct EnvironmentSnapshot {
    pub revision: u64,
    pub generation: u64,
    pub reason: EnvironmentSnapshotReason,
    pub incarnation: Option<String>,
    pub directory: Option<EnvironmentDirectory>,
    pub local_core: Option<LocalCoreStatus>,
    pub machines: Vec<MachineTargetStatus>,
}
#[derive(Clone, Debug, PartialEq)]
pub struct EnvironmentDelta {
    pub revision: u64,
    pub generation: u64,
    pub core_id: CoreId,
    pub upserts: Vec<ProjectedTerminal>,
    pub removes: Vec<String>,
    pub core: Option<ProjectedCoreDirectory>,
    pub remove_core: bool,
    pub freshness: DirectoryFreshness,
}
#[derive(Clone, Debug, PartialEq)]
pub struct EnvironmentStatusUpdate {
    pub revision: u64,
    pub generation: u64,
    pub local_core: Option<LocalCoreStatus>,
    pub freshness: DirectoryFreshness,
    pub machines: Vec<MachineTargetStatus>,
    pub has_machines: bool,
}
#[derive(Clone, Debug, PartialEq)]
pub struct EnvironmentExplainerReady {
    pub explainer_id: ExplainerId,
    pub version: u32,
    pub title: String,
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
    pub published_at_ms: i64,
    pub has_thumbnail: Option<bool>,
}
