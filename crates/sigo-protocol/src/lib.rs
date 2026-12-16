//! Generated Protobuf control-plane types and service method paths for Sigo (ADR-0072).

pub mod access {
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.access.v1.rs"));
    }
}

pub mod bots {
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.bots.v1.rs"));
    }
}

pub mod connectors {
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.connectors.v1.rs"));
    }
}

pub mod conversations {
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.conversations.v1.rs"));
    }
}

pub mod descriptor;

pub mod environment {
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.environment.v1.rs"));
    }
}

pub mod explainers {
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.explainers.v1.rs"));
    }
}

pub mod files {
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.files.v1.rs"));
    }
}

pub mod layout {
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.layout.v1.rs"));
    }
}

pub mod model_access {
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.model_access.v1.rs"));
    }
}

pub mod notifications {
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.notifications.v1.rs"));
    }
}

pub mod routines {
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.routines.v1.rs"));
    }
}

pub mod rpc {
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.rpc.v1.rs"));
    }
}

pub mod skills {
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.skills.v1.rs"));
    }
}

pub mod terminal {
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.terminal.v1.rs"));
    }
}

pub mod terminals {
    #[allow(clippy::large_enum_variant)]
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.terminals.v1.rs"));
    }
}

pub mod workspaces {
    pub mod v1 {
        include!(concat!(env!("OUT_DIR"), "/sigo.workspaces.v1.rs"));
    }
}

/// Fully qualified RPC method paths for `sigo.access.v1.DeviceAccessService`.
pub const METHOD_DEVICE_ACCESS_REDEEM_GRANT: &str =
    "/sigo.access.v1.DeviceAccessService/RedeemGrant";
pub const METHOD_DEVICE_ACCESS_REDEEM_TICKET: &str =
    "/sigo.access.v1.DeviceAccessService/RedeemTicket";
pub const METHOD_DEVICE_ACCESS_GET_APPROVAL_STATUS: &str =
    "/sigo.access.v1.DeviceAccessService/GetApprovalStatus";
pub const METHOD_DEVICE_ACCESS_LIST_DEVICES: &str =
    "/sigo.access.v1.DeviceAccessService/ListDevices";
pub const METHOD_DEVICE_ACCESS_SET_POLICY: &str = "/sigo.access.v1.DeviceAccessService/SetPolicy";
pub const METHOD_DEVICE_ACCESS_APPROVE_DEVICE: &str =
    "/sigo.access.v1.DeviceAccessService/ApproveDevice";
pub const METHOD_DEVICE_ACCESS_DENY_DEVICE: &str = "/sigo.access.v1.DeviceAccessService/DenyDevice";
pub const METHOD_DEVICE_ACCESS_CONFIRM_DEVICE: &str =
    "/sigo.access.v1.DeviceAccessService/ConfirmDevice";
pub const METHOD_DEVICE_ACCESS_REVOKE_DEVICE: &str =
    "/sigo.access.v1.DeviceAccessService/RevokeDevice";
pub const METHOD_DEVICE_ACCESS_LOGOUT: &str = "/sigo.access.v1.DeviceAccessService/Logout";

/// Fully qualified RPC method paths for `sigo.access.v1.OwnerAccessService`.
pub const METHOD_OWNER_ACCESS_LIST_DEVICES: &str =
    "/sigo.access.v1.OwnerAccessService/ListOwnerDevices";
pub const METHOD_OWNER_ACCESS_SET_POLICY: &str =
    "/sigo.access.v1.OwnerAccessService/SetOwnerPolicy";
pub const METHOD_OWNER_ACCESS_APPROVE_DEVICE: &str =
    "/sigo.access.v1.OwnerAccessService/ApproveOwnerDevice";
pub const METHOD_OWNER_ACCESS_DENY_DEVICE: &str =
    "/sigo.access.v1.OwnerAccessService/DenyOwnerDevice";
pub const METHOD_OWNER_ACCESS_CONFIRM_DEVICE: &str =
    "/sigo.access.v1.OwnerAccessService/ConfirmOwnerDevice";
pub const METHOD_OWNER_ACCESS_REVOKE_DEVICE: &str =
    "/sigo.access.v1.OwnerAccessService/RevokeOwnerDevice";
pub const METHOD_OWNER_ACCESS_RESTORE_DEVICE: &str =
    "/sigo.access.v1.OwnerAccessService/RestoreOwnerDevice";
pub const METHOD_OWNER_ACCESS_ISSUE_TICKET: &str = "/sigo.access.v1.OwnerAccessService/IssueTicket";
pub const METHOD_OWNER_ACCESS_GET_TICKET_STATUS: &str =
    "/sigo.access.v1.OwnerAccessService/GetTicketStatus";
pub const METHOD_OWNER_ACCESS_CANCEL_TICKET: &str =
    "/sigo.access.v1.OwnerAccessService/CancelTicket";

