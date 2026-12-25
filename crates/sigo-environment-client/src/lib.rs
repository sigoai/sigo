//! Layer 3 desktop client for Sigo Environments (ADR-0087).
//!
//! Reuses `sigo-host-core::LocalDaemonClient`, `sigo-channel::MuxSession::open_local_unix`, and
//! `sigo-rpc::RpcClient` on the local transport path, driven by the sans-IO
//! `sigo-environment-machine` with structured concurrency (`TaskTracker` + `CancellationToken`).
//! Generated `sigo-protocol` types are translated strictly inside a private edge module and never
//! appear in the public API.

pub mod bots;
pub mod carrier;
mod client;
pub mod conversations_port;
pub mod core_mgmt;
pub mod daemon_host;
pub mod files;
pub mod inbox_handoff;
mod live_preview;
pub mod metrics;
pub mod model_access;
mod proto_edge;
pub mod reconnect;
pub mod transport;
mod types;
pub mod worktree;

pub use bots::{
    BotAvatarInfo, BotInboxEntryInfo, BotInboxInfo, BotSummaryInfo, BotsListInfo, BotsStreamEvent,
    BotsStreamPort,
};
pub use carrier::{
    CARRIER_SERVICE_TABLE, CarrierAllowedCall, CarrierDenial, CarrierEvent, CarrierEventSink,
    CarrierOpenOutcome, CarrierOpenRequest, CarrierProxy, CarrierServicePolicy,
    MAX_CARRIER_STREAMS, classify_open_header, classify_service, parse_rpc_service_name,
};
pub use client::EnvironmentClient;
pub use conversations_port::{
    ConversationsChannelReceiverPort, ConversationsChannelSenderPort, ConversationsChannelStream,
};
pub use core_mgmt::{
    AccountLinkStatusInfo, CoreCandidateInfo, CoreLogEntryInfo, CorePowerEvent, CorePowerReport,
    CorePowerStatus, CoreReportInfo, CoreSelectOutcomeInfo, CoreSourceInfo, CoreStateSnapshot,
    DirectoryFreshnessKind, EnvironmentDirectoryInfo, EnvironmentStreamCursor,
    EnvironmentStreamEvent, EnvironmentStreamPort, HostDaemonStatusInfo, LinkedAccountSummary,
    LocalCoreStatusInfo, LocalEnvironmentInfo, PrepareRestartInfo, ProjectedCoreDirectoryInfo,
    ProjectedMachineTargetInfo, ProjectedShellCompletionInfo, ProjectedTerminalInfo,
    ProjectedTerminalProgramInfo, ProjectedTerminalScratchInfo, ReadyExplainer,
};
pub use daemon_host::{
    DaemonHostCoordinator, DaemonHostPort, DaemonHostSnapshot, StartupHealthSummary,
};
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
    InboxDisplayEntryInfo, InboxDisplaySnapshotInfo, InboxDisplayStreamEvent,
    InboxDisplayStreamPort, InboxEntryDetail, InboxFallbackTerminalInfo, InboxHandoffInfo,
    InboxMarkActionKind, InboxMarkInfo, InboxMarkTarget, InboxPermissionOptionInfo,
    InboxPermissionPromptInfo, InboxSnapshotInfo, InboxStreamEvent, InboxStreamPort,
    OperationApprovalDecisionKind, OperationApprovalInfo, OperationApprovalStateKind,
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
pub use reconnect::{ClientConnectionLogEntry, CoreHealthSnapshot};
pub use sigo_environment_machine::{
    BackoffConfig, ComputerServicePhase, Convergence, CoreDisconnectCause, CoreHealthConfig,
    CoreHealthEvent, CoreHealthKind, DaemonEvent, DaemonHolder, DisconnectReason, HostActivity,
    HostDaemonObservation, LoginItemMachine, LoginItemPolicy, QUIT_ONLINE_CONFIRMATION_MESSAGE,
    QuitPolicy, ServingDaemon, TrayStatusProjection, decide_convergence, evaluate_quit_policy,
    project_tray_status,
};
pub use sigo_host_core::SocketEndpoint;
pub use transport::local::{
    LocalUnixConnector, default_local_state_dir, resolve_local_socket_endpoint,
};
pub use transport::relay::{RelayConnector, RelayCredentialPort};
pub use transport::{
    ActivityStreamPort, BoxFuture, CarrierStreamPort, ChannelClose, EnvironmentConnectionPort,
    EnvironmentConnector, RecordsStreamPort, RpcResponseStreamPort,
};
pub use types::{
    CarrierStreamPriority, CatalogPaneInfo, CatalogSpaceInfo, CatalogTabInfo, CatalogTargetInfo,
    CatalogTerminalInfo, CoreHealth, CreateTerminalSpec, DaemonDescriptorInfo, DaemonDiagnostics,
    DaemonStatus, DegradedCapabilityInfo, DeviceAccessInfo, EnvironmentCatalog,
    EnvironmentClientError, EnvironmentClientOptions, EnvironmentConnectionSnapshot,
    EnvironmentDevicesInfo, EnvironmentInbox, HelloInfo, InboxEntryInfo, LayoutEditOutcome,
    LayoutSnapshot, LinkAccountResult, PendingDeviceApprovalInfo, RelayAccessInfo, RelayTarget,
    RevokedDeviceInfo, TerminalStreamPriority, TransportTarget, VersionMismatchInfo,
};
pub use worktree::{
    AgentAvailabilityInfo, AgentPresetAvailabilityInfo, EnterWorktreeChoice, EnterWorktreeInfo,
    ScratchSummonTarget, ScratchTerminalInfo, WorktreeBranchPlanInfo, WorktreeBranchPlanKindInfo,
    WorktreeCatalogInfo, WorktreeCatalogKindInfo, WorktreeCheckoutInfo, WorktreeIntentInfo,
    WorktreeIntentKindInfo, WorktreeRemovalInfo, WorktreeRemovalRefusalInfo, WorktreeRemovalStep,
    WorktreeSourceInfo, WorktreeSpaceRefInfo,
};
