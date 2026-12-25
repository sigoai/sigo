//! Transport ports for `sigo-environment-client` (local Unix mux and Relay v2 + Noise NK).

pub mod local;
pub mod relay;

use std::future::Future;
use std::pin::Pin;
use std::time::Duration;

use sigo_environment_machine::HostActivity;

use crate::conversations_port::ConversationsChannelStream;
use crate::core_mgmt::{
    AccountLinkStatusInfo, CoreLogEntryInfo, CorePowerEvent, CorePowerReport,
    CoreSelectOutcomeInfo, CoreStateSnapshot, EnvironmentStreamCursor, EnvironmentStreamPort,
    HostDaemonStatusInfo, LocalEnvironmentInfo, PrepareRestartInfo,
};
use crate::inbox_handoff::{
    HandoffFocusTarget, InboxCursorInfo, InboxDisplayStreamPort, InboxMarkActionKind,
    InboxMarkTarget, InboxSnapshotInfo, InboxStreamPort, OperationApprovalDecisionKind,
    OperationApprovalInfo,
};
use crate::types::{
    CarrierStreamPriority, CreateTerminalSpec, DaemonDiagnostics, DaemonStatus, EnvironmentCatalog,
    EnvironmentClientError, EnvironmentDevicesInfo, EnvironmentInbox, HelloInfo, LayoutEditOutcome,
    LayoutSnapshot, LinkAccountResult, TerminalStreamPriority, TransportTarget,
};
use crate::worktree::{
    AgentAvailabilityInfo, EnterWorktreeChoice, EnterWorktreeInfo, ScratchSummonTarget,
    ScratchTerminalInfo, WorktreeCatalogInfo, WorktreeRemovalInfo, WorktreeRemovalStep,
    WorktreeSourceInfo,
};

/// Heap-allocated `Send` future alias used by object-safe async ports.
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Bidirectional binary stream port carrying rev-7 terminal records (`sigo-records`).
pub trait RecordsStreamPort: Send + Sync {
    /// Sends one encoded record frame on the stream.
    fn send(&self, bytes: Vec<u8>) -> BoxFuture<'_, Result<(), EnvironmentClientError>>;

    /// Receives the next chunk of raw stream bytes, or `None` on clean EOF.
    fn recv(&self) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>>;

    /// Closes/resets the stream cleanly.
    fn close(&self);
}

/// Server-streaming RPC response port carrying raw protobuf message frames (`sigo-rpc`).
pub trait RpcResponseStreamPort: Send {
    /// Receives the next response payload frame, or `None` after an `OK` trailer.
    fn recv(&mut self) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>>;

    /// Cancels the server-streaming RPC cleanly.
    fn cancel(&self);
}

/// Changes of the Host daemon activity (`EnvironmentService/WatchActivity`). Dropping it cancels.
pub trait ActivityStreamPort: Send {
    /// Receives the current activity first, then each change; `None` when the daemon ends it.
    fn next(&mut self) -> BoxFuture<'_, Result<Option<HostActivity>, EnvironmentClientError>>;
}

/// Bidirectional raw mux stream port used by the Web surface Environment carrier (`ADR-0087 §5`).
pub trait CarrierStreamPort: Send + Sync {
    /// Sends one raw RPC request frame onto the Host daemon mux stream.
    fn send(&self, bytes: Vec<u8>) -> BoxFuture<'_, Result<(), EnvironmentClientError>>;

    /// Receives the next raw RPC response frame (`0x00 || msg` or `0x01 || trailer`), or `None` on EOF.
    fn recv(&self) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>>;

    /// Half-closes the sending direction (`CLOSE`) so the Host daemon sees end-of-requests.
    fn close(&self);

    /// Resets both directions immediately (`RESET`).
    fn reset(&self);
}