/// Fully qualified RPC method paths for `sigo.bots.v1.BotsService` (served by `sigo-runtime`).
pub const METHOD_BOTS_LIST: &str = "/sigo.bots.v1.BotsService/ListBots";
pub const METHOD_BOTS_CREATE: &str = "/sigo.bots.v1.BotsService/CreateBot";
pub const METHOD_BOTS_GET: &str = "/sigo.bots.v1.BotsService/GetBot";
pub const METHOD_BOTS_UPDATE: &str = "/sigo.bots.v1.BotsService/UpdateBot";
pub const METHOD_BOTS_DELETE: &str = "/sigo.bots.v1.BotsService/DeleteBot";
pub const METHOD_BOTS_GET_DOCUMENT: &str = "/sigo.bots.v1.BotsService/GetBotDocument";
pub const METHOD_BOTS_SAVE_DOCUMENT: &str = "/sigo.bots.v1.BotsService/SaveBotDocument";
pub const METHOD_BOTS_SEND_MESSAGE: &str = "/sigo.bots.v1.BotsService/SendBotMessage";
pub const METHOD_BOTS_STOP_TURN: &str = "/sigo.bots.v1.BotsService/StopBotTurn";
pub const METHOD_BOTS_MARK_READ: &str = "/sigo.bots.v1.BotsService/MarkBotRead";
pub const METHOD_BOTS_ANSWER_DECISION: &str = "/sigo.bots.v1.BotsService/AnswerDecisionCard";
pub const METHOD_BOTS_REPLY_DECISION: &str = "/sigo.bots.v1.BotsService/ReplyDecisionCard";
pub const METHOD_BOTS_STREAM: &str = "/sigo.bots.v1.BotsService/StreamBots";
pub const METHOD_BOTS_COMPACT: &str = "/sigo.bots.v1.BotsService/CompactBotContext";
pub const METHOD_BOTS_LIST_TASKS: &str = "/sigo.bots.v1.BotsService/ListBotTasks";
pub const METHOD_BOTS_CREATE_TASK: &str = "/sigo.bots.v1.BotsService/CreateBotTask";
pub const METHOD_BOTS_UPDATE_TASK: &str = "/sigo.bots.v1.BotsService/UpdateBotTask";
pub const METHOD_BOTS_CORRECT_DELEGATED: &str = "/sigo.bots.v1.BotsService/CorrectDelegatedAnswer";
pub const METHOD_BOTS_UPDATE_POLICY: &str = "/sigo.bots.v1.BotsService/UpdateBotPolicy";
pub const METHOD_BOTS_GET_INBOX: &str = "/sigo.bots.v1.BotsService/GetBotInbox";
pub const METHOD_BOTS_SUBMIT_DELIVERY_PROOF: &str = "/sigo.bots.v1.BotsService/SubmitDeliveryProof";
pub const METHOD_BOTS_LIST_DELIVERY_PROOFS: &str = "/sigo.bots.v1.BotsService/ListDeliveryProofs";
pub const METHOD_BOTS_GET_PROOF_DIFF: &str = "/sigo.bots.v1.BotsService/GetProofDiff";
pub const METHOD_BOTS_OPEN_LIVE_PREVIEW: &str = "/sigo.bots.v1.BotsService/OpenLivePreview";
pub const METHOD_BOTS_WAKE_LIVE_PREVIEW: &str = "/sigo.bots.v1.BotsService/WakeLivePreview";

/// Fully qualified RPC method paths for `sigo.bots.v1.BotSnapshotsService` (served by `sigo-runtime`).
pub const METHOD_BOT_SNAPSHOTS_GET_KEY: &str = "/sigo.bots.v1.BotSnapshotsService/GetSnapshotKey";
pub const METHOD_BOT_SNAPSHOTS_PUBLISH: &str = "/sigo.bots.v1.BotSnapshotsService/PublishSnapshots";
pub const METHOD_BOT_SNAPSHOTS_EXPORT_MIGRATION: &str =
    "/sigo.bots.v1.BotSnapshotsService/ExportMigration";
pub const METHOD_BOT_SNAPSHOTS_IMPORT_MIGRATION: &str =
    "/sigo.bots.v1.BotSnapshotsService/ImportMigration";

/// Fully qualified RPC method paths for `sigo.connectors.v1.ConnectorsService` (served by `sigo-runtime`).
pub const METHOD_CONNECTORS_LIST: &str = "/sigo.connectors.v1.ConnectorsService/ListConnectors";
pub const METHOD_CONNECTORS_OAUTH_START: &str =
    "/sigo.connectors.v1.ConnectorsService/StartConnectorOAuth";
pub const METHOD_CONNECTORS_OAUTH_COMPLETE: &str =
    "/sigo.connectors.v1.ConnectorsService/CompleteConnectorOAuth";
pub const METHOD_CONNECTORS_TOKEN_CONNECT: &str =
    "/sigo.connectors.v1.ConnectorsService/ConnectConnectorToken";
pub const METHOD_CONNECTORS_DISCONNECT: &str =
    "/sigo.connectors.v1.ConnectorsService/DisconnectConnector";
pub const METHOD_CONNECTORS_SET_GRANT: &str =
    "/sigo.connectors.v1.ConnectorsService/SetConnectionGrant";
pub const METHOD_CONNECTORS_EXECUTE: &str =
    "/sigo.connectors.v1.ConnectorsService/ExecuteConnectorTool";
pub const METHOD_CONNECTORS_MCP_INSPECT: &str =
    "/sigo.connectors.v1.ConnectorsService/InspectMcpServer";
pub const METHOD_CONNECTORS_MCP_SAVE: &str = "/sigo.connectors.v1.ConnectorsService/SaveMcpServer";
pub const METHOD_CONNECTORS_MCP_REFRESH: &str =
    "/sigo.connectors.v1.ConnectorsService/RefreshMcpServer";
pub const METHOD_CONNECTORS_MCP_APPROVE_DRIFT: &str =
    "/sigo.connectors.v1.ConnectorsService/ApproveMcpDrift";
pub const METHOD_CONNECTORS_MCP_REMOVE: &str =
    "/sigo.connectors.v1.ConnectorsService/RemoveMcpServer";

/// Fully qualified RPC method paths for `sigo.conversations.v1.ConversationsService`.
pub const METHOD_CONVERSATIONS_CHANNEL: &str =
    "/sigo.conversations.v1.ConversationsService/Channel";
pub const METHOD_CONVERSATIONS_GET_CALLER_CONTEXT: &str =
    "/sigo.conversations.v1.ConversationsService/GetCallerContext";

pub const METHOD_NATIVE_EXPLAINER_EXECUTE: &str =
    "/sigo.conversations.v1.NativeExplainerService/Execute";

/// Fully qualified RPC method paths for `sigo.model_access.v1.ModelAccessService` (served by `sigo-runtime`).
pub const METHOD_MODEL_ACCESS_GET_OVERVIEW: &str =
    "/sigo.model_access.v1.ModelAccessService/GetOverview";
pub const METHOD_MODEL_ACCESS_DETECT_CLI_AGENTS: &str =
    "/sigo.model_access.v1.ModelAccessService/DetectCliAgents";
pub const METHOD_MODEL_ACCESS_UPDATE_SLOTS: &str =
    "/sigo.model_access.v1.ModelAccessService/UpdateSlots";
pub const METHOD_MODEL_ACCESS_CONNECT_CREDENTIAL: &str =
    "/sigo.model_access.v1.ModelAccessService/ConnectCredential";
pub const METHOD_MODEL_ACCESS_CONNECT_CUSTOM_ENDPOINT: &str =
    "/sigo.model_access.v1.ModelAccessService/ConnectCustomEndpoint";
pub const METHOD_MODEL_ACCESS_REPLACE_CREDENTIAL: &str =
    "/sigo.model_access.v1.ModelAccessService/ReplaceCredential";
