//! Layer 3 desktop client for Sigo Environments (ADR-0087).
//!
//! Reuses `sigo-daemon-client::LocalDaemonClient`, `sigo-channel::MuxSession::open_local_unix`, and
//! `sigo-rpc::RpcClient` on the local transport path, driven by the sans-IO
//! `sigo-environment-machine` with structured concurrency (`TaskTracker` + `CancellationToken`).
//! Generated `sigo-protocol` types are translated strictly inside a private edge module and never
//! appear in the public API.

pub mod add_phone;
mod bots;
mod carrier;
mod client;
mod connectors;
mod core_mgmt;
mod desktop_relay;
mod error;
mod files;
mod inbox_handoff;
mod lending;
mod live_preview;
mod metrics;
mod model_access;
pub mod owner_devices;
mod power;
mod proto_edge;
mod reconnect;
mod target;
#[cfg(feature = "test-support")]
mod test_support;
mod transport;
mod types;
mod window;
mod worktree;

pub use bots::{
    BotAvatarInfo, BotCardAskInfo, BotInboxInfo, BotSummaryInfo, BotTasksInfo, BotWorkInfo,
    BotsStreamEvent, BotsStreamPort, FirstBotInfo, LocalTaskDecisionsInfo, LocalTaskInboxEntryInfo,
    LocalTaskWaitKind, TaskDecisionInfo,
};
pub use carrier::{
    CARRIER_SERVICE_TABLE, CarrierAllowedCall, CarrierDenial, CarrierEvent, CarrierEventSink,
    CarrierOpenOutcome, CarrierOpenRequest, CarrierProxy, CarrierServicePolicy,
    MAX_CARRIER_STREAMS, classify_open_header, classify_service, parse_rpc_service_name,
};
pub use client::{EnvironmentClient, jitter_seed};
pub use connectors::{
    ConnectionInfo, ConnectionLevel, ConnectionState, ConnectionUseInfo, ConnectorsInfo,
    DisconnectConnectorInfo, ManualRevocationInfo,
};
pub use core_mgmt::{
    AccountLinkStatusInfo, CoreCandidateInfo, CoreLogEntryInfo, CorePowerEvent, CorePowerReport,
    CorePowerStatus, CoreReportInfo, CoreSelectOutcomeInfo, CoreSourceInfo, CoreStateSnapshot,
    DirectoryFreshnessKind, EnvironmentDirectoryInfo, EnvironmentStreamCursor,
    EnvironmentStreamEvent, HostDaemonStatusInfo, LinkedAccountSummary, LocalCoreStatusInfo,
    LocalEnvironmentInfo, PrepareRestartInfo, ProjectedCoreDirectoryInfo,
    ProjectedMachineTargetInfo, ProjectedShellCompletionInfo, ProjectedTerminalInfo,
    ProjectedTerminalProgramInfo, ProjectedTerminalScratchInfo, ReadyExplainer,
};
pub use desktop_relay::{DesktopRelay, RelayAccountPort, RemoteAccess, end_trust_on, watch_relay};
pub use error::{CallError, ChannelError, EnvironmentClientError};
pub use files::{
    FilesAgentWriteInfo, FilesChangeEntryInfo, FilesChangeStatusInfo, FilesChangesSnapshotInfo,
    FilesDiffBodyInfo, FilesDiffHunkInfo, FilesDiffHunkLineInfo, FilesDiffLineKindInfo,
    FilesDiffMetaInfo, FilesDiffStatusInfo, FilesDirEntryInfo, FilesEntryKindInfo,
    FilesFileKindInfo, FilesHelloInfo, FilesReadDiffResult, FilesReadFileMetaInfo,
    FilesReadFileResult, FilesReadPurpose, FilesRootInfo, FilesRootKindInfo, FilesSearchBatchInfo,
    FilesSearchEntryInfo, FilesSearchMatchSpanInfo, FilesSearchStreamPort, FilesTarget,
    FilesTerminalResolveModeInfo, FilesTerminalSource, FilesTerminalTarget,
    FilesTerminalTargetKind, FilesWatchChangesEvent, FilesWatchChangesStreamPort, FilesWatchEvent,
    FilesWatchEventKindInfo, FilesWatchFileChangeInfo, FilesWatchStreamPort, ListDirInfo,
    OpenRootForFileInfo, ResolveTerminalPathInfo,
};
pub use inbox_handoff::{
    ExplainerOperationApprovalInfo, HandoffFocusTarget, InboxAgentRequestInfo, InboxCursorInfo,
    InboxDisplayEntryInfo, InboxDisplaySnapshotInfo, InboxDisplayStreamEvent, InboxEntryDetail,
    InboxFallbackTerminalInfo, InboxHandoffInfo, InboxLoanInfo, InboxMarkActionKind, InboxMarkInfo,
    InboxMarkTarget, InboxPermissionOptionInfo, InboxPermissionPromptInfo, InboxSnapshotInfo,
    InboxStreamEvent, InboxStreamPort, OperationApprovalDecisionKind, OperationApprovalInfo,
    OperationApprovalStateKind,
};
pub use lending::{
    CannotLendReason, LendableInfo, LendingBotInfo, PermissionMode, TerminalLoanInfo,
};
pub use live_preview::{LivePreviewOffer, LivePreviewRenewal, LivePreviewTerminal};
pub use metrics::{EnvironmentClientMetrics, snapshot as environment_client_metrics_snapshot};
pub use model_access::{
    CoalescedQuotaEventInfo, CodingPlanChoiceInfo, CodingPlanChoicesInfo,
    CodingPlanModelChoiceInfo, CodingPlanReadinessInfo, CodingPlanSignInTerminalRefInfo,
    ConnectCustomEndpointSpec, ConnectModelCredentialInfo, ConnectModelCredentialSpec,
    DetectCliAgentsInfo, DetectedCliAgentInfo, DisconnectModelCredentialInfo,
    DiscoverCustomModelsInfo, DiscoverCustomModelsSpec, ModelAccessOverviewInfo,
    ModelCredentialBalanceInfo, ModelCredentialSummaryInfo, ModelQuotaInfo, ModelReadinessFixInfo,
    ModelReadinessInfo, ModelSlotConfigInfo, ModelSlotTargetInfo, QuotaWindowStateInfo,
    RecheckModelCredentialInfo, ReplaceModelCredentialInfo, ReplaceModelCredentialSpec,
    StartCodingPlanSignInInfo, UpdateModelSlotsInfo, UpdateModelSlotsSpec,
};
pub use power::{PowerEventStream, PowerEvents, PowerMonitor};
pub use reconnect::{ClientConnectionLogEntry, CoreHealthSnapshot};
pub use sigo_environment_machine::{
    BackoffConfig, Convergence, CoreDisconnectCause, CoreHealthConfig, CoreHealthEvent,
    CoreHealthKind, DisconnectReason, HostActivity, HostDaemonObservation, LoginItemMachine,
    LoginItemPolicy, ServingDaemon, decide_convergence,
};
pub use sigo_host_state::SocketEndpoint;
pub use sigo_types::error::ErrorKind;
pub use target::{ComputerOrigin, ConnectedCoreHandle, CoreLocation, ReachableComputer};
#[cfg(feature = "test-support")]
pub use test_support::{
    ConnectedFakeHost, FakeHost, HandoffReport, handoff_reply, local_environment_reply,
};
pub use transport::local::{
    LocalUnixConnector, default_local_state_dir, resolve_local_socket_endpoint,
};
pub use transport::relay::{RelayConnector, RelayCredentialPort};
pub use transport::rpc::{
    ActivityStream, EnvironmentStream, InboxDisplayStream, UpdateRequestStream,
};
pub use transport::{
    CarrierStreamPort, ChannelClose, EnvironmentConnectionPort, EnvironmentConnector,
    RecordsStreamPort, RpcResponseStreamPort,
};
pub use types::{
    CarrierStreamPriority, CatalogPaneInfo, CatalogSpaceInfo, CatalogTabInfo, CatalogTargetInfo,
    CatalogTerminalInfo, CoreHealth, CreateTerminalSpec, DaemonDescriptorInfo, DaemonDiagnostics,
    DaemonStatus, DegradedCapabilityInfo, DeviceAccessInfo, EnvironmentCatalog,
    EnvironmentClientOptions, EnvironmentConnectionSnapshot, EnvironmentDevicesInfo,
    EnvironmentInbox, HelloInfo, InboxEntryInfo, LayoutEditOutcome, LayoutSnapshot,
    LinkAccountResult, PendingDeviceApprovalInfo, RelayAccessInfo, RelayTarget, RevokedDeviceInfo,
    TerminalStreamPriority, TransportTarget, UpdateStage, VersionMismatchInfo,
};
pub use window::{
    WindowDemand, WindowDemandWatcher, WindowForeground, WindowLifecycleState, WindowWorkGate,
    WindowWorkLease,
};
pub use worktree::{
    AgentAvailabilityInfo, AgentPresetAvailabilityInfo, EnterWorktreeChoice, EnterWorktreeInfo,
    ScratchSummonTarget, ScratchTerminalInfo, WorktreeBranchPlanInfo, WorktreeBranchPlanKindInfo,
    WorktreeCatalogInfo, WorktreeCatalogKindInfo, WorktreeCheckoutInfo, WorktreeIntentInfo,
    WorktreeIntentKindInfo, WorktreeRemovalInfo, WorktreeRemovalRefusalInfo, WorktreeRemovalStep,
    WorktreeSourceInfo, WorktreeSpaceRefInfo,
};