/// Active Environment connection port backed by either local Unix mux or a Relay v2 + Noise NK channel.
pub trait EnvironmentConnectionPort: Send + Sync {
    /// Executes `EnvironmentService/Hello`.
    fn hello<'a>(
        &'a self,
        app_version: &'a str,
        features: &'a [String],
        timeout: Duration,
    ) -> BoxFuture<'a, Result<HelloInfo, EnvironmentClientError>>;

    /// Executes `EnvironmentService/Status`.
    fn status(
        &self,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<DaemonStatus, EnvironmentClientError>>;

    /// Executes `EnvironmentService/Diagnostics`.
    fn diagnostics(
        &self,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<DaemonDiagnostics, EnvironmentClientError>>;

    /// Executes `WorkbenchService/GetCatalog`.
    fn get_catalog(
        &self,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<EnvironmentCatalog, EnvironmentClientError>>;

    /// Executes `InboxService/GetInbox`.
    fn get_inbox(
        &self,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<EnvironmentInbox, EnvironmentClientError>> {
        Box::pin(async { Ok(EnvironmentInbox::default()) })
    }

    /// Executes `LayoutService/ReadLayout`.
    fn read_layout<'a>(
        &'a self,
        core_id: &'a str,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<LayoutSnapshot, EnvironmentClientError>>;

    /// Executes `LayoutService/EditLayout` with a `CreateTerminal` intent.
    fn create_terminal<'a>(
        &'a self,
        core_id: &'a str,
        version: u64,
        spec: CreateTerminalSpec,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<LayoutEditOutcome, EnvironmentClientError>>;

    /// Executes `LayoutService/EditLayout` with a `RenameIntent` for a Space.
    fn rename_space<'a>(
        &'a self,
        _core_id: &'a str,
        _version: u64,
        _space_id: &'a str,
        _name: &'a str,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<LayoutEditOutcome, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: "unsupported".to_owned(),
                message: "rename_space is not supported by this connection".to_owned(),
            })
        })
    }

    /// Executes `CoreManagementService/LinkAccount` (Local owner Unix socket only).
    fn link_account<'a>(
        &'a self,
        _service_origin: &'a str,
        _bearer: Option<&'a str>,
        _replaces: Option<&'a str>,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<LinkAccountResult, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: "owner_only".to_owned(),
                message: "link_account requires a local Host daemon connection".to_owned(),
            })
        })
    }

    /// Lists devices and pending approvals (`OwnerAccessService` locally, `DeviceAccessService` remotely).
    fn list_devices(
        &self,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<EnvironmentDevicesInfo, EnvironmentClientError>> {
        Box::pin(async { Ok(EnvironmentDevicesInfo::default()) })
    }

    /// Approves a pending device request on this Environment.
    fn approve_device<'a>(
        &'a self,
        _device_id: &'a str,
        _expected_code: Option<&'a str>,
        _expected_expires_at_ms: Option<i64>,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<bool, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: "unsupported".to_owned(),
                message: "approve_device is not supported by this connection".to_owned(),
            })
        })
    }

    /// Denies a pending device request on this Environment.
    fn deny_device<'a>(
        &'a self,
        _device_id: &'a str,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<bool, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: "unsupported".to_owned(),
                message: "deny_device is not supported by this connection".to_owned(),
            })
        })
    }

    /// Revokes a trusted device on a remote Environment (`DeviceAccessService/RevokeDevice`).
    fn revoke_device<'a>(
        &'a self,
        _device_id: &'a str,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<bool, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: "unsupported".to_owned(),
                message: "revoke_device is not supported by this connection".to_owned(),
            })
        })
    }

    /// Confirms an auto-trusted new device on the local Environment (`OwnerAccessService/ConfirmOwnerDevice`).
    fn confirm_owner_device<'a>(
        &'a self,
        _device_id: &'a str,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<bool, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: "owner_only".to_owned(),
                message: "confirm_owner_device requires a local Host daemon connection".to_owned(),
            })
        })
    }

    /// Revokes a trusted device on the local Environment (`OwnerAccessService/RevokeOwnerDevice`).
    fn revoke_owner_device<'a>(
        &'a self,
        _device_id: &'a str,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<bool, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: "owner_only".to_owned(),
                message: "revoke_owner_device requires a local Host daemon connection".to_owned(),
            })
        })
    }

    /// Restores a revoked device on the local Environment (`OwnerAccessService/RestoreOwnerDevice`).
    fn restore_owner_device<'a>(
        &'a self,
        _device_id: &'a str,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<bool, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: "owner_only".to_owned(),
                message: "restore_owner_device requires a local Host daemon connection".to_owned(),
            })
        })
    }

    /// Updates the new-device approval policy on the local Environment (`OwnerAccessService/SetOwnerPolicy`).
    fn set_owner_policy<'a>(
        &'a self,
        _policy: &'a str,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<String, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: "owner_only".to_owned(),
                message: "set_owner_policy requires a local Host daemon connection".to_owned(),
            })
        })
    }

    /// Opens a policy-approved raw mux stream on this Environment channel for the Web surface carrier.
    fn open_raw_mux_stream(
        &self,
        _priority: CarrierStreamPriority,
        _compressible: bool,
        _open_header: Vec<u8>,
    ) -> Result<Box<dyn CarrierStreamPort>, EnvironmentClientError> {
        Err(EnvironmentClientError::Transport(String::from(
            "raw mux carrier stream unsupported on this transport",
        )))
    }

    /// Opens a rev-7 binary `TerminalService/Records` stream on this Environment channel.
    fn open_terminal_records_stream(
        &self,
        priority: TerminalStreamPriority,
    ) -> Result<Box<dyn RecordsStreamPort>, EnvironmentClientError>;

    /// Executes a unary protobuf RPC on the active Environment channel (`sigo-rpc`).
    fn unary_rpc_bytes<'a>(
        &'a self,
        _method: &'a str,
        _request: Vec<u8>,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<Vec<u8>, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Transport(String::from(
                "raw unary RPC unsupported on this transport",
            )))
        })
    }

    /// Opens a server-streaming protobuf RPC on the active Environment channel (`sigo-rpc`).
    fn open_server_stream_bytes<'a>(
        &'a self,
        _method: &'a str,
        _request: Vec<u8>,
    ) -> BoxFuture<'a, Result<Box<dyn RpcResponseStreamPort>, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Transport(String::from(
                "server-streaming RPC unsupported on this transport",
            )))
        })
    }

    /// Opens a split bidirectional `ConversationsService/Channel` stream carrying raw protobuf frames.
    fn open_conversations_channel(
        &self,
    ) -> Result<ConversationsChannelStream, EnvironmentClientError> {
        Err(EnvironmentClientError::Transport(String::from(
            "ConversationsService/Channel unsupported on this transport",
        )))
    }

    /// Executes `EnvironmentService/Ping`.
    fn ping(&self, _timeout: Duration) -> BoxFuture<'_, Result<(), EnvironmentClientError>> {
        Box::pin(async { Ok(()) })
    }

    /// Executes `EnvironmentService/PrepareRestart` (local owner only).
    fn prepare_restart(
        &self,
        _next_executable: Option<String>,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<PrepareRestartInfo, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from("PrepareRestart is only supported on local connections"),
            })
        })
    }

    /// Executes `CoreManagementService/GetLocalEnvironment`.
    fn get_local_environment(
        &self,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<LocalEnvironmentInfo, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from(
                    "CoreManagementService is only supported on local connections",
                ),
            })
        })
    }

    /// Executes `CoreManagementService/GetAccountLinkStatus`.
    fn get_account_link_status(
        &self,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<AccountLinkStatusInfo, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from(
                    "CoreManagementService is only supported on local connections",
                ),
            })
        })
    }

    /// Executes `CoreManagementService/GetCoreState`.
    fn get_core_state(
        &self,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<CoreStateSnapshot, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from(
                    "CoreManagementService is only supported on local connections",
                ),
            })
        })
    }

    /// Executes `CoreManagementService/SelectCore`.
    fn select_core<'a>(
        &'a self,
        _socket: &'a str,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<CoreSelectOutcomeInfo, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from(
                    "CoreManagementService is only supported on local connections",
                ),
            })
        })
    }

    /// Executes `CoreManagementService/GetCoreLog`.
    fn get_core_log(
        &self,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<Vec<CoreLogEntryInfo>, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from(
                    "CoreManagementService is only supported on local connections",
                ),
            })
        })
    }

    /// Executes `CoreManagementService/ReportCorePower`.
    fn report_core_power(
        &self,
        _event: CorePowerEvent,
        _at_ms: i64,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<CorePowerReport, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from(
                    "CoreManagementService is only supported on local connections",
                ),
            })
        })
    }

    /// Executes `CoreManagementService/GetHostDaemonStatus`.
    fn get_host_daemon_status(
        &self,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<HostDaemonStatusInfo, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from(
                    "CoreManagementService is only supported on local connections",
                ),
            })
        })
    }

    /// Opens an `EnvironmentService/WatchActivity` server stream, which only the owner may use.
    fn watch_activity(
        &self,
    ) -> BoxFuture<'_, Result<Box<dyn ActivityStreamPort>, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from("WatchActivity is not implemented on this transport"),
            })
        })
    }

    /// Opens an `EnvironmentStreamService/StreamEnvironment` server stream.
    fn stream_environment(
        &self,
        _resume_cursor: Option<EnvironmentStreamCursor>,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<Box<dyn EnvironmentStreamPort>, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from("StreamEnvironment is not implemented on this transport"),
            })
        })
    }

    /// Executes `InboxService/GetInbox` returning the full snapshot (marks, parents, fallback, handoff).
    fn get_inbox_snapshot(
        &self,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<InboxSnapshotInfo, EnvironmentClientError>> {
        Box::pin(async { Ok(InboxSnapshotInfo::default()) })
    }

    /// Opens an `InboxService/StreamInbox` server stream.
    fn stream_inbox(
        &self,
        _resume_cursor: Option<InboxCursorInfo>,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<Box<dyn InboxStreamPort>, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from("StreamInbox is not implemented on this transport"),
            })
        })
    }

    /// Executes `InboxService/MarkInbox`.
    fn mark_inbox(
        &self,
        _action: InboxMarkActionKind,
        _target: InboxMarkTarget,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<bool, EnvironmentClientError>> {
        Box::pin(async { Ok(false) })
    }

    /// Executes `InboxService/DecideOperationApproval`.
    fn decide_operation_approval<'a>(
        &'a self,
        _request_id: &'a str,
        _decision: OperationApprovalDecisionKind,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<OperationApprovalInfo, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from(
                    "DecideOperationApproval is not implemented on this transport",
                ),
            })
        })
    }

    /// Opens an `InboxService/StreamInboxDisplay` server stream.
    fn stream_inbox_display(
        &self,
        _resume_cursor: Option<InboxCursorInfo>,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<Box<dyn InboxDisplayStreamPort>, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from("StreamInboxDisplay is not implemented on this transport"),
            })
        })
    }

    /// Executes `NotificationsService/ReportHandoffFocus` (Local owner only, `DP-051`).
    fn report_handoff_focus(
        &self,
        _target: Option<HandoffFocusTarget>,
        _since_ms: u64,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<bool, EnvironmentClientError>> {
        Box::pin(async { Ok(false) })
    }

    /// Executes `NotificationsService/ReportHandoffPresence` (Local owner only, `DP-051`).
    fn report_handoff_presence(
        &self,
        _away: bool,
        _at_ms: u64,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<bool, EnvironmentClientError>> {
        Box::pin(async { Ok(false) })
    }

    /// Executes `WorktreeService/GetWorktreeCatalog` (`DP-078`).
    fn get_worktree_catalog<'a>(
        &'a self,
        _core_id: &'a str,
        _space_id: &'a str,
        _source: Option<&'a WorktreeSourceInfo>,
        _branch: Option<&'a str>,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<WorktreeCatalogInfo, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from("GetWorktreeCatalog is not implemented on this transport"),
            })
        })
    }

    /// Executes `WorktreeService/EnterWorktree` with either an existing checkout or a branch plan.
    fn enter_worktree<'a>(
        &'a self,
        _core_id: &'a str,
        _space_id: &'a str,
        _source: &'a WorktreeSourceInfo,
        _choice: &'a EnterWorktreeChoice,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<EnterWorktreeInfo, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from("EnterWorktree is not implemented on this transport"),
            })
        })
    }

    /// Executes `WorktreeService/EnterWorktree` with `WorktreeOpenChoice` (`DP-078`).
    fn enter_worktree_open<'a>(
        &'a self,
        core_id: &'a str,
        space_id: &'a str,
        source: &'a WorktreeSourceInfo,
        path: &'a str,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<EnterWorktreeInfo, EnvironmentClientError>> {
        let choice = EnterWorktreeChoice::Open {
            path: path.to_owned(),
        };
        Box::pin(async move {
            self.enter_worktree(core_id, space_id, source, &choice, timeout)
                .await
        })
    }

    /// Executes `WorktreeService/GetAgentAvailability`.
    fn get_agent_availability<'a>(
        &'a self,
        _core_id: &'a str,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<AgentAvailabilityInfo, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from("GetAgentAvailability is not implemented on this transport"),
            })
        })
    }

    /// Executes `WorktreeService/SummonScratch` (`DP-091`, `DP-112`).
    fn summon_scratch(
        &self,
        _target: ScratchSummonTarget,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<ScratchTerminalInfo, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from("SummonScratch is not implemented on this transport"),
            })
        })
    }

    /// Executes `WorktreeService/RemoveScratch`.
    fn remove_scratch<'a>(
        &'a self,
        _environment_id: &'a str,
        _core_id: &'a str,
        _terminal_id: &'a str,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<bool, EnvironmentClientError>> {
        Box::pin(async { Ok(false) })
    }

    /// Executes `TerminalDirectoryService/RerunTerminal`: the new terminal takes the place of the
    /// finished one in the layout. Resolves with its address.
    fn rerun_terminal<'a>(
        &'a self,
        _environment_id: &'a str,
        _core_id: &'a str,
        _terminal_id: &'a str,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<String, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from("RerunTerminal is not implemented on this transport"),
            })
        })
    }

    /// Executes `TerminalDirectoryService/EndTerminal`.
    fn end_terminal<'a>(
        &'a self,
        _environment_id: &'a str,
        _core_id: &'a str,
        _terminal_id: &'a str,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<(), EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from("EndTerminal is not implemented on this transport"),
            })
        })
    }

    /// Executes `TerminalDirectoryService/ReconnectMachine`.
    fn reconnect_machine<'a>(
        &'a self,
        _environment_id: &'a str,
        _machine_id: &'a str,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<(), EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from("ReconnectMachine is not implemented on this transport"),
            })
        })
    }

    /// Executes `TerminalDirectoryService/RemoveMachine`.
    fn remove_machine<'a>(
        &'a self,
        _environment_id: &'a str,
        _machine_id: &'a str,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<(), EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from("RemoveMachine is not implemented on this transport"),
            })
        })
    }

    /// Executes `WorktreeService/RemoveWorktree`.
    fn remove_worktree<'a>(
        &'a self,
        _core_id: &'a str,
        _space_id: &'a str,
        _step: &'a WorktreeRemovalStep,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<WorktreeRemovalInfo, EnvironmentClientError>> {
        Box::pin(async {
            Err(EnvironmentClientError::Domain {
                code: String::from("unsupported"),
                message: String::from("RemoveWorktree is not implemented on this transport"),
            })
        })
    }

    /// Closes the underlying transport session.
    fn close(&self);

    /// Resolves with what ended the channel when the underlying transport session closes unexpectedly.
    ///
    /// Default implementation stays pending forever so fake ports that drive disconnects via RPC
    /// errors do not close spuriously.
    fn wait_closed(&self) -> BoxFuture<'_, Option<ChannelClose>> {
        Box::pin(std::future::pending())
    }
}

/// What ended a channel. The transport that knows the wording of its peer decides, once.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChannelClose {
    /// The computer refused or revoked this device.
    DeviceRevoked,
    Lost(String),
}

/// Connector port opening a new [`EnvironmentConnectionPort`] for a [`TransportTarget`].
pub trait EnvironmentConnector: Send + Sync {
    /// Connects to `target` within `timeout`.
    fn connect<'a>(
        &'a self,
        target: &'a TransportTarget,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<Box<dyn EnvironmentConnectionPort>, EnvironmentClientError>>;
}