pub const METHOD_MODEL_ACCESS_RECHECK_CREDENTIAL: &str =
    "/sigo.model_access.v1.ModelAccessService/RecheckCredential";
pub const METHOD_MODEL_ACCESS_DISCONNECT_CREDENTIAL: &str =
    "/sigo.model_access.v1.ModelAccessService/DisconnectCredential";
pub const METHOD_MODEL_ACCESS_GET_CREDENTIAL_BALANCE: &str =
    "/sigo.model_access.v1.ModelAccessService/GetCredentialBalance";
pub const METHOD_MODEL_ACCESS_DISCOVER_CUSTOM_MODELS: &str =
    "/sigo.model_access.v1.ModelAccessService/DiscoverCustomModels";
pub const METHOD_MODEL_ACCESS_GET_QUOTA: &str = "/sigo.model_access.v1.ModelAccessService/GetQuota";
pub const METHOD_MODEL_ACCESS_REPORT_QUOTA: &str =
    "/sigo.model_access.v1.ModelAccessService/ReportQuota";
pub const METHOD_MODEL_ACCESS_CLEAR_QUOTA: &str =
    "/sigo.model_access.v1.ModelAccessService/ClearQuota";
pub const METHOD_MODEL_ACCESS_START_CODING_PLAN_SIGN_IN: &str =
    "/sigo.model_access.v1.ModelAccessService/StartCodingPlanSignIn";

/// Fully qualified RPC method paths for `sigo.notifications.v1.NotificationsService`.
pub const METHOD_NOTIFICATIONS_REGISTER_PUSH: &str =
    "/sigo.notifications.v1.NotificationsService/RegisterPush";
pub const METHOD_NOTIFICATIONS_OPEN_INBOX_FROM_PUSH: &str =
    "/sigo.notifications.v1.NotificationsService/OpenInboxFromPush";
pub const METHOD_NOTIFICATIONS_REPORT_HANDOFF_FOCUS: &str =
    "/sigo.notifications.v1.NotificationsService/ReportHandoffFocus";
pub const METHOD_NOTIFICATIONS_REPORT_HANDOFF_PRESENCE: &str =
    "/sigo.notifications.v1.NotificationsService/ReportHandoffPresence";

/// Fully qualified RPC method paths for `sigo.routines.v1.RoutinesService` (served by `sigo-runtime`).
pub const METHOD_ROUTINES_LIST: &str = "/sigo.routines.v1.RoutinesService/ListRoutines";
pub const METHOD_ROUTINES_GET: &str = "/sigo.routines.v1.RoutinesService/GetRoutine";
pub const METHOD_ROUTINES_CREATE: &str = "/sigo.routines.v1.RoutinesService/CreateRoutine";
pub const METHOD_ROUTINES_UPDATE: &str = "/sigo.routines.v1.RoutinesService/UpdateRoutine";
pub const METHOD_ROUTINES_TOGGLE: &str = "/sigo.routines.v1.RoutinesService/ToggleRoutine";
pub const METHOD_ROUTINES_DELETE: &str = "/sigo.routines.v1.RoutinesService/DeleteRoutine";
pub const METHOD_ROUTINES_RUN_NOW: &str = "/sigo.routines.v1.RoutinesService/RunRoutineNow";
pub const METHOD_ROUTINES_CHECK_CONDITIONS: &str =
    "/sigo.routines.v1.RoutinesService/CheckConditions";
pub const METHOD_ROUTINES_INGEST_WEBHOOK: &str =
    "/sigo.routines.v1.RoutinesService/IngestSealedWebhook";
pub const METHOD_ROUTINES_SET_MUTE: &str = "/sigo.routines.v1.RoutinesService/SetBotRoutineMute";
pub const METHOD_ROUTINES_CLAIM_PROPOSAL_URL: &str =
    "/sigo.routines.v1.RoutinesService/ClaimProposalWebhookUrl";

/// Fully qualified RPC method paths for `sigo.skills.v1.SkillsService` (served by `sigo-runtime`).
pub const METHOD_SKILLS_LIST: &str = "/sigo.skills.v1.SkillsService/ListSkills";
pub const METHOD_SKILLS_GET: &str = "/sigo.skills.v1.SkillsService/GetSkill";
pub const METHOD_SKILLS_SAVE: &str = "/sigo.skills.v1.SkillsService/SaveSkill";
pub const METHOD_SKILLS_DELETE: &str = "/sigo.skills.v1.SkillsService/DeleteSkill";
pub const METHOD_SKILLS_TOGGLE: &str = "/sigo.skills.v1.SkillsService/ToggleSkill";
pub const METHOD_SKILLS_FORK_OFFICIAL: &str = "/sigo.skills.v1.SkillsService/ForkOfficialSkill";
pub const METHOD_SKILLS_IMPORT: &str = "/sigo.skills.v1.SkillsService/ImportSkill";
pub const METHOD_SKILLS_EXPORT: &str = "/sigo.skills.v1.SkillsService/ExportSkill";
pub const METHOD_SKILLS_PREVIEW_REVOCATION: &str =
    "/sigo.skills.v1.SkillsService/PreviewRevocation";
pub const METHOD_SKILLS_EXECUTE_REVOCATION: &str =
    "/sigo.skills.v1.SkillsService/ExecuteRevocation";
pub const METHOD_SKILLS_LIST_VERSIONS: &str = "/sigo.skills.v1.SkillsService/ListSkillVersions";
pub const METHOD_SKILLS_DISCOVER_CHECKOUT: &str =
    "/sigo.skills.v1.SkillsService/DiscoverCheckoutSkills";
pub const METHOD_SKILLS_GET_CATALOG: &str = "/sigo.skills.v1.SkillsService/GetSkillCatalog";

/// Service method prefixes owned by the on-demand `sigo-runtime` process and transparently
/// forwarded by `sigo-daemon` over the private daemon <-> runtime mux.
pub const RUNTIME_SERVICE_PREFIXES: &[&str] = &[
    "/sigo.bots.v1.",
    "/sigo.connectors.v1.",
    "/sigo.model_access.v1.",
    "/sigo.models.v1.",
    "/sigo.routines.v1.",
    "/sigo.skills.v1.",
];

/// Returns `true` when `method` belongs to a Runtime-owned Protobuf service.
pub fn is_runtime_method(method: &str) -> bool {
    RUNTIME_SERVICE_PREFIXES
        .iter()
        .any(|prefix| method.starts_with(prefix))
}

/// Internal daemon <-> runtime control RPC method paths (private socketpair only).
pub const METHOD_RUNTIME_INTERNAL_IDLE_CHECK: &str = "/sigo.runtime.internal/IdleCheck";
pub const METHOD_RUNTIME_INTERNAL_WAKE: &str = "/sigo.runtime.internal/Wake";
pub const METHOD_RUNTIME_INTERNAL_DRAIN: &str = "/sigo.runtime.internal/Drain";
pub const METHOD_RUNTIME_INTERNAL_WEBHOOK_DELIVER: &str = "/sigo.runtime.internal/WebhookDeliver";
pub const METHOD_RUNTIME_INTERNAL_RELAY_SYNC: &str = "/sigo.runtime.internal/RelaySync";
pub const METHOD_RUNTIME_INTERNAL_PREPARE_PREVIEW: &str =
    "/sigo.runtime.internal/PrepareLivePreview";
pub const METHOD_RUNTIME_INTERNAL_FLUSH_SNAPSHOTS: &str = "/sigo.runtime.internal/FlushSnapshots";
pub const METHOD_RUNTIME_INTERNAL_BOT_EVENTS: &str = "/sigo.runtime.internal/BotEvents";

/// Fully qualified RPC method paths for `sigo.environment.v1.EnvironmentService`
/// and `sigo.environment.v1.EnvironmentStreamService`.
pub const METHOD_ENVIRONMENT_HELLO: &str = "/sigo.environment.v1.EnvironmentService/Hello";
pub const METHOD_ENVIRONMENT_STATUS: &str = "/sigo.environment.v1.EnvironmentService/Status";
pub const METHOD_ENVIRONMENT_DIAGNOSTICS: &str =
    "/sigo.environment.v1.EnvironmentService/Diagnostics";
pub const METHOD_ENVIRONMENT_STREAM: &str =
    "/sigo.environment.v1.EnvironmentStreamService/StreamEnvironment";

/// Fully qualified RPC method paths for `sigo.environment.v1.CoreManagementService`.
pub const METHOD_CORE_GET_LOCAL_ENVIRONMENT: &str =
    "/sigo.environment.v1.CoreManagementService/GetLocalEnvironment";
pub const METHOD_CORE_GET_ACCOUNT_LINK_STATUS: &str =
    "/sigo.environment.v1.CoreManagementService/GetAccountLinkStatus";
pub const METHOD_CORE_LINK_ACCOUNT: &str = "/sigo.environment.v1.CoreManagementService/LinkAccount";
pub const METHOD_CORE_GET_CORE_STATE: &str =
    "/sigo.environment.v1.CoreManagementService/GetCoreState";
pub const METHOD_CORE_SELECT_CORE: &str = "/sigo.environment.v1.CoreManagementService/SelectCore";
pub const METHOD_CORE_GET_CORE_LOG: &str = "/sigo.environment.v1.CoreManagementService/GetCoreLog";
pub const METHOD_CORE_REPORT_CORE_POWER: &str =
    "/sigo.environment.v1.CoreManagementService/ReportCorePower";
pub const METHOD_CORE_GET_HOST_DAEMON_STATUS: &str =
    "/sigo.environment.v1.CoreManagementService/GetHostDaemonStatus";

/// Fully qualified RPC method paths for `sigo.environment.v1.ComputerService`.
pub const METHOD_COMPUTER_MUTATE: &str = "/sigo.environment.v1.ComputerService/MutateComputer";
pub const METHOD_COMPUTER_REFRESH_LINK: &str = "/sigo.environment.v1.ComputerService/RefreshLink";
pub const METHOD_COMPUTER_LIST_LOCAL_DEVICES: &str =
    "/sigo.environment.v1.ComputerService/ListLocalDevices";

/// Fully qualified RPC method paths for `sigo.environment.v1.RemoteComputerService` (Local owner only).
pub const METHOD_REMOTE_COMPUTER_CONNECT: &str =
    "/sigo.environment.v1.RemoteComputerService/ConnectRemoteComputer";
pub const METHOD_REMOTE_COMPUTER_LIST_DEVICES: &str =
    "/sigo.environment.v1.RemoteComputerService/ListRemoteDevices";
pub const METHOD_REMOTE_COMPUTER_WORKBENCH: &str =
    "/sigo.environment.v1.RemoteComputerService/CallRemoteWorkbench";
pub const METHOD_REMOTE_COMPUTER_LIST_AGENTS: &str =
    "/sigo.environment.v1.RemoteComputerService/ListRemoteAgents";
pub const METHOD_REMOTE_COMPUTER_WAIT_AGENT: &str =
    "/sigo.environment.v1.RemoteComputerService/WaitRemoteAgent";
pub const METHOD_REMOTE_COMPUTER_REPLY_AGENT: &str =
    "/sigo.environment.v1.RemoteComputerService/ReplyRemoteAgent";
pub const METHOD_REMOTE_COMPUTER_STOP_AGENT: &str =
    "/sigo.environment.v1.RemoteComputerService/StopRemoteAgent";
pub const METHOD_REMOTE_COMPUTER_SEND_TERMINAL_INPUT: &str =
    "/sigo.environment.v1.RemoteComputerService/SendRemoteTerminalInput";
pub const METHOD_REMOTE_COMPUTER_EXEC_TERMINAL_PROGRAM: &str =
    "/sigo.environment.v1.RemoteComputerService/ExecRemoteTerminalProgram";
pub const METHOD_REMOTE_COMPUTER_UPDATE: &str =
    "/sigo.environment.v1.RemoteComputerService/UpdateRemoteComputer";
/// Dedicated raw local Unix socket stream for remote CLI terminal attach bridged over Relay.
pub const METHOD_REMOTE_COMPUTER_ATTACH: &str =
    "/sigo.environment.v1.RemoteComputerService/AttachTerminal";

/// Fully qualified RPC method paths for `sigo.environment.v1.RemoteComputerTargetService`
/// (Trusted Relay device only; refuses Local owners with `device_only`).
pub const METHOD_REMOTE_COMPUTER_TARGET_STATUS: &str =
    "/sigo.environment.v1.RemoteComputerTargetService/GetRemoteStatus";
pub const METHOD_REMOTE_COMPUTER_TARGET_CATALOG: &str =
    "/sigo.environment.v1.RemoteComputerTargetService/GetRemoteWorkbenchCatalog";
pub const METHOD_REMOTE_COMPUTER_TARGET_SCREEN: &str =
    "/sigo.environment.v1.RemoteComputerTargetService/ReadRemoteWorkbenchScreen";
pub const METHOD_REMOTE_COMPUTER_TARGET_LIST_AGENTS: &str =
    "/sigo.environment.v1.RemoteComputerTargetService/ListTargetAgents";
pub const METHOD_REMOTE_COMPUTER_TARGET_WAIT_AGENT: &str =
    "/sigo.environment.v1.RemoteComputerTargetService/WaitTargetAgent";
pub const METHOD_REMOTE_COMPUTER_TARGET_REPLY_AGENT: &str =
    "/sigo.environment.v1.RemoteComputerTargetService/ReplyTargetAgent";
pub const METHOD_REMOTE_COMPUTER_TARGET_STOP_AGENT: &str =
    "/sigo.environment.v1.RemoteComputerTargetService/StopTargetAgent";
pub const METHOD_REMOTE_COMPUTER_TARGET_SEND_TERMINAL_INPUT: &str =
    "/sigo.environment.v1.RemoteComputerTargetService/SendTargetTerminalInput";
pub const METHOD_REMOTE_COMPUTER_TARGET_EXEC_TERMINAL_PROGRAM: &str =
    "/sigo.environment.v1.RemoteComputerTargetService/ExecTargetTerminalProgram";
pub const METHOD_REMOTE_COMPUTER_TARGET_APPLY_UPDATE: &str =
    "/sigo.environment.v1.RemoteComputerTargetService/ApplyRemoteUpdate";
/// Dedicated raw Relay mux stream for CLI-originated remote terminal attach (`device_only`, write-gated).
pub const METHOD_REMOTE_COMPUTER_TARGET_TERMINAL_RECORDS: &str =
    "/sigo.environment.v1.RemoteComputerTargetService/TerminalRecords";

/// Fully qualified RPC method paths for `sigo.files.v1.FilesService`.
pub const METHOD_FILES_HELLO: &str = "/sigo.files.v1.FilesService/FilesHello";
pub const METHOD_FILES_OPEN_ROOT: &str = "/sigo.files.v1.FilesService/OpenRoot";
pub const METHOD_FILES_OPEN_ROOT_FOR_FILE: &str = "/sigo.files.v1.FilesService/OpenRootForFile";
pub const METHOD_FILES_OPEN_ROOT_FOR_SPACE: &str = "/sigo.files.v1.FilesService/OpenRootForSpace";
pub const METHOD_FILES_RESOLVE_TERMINAL_PATH: &str =
    "/sigo.files.v1.FilesService/ResolveTerminalPath";
pub const METHOD_FILES_LIST_DIR: &str = "/sigo.files.v1.FilesService/ListDir";
pub const METHOD_FILES_READ_FILE: &str = "/sigo.files.v1.FilesService/ReadFile";
pub const METHOD_FILES_CANCEL_OPERATION: &str = "/sigo.files.v1.FilesService/CancelOperation";
pub const METHOD_FILES_WATCH: &str = "/sigo.files.v1.FilesService/Watch";
pub const METHOD_FILES_WATCH_CHANGES: &str = "/sigo.files.v1.FilesService/WatchChanges";
pub const METHOD_FILES_READ_DIFF: &str = "/sigo.files.v1.FilesService/ReadDiff";
pub const METHOD_FILES_SET_VISIBILITY: &str = "/sigo.files.v1.FilesService/SetVisibility";
pub const METHOD_FILES_SET_OPEN_FILES: &str = "/sigo.files.v1.FilesService/SetOpenFiles";
pub const METHOD_FILES_SEARCH: &str = "/sigo.files.v1.FilesService/Search";
pub const METHOD_AUTHORIZE_EXPLAINER_FOLLOW_UP: &str =
    "/sigo.files.v1.SourceComparisonService/AuthorizeFollowUp";
pub const METHOD_PROBE_EXPLAINER_FOLLOW_UP_RESPONDER: &str =
    "/sigo.files.v1.SourceComparisonService/ProbeFollowUpResponder";
pub const METHOD_COMPARE_EXPLAINER_SOURCES: &str =
    "/sigo.files.v1.SourceComparisonService/CompareSources";
pub const METHOD_READ_EXPLAINER_SOURCE_DIFF: &str =
    "/sigo.files.v1.SourceComparisonService/ReadSourceDiff";

/// Fully qualified RPC method paths for `sigo.layout.v1.LayoutService`.
pub const METHOD_LAYOUT_READ: &str = "/sigo.layout.v1.LayoutService/ReadLayout";
pub const METHOD_LAYOUT_EDIT: &str = "/sigo.layout.v1.LayoutService/EditLayout";
pub const METHOD_LAYOUT_WATCH: &str = "/sigo.layout.v1.LayoutService/WatchLayout";

/// Fully qualified RPC method paths for `sigo.terminal.v1.TerminalService`.
pub const METHOD_TERMINAL_LIST_CATALOG: &str = "/sigo.terminal.v1.TerminalService/ListCatalog";
pub const METHOD_TERMINAL_SEND_INPUT: &str = "/sigo.terminal.v1.TerminalService/SendInput";
pub const METHOD_TERMINAL_EXEC_PROGRAM: &str = "/sigo.terminal.v1.TerminalService/ExecProgram";
pub const METHOD_TERMINAL_PREPARE_RESTART: &str =
    "/sigo.terminal.v1.TerminalService/PrepareRestart";

/// Dedicated raw mux stream path for revision 7 binary terminal records (`InteractiveTerminal`, uncompressed).
pub const METHOD_TERMINAL_RECORDS: &str = "/sigo.terminal.v1.TerminalService/Records";

/// Fully qualified RPC method paths for `sigo.terminals.v1.AgentService`.
pub const METHOD_AGENT_LIST: &str = "/sigo.terminals.v1.AgentService/ListAgents";
pub const METHOD_AGENT_WAIT: &str = "/sigo.terminals.v1.AgentService/WaitAgent";
pub const METHOD_AGENT_REPLY: &str = "/sigo.terminals.v1.AgentService/ReplyAgent";
pub const METHOD_AGENT_STOP: &str = "/sigo.terminals.v1.AgentService/StopAgent";

/// Fully qualified RPC method paths for `sigo.terminals.v1.InboxService`.
pub const METHOD_INBOX_GET: &str = "/sigo.terminals.v1.InboxService/GetInbox";
pub const METHOD_INBOX_STREAM: &str = "/sigo.terminals.v1.InboxService/StreamInbox";
pub const METHOD_INBOX_MARK: &str = "/sigo.terminals.v1.InboxService/MarkInbox";
pub const METHOD_INBOX_PREVIEW: &str = "/sigo.terminals.v1.InboxService/PreviewInbox";
pub const METHOD_INBOX_REPLY: &str = "/sigo.terminals.v1.InboxService/ReplyInbox";
pub const METHOD_INBOX_STREAM_DISPLAY: &str = "/sigo.terminals.v1.InboxService/StreamInboxDisplay";
pub const METHOD_INBOX_DECIDE_OPERATION_APPROVAL: &str =
    "/sigo.terminals.v1.InboxService/DecideOperationApproval";

/// Fully qualified RPC method paths for `sigo.terminals.v1.TerminalDirectoryService`.
pub const METHOD_TERMINAL_DIRECTORY_LIST: &str =
    "/sigo.terminals.v1.TerminalDirectoryService/ListDirectory";
pub const METHOD_TERMINAL_DIRECTORY_RERUN: &str =
    "/sigo.terminals.v1.TerminalDirectoryService/RerunTerminal";
pub const METHOD_TERMINAL_DIRECTORY_READ_FINISHED_SCREEN: &str =
    "/sigo.terminals.v1.TerminalDirectoryService/ReadFinishedScreen";
pub const METHOD_TERMINAL_DIRECTORY_READ_PREVIEWS: &str =
    "/sigo.terminals.v1.TerminalDirectoryService/ReadTerminalPreviews";
pub const METHOD_TERMINAL_DIRECTORY_STREAM_PREVIEWS: &str =
    "/sigo.terminals.v1.TerminalDirectoryService/StreamTerminalPreviews";
pub const METHOD_TERMINAL_DIRECTORY_STAGE_SCREENSHOT: &str =
    "/sigo.terminals.v1.TerminalDirectoryService/StageScreenshot";

/// Fully qualified RPC method paths for `sigo.terminals.v1.WorkbenchService`.
pub const METHOD_WORKBENCH_GET_CATALOG: &str = "/sigo.terminals.v1.WorkbenchService/GetCatalog";
pub const METHOD_WORKBENCH_READ_SCREEN: &str = "/sigo.terminals.v1.WorkbenchService/ReadScreen";

/// Fully qualified RPC method paths for `sigo.terminals.v1.WorktreeService`.
pub const METHOD_WORKTREE_GET_CATALOG: &str =
    "/sigo.terminals.v1.WorktreeService/GetWorktreeCatalog";
pub const METHOD_WORKTREE_ENTER: &str = "/sigo.terminals.v1.WorktreeService/EnterWorktree";
pub const METHOD_WORKTREE_GET_AGENT_AVAILABILITY: &str =
    "/sigo.terminals.v1.WorktreeService/GetAgentAvailability";
pub const METHOD_WORKTREE_GET_AGENT_LIMITS: &str =
    "/sigo.terminals.v1.WorktreeService/GetAgentLimits";
pub const METHOD_WORKTREE_SUMMON_SCRATCH: &str = "/sigo.terminals.v1.WorktreeService/SummonScratch";
pub const METHOD_WORKTREE_REMOVE_SCRATCH: &str = "/sigo.terminals.v1.WorktreeService/RemoveScratch";

/// Fully qualified RPC method paths for `sigo.workspaces.v1.WorkspaceReplicaService`.
pub const METHOD_WORKSPACES_CATALOG: &str = "/sigo.workspaces.v1.WorkspaceReplicaService/Catalog";
pub const METHOD_WORKSPACES_SELECT: &str =
    "/sigo.workspaces.v1.WorkspaceReplicaService/SelectWorkspace";
pub const METHOD_WORKSPACES_LIST_TASKS: &str =
    "/sigo.workspaces.v1.WorkspaceReplicaService/ListTasks";
pub const METHOD_WORKSPACES_GET_TASK: &str = "/sigo.workspaces.v1.WorkspaceReplicaService/GetTask";
pub const METHOD_WORKSPACES_LIST_DOCUMENTS: &str =
    "/sigo.workspaces.v1.WorkspaceReplicaService/ListDocuments";
pub const METHOD_WORKSPACES_GET_DOCUMENT: &str =
    "/sigo.workspaces.v1.WorkspaceReplicaService/GetDocument";
pub const METHOD_WORKSPACES_LIST_PROJECTS: &str =
    "/sigo.workspaces.v1.WorkspaceReplicaService/ListProjects";
pub const METHOD_WORKSPACES_GET_PROJECT: &str =
    "/sigo.workspaces.v1.WorkspaceReplicaService/GetProject";
pub const METHOD_WORKSPACES_MUTATE: &str = "/sigo.workspaces.v1.WorkspaceReplicaService/Mutate";
pub const METHOD_WORKSPACES_FORGET: &str = "/sigo.workspaces.v1.WorkspaceReplicaService/Forget";

/// Stable domain error codes carried in `sigo.rpc.v1.Trailer.domain_code`.
pub const DOMAIN_CODE_UPDATE_CLIENT: &str = "update_client";
pub const DOMAIN_CODE_UPDATE_DAEMON: &str = "update_daemon";
pub const DOMAIN_CODE_PERMISSION_DENIED: &str = "permission_denied";
pub const DOMAIN_CODE_OWNER_ONLY: &str = "owner_only";
pub const DOMAIN_CODE_CORE_UNAVAILABLE: &str = "core_unavailable";
pub const DOMAIN_CODE_SIGN_IN_REQUIRED: &str = "sign_in_required";
pub const DOMAIN_CODE_ACCOUNT_MISMATCH: &str = "account_mismatch";
pub const DOMAIN_CODE_SYNC_PENDING: &str = "sync_pending";
pub const DOMAIN_CODE_USAGE: &str = "usage";
pub const DOMAIN_CODE_FAILED: &str = "failed";
pub const DOMAIN_CODE_RUNTIME_UNAVAILABLE: &str = "runtime_unavailable";
pub const DOMAIN_CODE_BOT_NOT_FOUND: &str = "bot_not_found";
pub const DOMAIN_CODE_BOT_PAUSED: &str = "bot_paused";
pub const DOMAIN_CODE_BOT_STOP_PENDING: &str = "bot_stop_pending";
pub const DOMAIN_CODE_MODEL_NOT_READY: &str = "model_not_ready";
pub const DOMAIN_CODE_DECISION_NOT_FOUND: &str = "decision_not_found";
pub const DOMAIN_CODE_TASK_NOT_FOUND: &str = "task_not_found";
pub const DOMAIN_CODE_DELEGATED_ANSWER_NOT_FOUND: &str = "delegated_answer_not_found";
pub const DOMAIN_CODE_PROOF_NOT_FOUND: &str = "proof_not_found";
pub const DOMAIN_CODE_BOT_CONVERSATION_VERSION_MISMATCH: &str = "bot_conversation_version_mismatch";
pub const DOMAIN_CODE_INVALID_REQUEST: &str = "invalid_request";
pub const DOMAIN_CODE_ROUTINE_NOT_FOUND: &str = "routine_not_found";
pub const DOMAIN_CODE_PROPOSAL_NOT_FOUND: &str = "proposal_not_found";
pub const DOMAIN_CODE_VERSION_CONFLICT: &str = "version_conflict";
pub const DOMAIN_CODE_INVALID_SCHEDULE: &str = "invalid_schedule";
pub const DOMAIN_CODE_DEVICE_ONLY: &str = "device_only";
pub const DOMAIN_CODE_REMOTE_WRITE_DISABLED: &str = "remote_write_disabled";
pub const DOMAIN_CODE_LINK_CHANGED: &str = "link_changed";
pub const DOMAIN_CODE_UPDATE_UNAVAILABLE: &str = "update_unavailable";
pub const DOMAIN_CODE_SESSION_REQUIRED: &str = "session_required";
pub const DOMAIN_CODE_INVALID_PROOF: &str = "invalid_proof";
pub const DOMAIN_CODE_INVALID_GRANT: &str = "invalid_grant";
pub const DOMAIN_CODE_INVALID_TICKET: &str = "invalid_ticket";
pub const DOMAIN_CODE_DEVICE_REVOKED: &str = "device_revoked";
pub const DOMAIN_CODE_SERVICE_UNAVAILABLE: &str = "service_unavailable";
pub const DOMAIN_CODE_UNKNOWN_DEVICE: &str = "unknown_device";
pub const DOMAIN_CODE_UNKNOWN_REQUEST: &str = "unknown_request";
pub const DOMAIN_CODE_CURRENT_DEVICE: &str = "current_device";
pub const DOMAIN_CODE_FILES_INVALID_PATH: &str = "invalid_path";
pub const DOMAIN_CODE_FILES_OUTSIDE_ROOT: &str = "outside_root";
pub const DOMAIN_CODE_FILES_ROOT_NOT_FOUND: &str = "root_not_found";
pub const DOMAIN_CODE_FILES_TERMINAL_NOT_FOUND: &str = "terminal_not_found";
pub const DOMAIN_CODE_FILES_NOT_FOUND: &str = "not_found";
pub const DOMAIN_CODE_FILES_NOT_DIRECTORY: &str = "not_directory";
pub const DOMAIN_CODE_FILES_NOT_FILE: &str = "not_file";
pub const DOMAIN_CODE_FILES_SENSITIVE_PREFETCH_DENIED: &str = "sensitive_prefetch_denied";
pub const DOMAIN_CODE_FILES_CANCELLED: &str = "cancelled";
pub const DOMAIN_CODE_FILES_TIMEOUT: &str = "timeout";
pub const DOMAIN_CODE_FILES_REMOTE_MACHINE_UNSUPPORTED: &str = "remote_machine_unsupported";
pub const DOMAIN_CODE_FILES_UNAVAILABLE: &str = "unavailable";
pub const DOMAIN_CODE_FILES_LIMIT_EXCEEDED: &str = "limit_exceeded";
pub const DOMAIN_CODE_FILES_INTERNAL_ERROR: &str = "internal_error";
pub const DOMAIN_CODE_LAYOUT_UNAVAILABLE: &str = "layout_unavailable";
pub const DOMAIN_CODE_CONTROL_DENIED: &str = "control_denied";
pub const DOMAIN_CODE_OUTCOME_UNKNOWN: &str = "outcome_unknown";
pub const DOMAIN_CODE_UNSUPPORTED_INTENT: &str = "unsupported_intent";
pub const DOMAIN_CODE_CONNECTION_NOT_FOUND: &str = "connection_not_found";
pub const DOMAIN_CODE_AUTH_FAILED: &str = "auth_failed";
pub const DOMAIN_CODE_MANIFEST_CHANGED_DURING_REVIEW: &str = "manifest_changed_during_review";
pub const DOMAIN_CODE_INVALID_OAUTH_STATE: &str = "invalid_oauth_state";
pub const DOMAIN_CODE_UPSTREAM_ERROR: &str = "upstream_error";
pub const DOMAIN_CODE_WORKTREE_SOURCE_CHANGED: &str = "worktree_source_changed";
pub const DOMAIN_CODE_WORKTREE_CATALOG_UNAVAILABLE: &str = "worktree_catalog_unavailable";
pub const DOMAIN_CODE_WORKTREE_EXISTS: &str = "worktree_exists";
pub const DOMAIN_CODE_WORKTREE_STATE_CHANGED: &str = "worktree_state_changed";
pub const DOMAIN_CODE_WORKTREE_FAILED: &str = "worktree_failed";
pub const DOMAIN_CODE_WORKTREE_SPAWN_FAILED: &str = "worktree_spawn_failed";
pub const DOMAIN_CODE_WORKTREE_OPEN_FAILED: &str = "worktree_open_failed";
pub const DOMAIN_CODE_INVALID_WORKTREE: &str = "invalid_worktree";
pub const DOMAIN_CODE_INVALID_BRANCH: &str = "invalid_branch";
pub const DOMAIN_CODE_AGENT_AVAILABILITY_UNKNOWN: &str = "agent_availability_unknown";
pub const DOMAIN_CODE_AGENT_LIMITS_UNKNOWN: &str = "agent_limits_unknown";
pub const DOMAIN_CODE_TERMINAL_UNAVAILABLE: &str = "terminal_unavailable";
pub const DOMAIN_CODE_PREVIEW_UNAVAILABLE: &str = "preview_unavailable";
pub const DOMAIN_CODE_OUTSIDE_ROOT: &str = "outside_root";
pub const DOMAIN_CODE_SESSION_ENDED: &str = "session_ended";
pub const DOMAIN_CODE_DELIVERY_UNAVAILABLE: &str = "delivery_unavailable";
pub const DOMAIN_CODE_NOT_FOUND: &str = "not_found";
pub const DOMAIN_CODE_HASH_MISMATCH: &str = "hash_mismatch";
pub const DOMAIN_CODE_DECRYPTION_FAILED: &str = "decryption_failed";
pub const DOMAIN_CODE_INVALID_BUNDLE: &str = "invalid_bundle";
pub const DOMAIN_CODE_APPROVAL_REQUIRED: &str = "approval_required";
pub const DOMAIN_CODE_CALLER_IDENTITY_UNAVAILABLE: &str = "caller_identity_unavailable";
pub const DOMAIN_CODE_APPROVAL_UNAVAILABLE: &str = "approval_unavailable";
pub const DOMAIN_CODE_REQUEST_UNAVAILABLE: &str = "request_unavailable";
pub const DOMAIN_CODE_SKILL_NOT_FOUND: &str = "skill_not_found";
pub const DOMAIN_CODE_OFFICIAL_SKILL_READ_ONLY: &str = "official_skill_read_only";
pub const DOMAIN_CODE_CHECKOUT_SKILL_READ_ONLY: &str = "checkout_skill_read_only";
pub const DOMAIN_CODE_SLUG_CONFLICT: &str = "slug_conflict";
pub const DOMAIN_CODE_INVALID_SKILL: &str = "invalid_skill";

/// Supported Environment protocol versions for this build.
pub const SUPPORTED_PROTOCOL_VERSIONS: &[u32] = &[1];

/// Negotiates `Hello` protocol version and feature intersection between client and daemon.
pub fn negotiate_hello(
    client_versions: &[u32],
    client_features: &[String],
    daemon_versions: &[u32],
    daemon_features: &[String],
) -> Result<(u32, Vec<String>), &'static str> {
    let mut best: Option<u32> = None;
    for &cv in client_versions {
        if daemon_versions.contains(&cv) {
            best = Some(best.map_or(cv, |prev| prev.max(cv)));
        }
    }
    if let Some(version) = best {
        let mut features: Vec<String> = client_features
            .iter()
            .filter(|f| daemon_features.iter().any(|df| df == *f))
            .cloned()
            .collect();
        features.sort();
        features.dedup();
        Ok((version, features))
    } else {
        let max_client = client_versions.iter().copied().max().unwrap_or(0);
        let max_daemon = daemon_versions.iter().copied().max().unwrap_or(0);
        if max_client < max_daemon {
            Err(DOMAIN_CODE_UPDATE_CLIENT)
        } else {
            Err(DOMAIN_CODE_UPDATE_DAEMON)
        }
    }
}

#[cfg(test)]
mod tests {
    use prost::Message;

    use super::environment::v1::{
        CoreDiagnostics, CoreHealthState, CoreSourceKind, DaemonDescriptor, DegradedCapability,
        DegradedCapabilityCode, DiagnosticsResponse, HelloRequest, HelloResponse, RelayHealthState,
        StatusResponse,
    };
    use super::*;

    #[test]
    fn hello_roundtrip_encodes_degraded_capabilities() {
        let resp = HelloResponse {
            protocol_version: 1,
            app_version: "0.1.0".to_owned(),
            features: vec!["diagnostics".to_owned()],
            daemon: Some(DaemonDescriptor {
                environment_id: "env-1".to_owned(),
                app_version: "0.1.0".to_owned(),
                protocol_versions: vec![1],
                features: vec!["diagnostics".to_owned()],
                pid: 4242,
                started_at_ms: 1_734_190_000_000,
                host: "cli".to_owned(),
            }),
            degraded: vec![DegradedCapability {
                module: "bots_store".to_owned(),
                code: DegradedCapabilityCode::StoreDegraded as i32,
                message: "Store file is corrupt.".to_owned(),
                recovery_action: "sigo doctor".to_owned(),
            }],
        };
        let encoded = resp.encode_to_vec();
        let decoded = HelloResponse::decode(encoded.as_slice()).unwrap();
        assert_eq!(decoded, resp);
    }

    #[test]
    fn status_and_diagnostics_roundtrip() {
        let status = StatusResponse {
            daemon: Some(DaemonDescriptor {
                environment_id: "env-1".to_owned(),
                app_version: "0.1.0".to_owned(),
                protocol_versions: vec![1],
                features: vec![],
                pid: 123,
                started_at_ms: 1000,
                host: "cli".to_owned(),
            }),
            link_state: "linked".to_owned(),
            service_origin: "https://api.sigo.sh".to_owned(),
            trusted_devices: 2,
            workbench_origin: "http://127.0.0.1:41234".to_owned(),
            degraded: vec![],
        };
        assert_eq!(
            StatusResponse::decode(status.encode_to_vec().as_slice()).unwrap(),
            status
        );

        let diag = DiagnosticsResponse {
            daemon: status.daemon,
            core: Some(CoreDiagnostics {
                state: CoreHealthState::Reachable as i32,
                source: CoreSourceKind::Explicit as i32,
            }),
            relay: RelayHealthState::Connected as i32,
            degraded: vec![],
        };
        assert_eq!(
            DiagnosticsResponse::decode(diag.encode_to_vec().as_slice()).unwrap(),
            diag
        );

        let req = HelloRequest {
            protocol_versions: vec![1],
            app_version: "0.1.0".to_owned(),
            features: vec!["a".to_owned()],
        };
        assert_eq!(
            HelloRequest::decode(req.encode_to_vec().as_slice()).unwrap(),
            req
        );
    }

    #[test]
    fn negotiate_hello_picks_highest_version_and_classifies_mismatch() {
        let (ver, feats) = negotiate_hello(
            &[1, 2],
            &["z".to_owned(), "a".to_owned(), "a".to_owned()],
            &[1, 2, 3],
            &["a".to_owned(), "z".to_owned()],
        )
        .unwrap();
        assert_eq!(ver, 2);
        assert_eq!(feats, vec!["a".to_owned(), "z".to_owned()]);

        assert_eq!(
            negotiate_hello(&[1], &[], &[2], &[]),
            Err(DOMAIN_CODE_UPDATE_CLIENT)
        );
        assert_eq!(
            negotiate_hello(&[3], &[], &[1, 2], &[]),
            Err(DOMAIN_CODE_UPDATE_DAEMON)
        );
    }
}
