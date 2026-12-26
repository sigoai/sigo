//! Local Unix socket transport adapter reusing `sigo_host_core::LocalDaemonClient`,
//! `sigo_channel::MuxSession::open_local_unix`, and `sigo_rpc::RpcClient` (ADR-0087 section 3).

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use sigo_channel::mux_frames::{StreamOptions, StreamPriority};
use sigo_channel::session::MuxStream;
use sigo_environment_machine::HostActivity;
use sigo_host_core::{
    LocalDaemonClient, SocketEndpoint, default_state_dir, resolve_socket_endpoint,
};
use sigo_protocol::access::v1::{
    ApproveOwnerDeviceRequest, ConfirmOwnerDeviceRequest, DenyOwnerDeviceRequest,
    ListOwnerDevicesRequest, OwnerAccessServiceClient, RestoreOwnerDeviceRequest,
    RevokeOwnerDeviceRequest, SetOwnerPolicyRequest,
};
use sigo_protocol::environment::v1::{
    CoreManagementServiceClient, EnvironmentServiceClient, EnvironmentStreamServiceClient,
    GetAccountLinkStatusRequest, GetCoreLogRequest, GetCoreStateRequest,
    GetHostDaemonStatusRequest, GetLocalEnvironmentRequest, LinkAccountRequest, PingRequest,
    PrepareRestartRequest, ReportCorePowerRequest, ReportUpdateRequest, SelectCoreRequest,
    StreamEnvironmentRequest, StreamEnvironmentResponse, WatchActivityRequest,
    WatchActivityResponse, WatchUpdateRequestsRequest, WatchUpdateRequestsResponse,
};
use sigo_protocol::layout::v1::{LayoutServiceClient, ReadLayoutRequest};
use sigo_protocol::notifications::v1::NotificationsServiceClient;
use sigo_protocol::terminals::v1::{
    GetInboxRequest, InboxServiceClient, ReconnectMachineRequest, RemoveMachineRequest,
    StreamInboxDisplayResponse, StreamInboxRequest, StreamInboxResponse,
    TerminalDirectoryServiceClient, WorktreeServiceClient,
};
use sigo_rpc::{RpcCallOptions, RpcCallStream, ServerResponseStream};
use tokio_util::sync::CancellationToken;

use crate::core_mgmt::{
    AccountLinkStatusInfo, CoreLogEntryInfo, CorePowerEvent, CorePowerReport,
    CoreSelectOutcomeInfo, CoreStateSnapshot, EnvironmentStreamCursor, EnvironmentStreamEvent,
    EnvironmentStreamPort, HostDaemonStatusInfo, LocalEnvironmentInfo, PrepareRestartInfo,
};
use crate::error::{ChannelError, EnvironmentClientError};
use crate::inbox_handoff::{
    HandoffFocusTarget, InboxCursorInfo, InboxDisplayStreamEvent, InboxDisplayStreamPort,
    InboxMarkActionKind, InboxMarkTarget, InboxSnapshotInfo, InboxStreamEvent, InboxStreamPort,
    OperationApprovalDecisionKind, OperationApprovalInfo, build_decide_operation_approval_request,
    build_mark_inbox_request, build_report_handoff_focus_request,
    build_report_handoff_presence_request, build_stream_inbox_display_request,
    map_decide_operation_approval_response, map_get_inbox_response,
    map_stream_inbox_display_response, map_stream_inbox_response, to_proto_inbox_cursor,
};
use crate::proto_edge::{
    build_create_terminal_request, build_end_terminal_request, build_rename_space_request,
    build_rerun_terminal_request, map_account_link_status, map_activity, map_catalog, map_core_log,
    map_core_state, map_diagnostics, map_edit_layout, map_hello, map_hello_error,
    map_host_daemon_status, map_inbox, map_link_account, map_local_environment, map_local_error,
    map_mux_error, map_owner_devices, map_power_report, map_prepare_restart, map_read_layout,
    map_rpc_error, map_select_core, map_status, map_stream_event, to_proto_power_event,
    to_proto_stream_cursor, wire_update_stage,
};
use crate::transport::records::MuxRecordsStream;
use crate::transport::{
    ActivityStreamPort, BoxFuture, CarrierStreamPort, ChannelClose, EnvironmentConnectionPort,
    EnvironmentConnector, RecordsStreamPort, RpcResponseStreamPort, UpdateRequestStreamPort,
};
use crate::types::{
    CarrierStreamPriority, CreateTerminalSpec, DaemonDiagnostics, DaemonStatus, EnvironmentCatalog,
    EnvironmentDevicesInfo, EnvironmentInbox, HelloInfo, LayoutEditOutcome, LayoutSnapshot,
    LinkAccountResult, TerminalStreamPriority, TransportTarget, UpdateStage,
};
use crate::worktree::{
    AgentAvailabilityInfo, EnterWorktreeChoice, EnterWorktreeInfo, ScratchSummonTarget,
    ScratchTerminalInfo, WorktreeCatalogInfo, WorktreeRemovalInfo, WorktreeRemovalStep,
    WorktreeSourceInfo, build_enter_worktree_request, build_get_agent_availability_request,
    build_get_worktree_catalog_request, build_remove_scratch_request,
    build_remove_worktree_request, build_summon_scratch_request, map_enter_worktree_response,
    map_get_agent_availability_response, map_get_worktree_catalog_response,
    map_remove_worktree_response, map_summon_scratch_response,
};

/// Resolves the canonical local Host daemon state directory (`SIGO_STATE_DIR` or `~/.sigo-host`).
#[must_use]
pub fn default_local_state_dir() -> PathBuf {
    default_state_dir()
}

/// Resolves the Unix socket endpoint for `state_dir`, automatically using the short private
/// fallback socket when `state_dir` exceeds the OS `sun_path` ceiling (`sigo-host-core`).
pub fn resolve_local_socket_endpoint(
    state_dir: &Path,
) -> Result<SocketEndpoint, EnvironmentClientError> {
    resolve_socket_endpoint(state_dir)
        .map_err(|err| EnvironmentClientError::Channel(ChannelError::Unreachable(err.to_string())))
}

/// Production connector opening local Host daemon sessions over `LocalDaemonClient`.
#[derive(Debug, Default, Clone, Copy)]
pub struct LocalUnixConnector;

impl EnvironmentConnector for LocalUnixConnector {
    fn connect<'a>(
        &'a self,
        target: &'a TransportTarget,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<Box<dyn EnvironmentConnectionPort>, ChannelError>> {
        Box::pin(async move {
            let TransportTarget::Local { state_dir } = target else {
                return Err(ChannelError::Unreachable(String::from(
                    "LocalUnixConnector only supports local Unix targets",
                )));
            };
            let client = LocalDaemonClient::connect(state_dir, timeout)
                .await
                .map_err(map_local_error)?;
            Ok::<Box<dyn EnvironmentConnectionPort>, _>(Box::new(LocalUnixConnection {
                client: Mutex::new(Some(client)),
            }))
        })
    }
}

struct LocalUnixConnection {
    client: Mutex<Option<LocalDaemonClient>>,
}

impl LocalUnixConnection {
    fn with_rpc<T>(
        &self,
        f: impl FnOnce(&LocalDaemonClient) -> Result<T, EnvironmentClientError>,
    ) -> Result<T, EnvironmentClientError> {
        let guard = self
            .client
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let client = guard.as_ref().ok_or(EnvironmentClientError::Closed)?;
        f(client)
    }
}

fn rpc_options(timeout: Duration) -> RpcCallOptions {
    RpcCallOptions {
        deadline_ms: u64::try_from(timeout.as_millis()).unwrap_or(u64::MAX),
        ..Default::default()
    }
}

impl EnvironmentConnectionPort for LocalUnixConnection {
    fn hello<'a>(
        &'a self,
        app_version: &'a str,
        features: &'a [String],
        timeout: Duration,
    ) -> BoxFuture<'a, Result<HelloInfo, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let app_version = app_version.to_owned();
        let features = features.to_vec();
        Box::pin(async move {
            let rpc = rpc?;
            let req = sigo_protocol::environment::v1::HelloRequest {
                protocol_versions: sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS.to_vec(),
                app_version,
                features,
            };
            let resp: sigo_protocol::environment::v1::HelloResponse = rpc
                .unary(
                    sigo_protocol::environment::v1::environment_service::methods::HELLO,
                    &req,
                    rpc_options(timeout),
                )
                .await
                .map_err(map_hello_error)?;
            Ok(map_hello(resp))
        })
    }

    fn status(
        &self,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<DaemonStatus, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        Box::pin(async move {
            let rpc = rpc?;
            let resp: sigo_protocol::environment::v1::StatusResponse = rpc
                .unary(
                    sigo_protocol::environment::v1::environment_service::methods::STATUS,
                    &sigo_protocol::environment::v1::StatusRequest {},
                    rpc_options(timeout),
                )
                .await
                .map_err(map_rpc_error)?;
            Ok(map_status(resp))
        })
    }

    fn diagnostics(
        &self,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<DaemonDiagnostics, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        Box::pin(async move {
            let rpc = rpc?;
            let resp: sigo_protocol::environment::v1::DiagnosticsResponse = rpc
                .unary(
                    sigo_protocol::environment::v1::environment_service::methods::DIAGNOSTICS,
                    &sigo_protocol::environment::v1::DiagnosticsRequest {},
                    rpc_options(timeout),
                )
                .await
                .map_err(map_rpc_error)?;
            Ok(map_diagnostics(resp))
        })
    }

    fn get_catalog(
        &self,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<EnvironmentCatalog, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        Box::pin(async move {
            let rpc = rpc?;
            let resp = sigo_protocol::terminals::v1::WorkbenchServiceClient::new(rpc)
                .get_catalog(
                    &sigo_protocol::terminals::v1::GetCatalogRequest {},
                    rpc_options(timeout),
                )
                .await
                .map_err(map_rpc_error)?;
            map_catalog(resp)
        })
    }

    fn get_inbox(
        &self,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<EnvironmentInbox, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        Box::pin(async move {
            let rpc = rpc?;
            let resp = InboxServiceClient::new(rpc)
                .get_inbox(&GetInboxRequest {}, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(map_inbox(resp))
        })
    }

    fn read_layout<'a>(
        &'a self,
        core_id: &'a str,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<LayoutSnapshot, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let core_id = core_id.to_owned();
        Box::pin(async move {
            let rpc = rpc?;
            let resp = LayoutServiceClient::new(rpc)
                .read_layout(
                    &ReadLayoutRequest {
                        core_id,
                        create_operation_id: None,
                    },
                    rpc_options(timeout),
                )
                .await
                .map_err(map_rpc_error)?;
            Ok(map_read_layout(resp))
        })
    }

    fn create_terminal<'a>(
        &'a self,
        core_id: &'a str,
        version: u64,
        spec: CreateTerminalSpec,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<LayoutEditOutcome, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let req = build_create_terminal_request(core_id, version, spec);
        Box::pin(async move {
            let rpc = rpc?;
            let resp = LayoutServiceClient::new(rpc)
                .edit_layout(&req, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            map_edit_layout(resp)
        })
    }

    fn rename_space<'a>(
        &'a self,
        core_id: &'a str,
        version: u64,
        space_id: &'a str,
        name: &'a str,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<LayoutEditOutcome, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let req = build_rename_space_request(core_id, version, space_id, name);
        Box::pin(async move {
            let rpc = rpc?;
            let resp = LayoutServiceClient::new(rpc)
                .edit_layout(&req, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            map_edit_layout(resp)
        })
    }

    fn link_account<'a>(
        &'a self,
        service_origin: &'a str,
        bearer: Option<&'a str>,
        replaces: Option<&'a str>,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<LinkAccountResult, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let req = LinkAccountRequest {
            service: service_origin.to_owned(),
            bearer: bearer.map(str::to_owned),
            replaces: replaces.map(str::to_owned),
        };
        Box::pin(async move {
            let rpc = rpc?;
            let resp = CoreManagementServiceClient::new(rpc)
                .link_account(&req, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(map_link_account(resp))
        })
    }

    fn list_devices(
        &self,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<EnvironmentDevicesInfo, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        Box::pin(async move {
            let rpc = rpc?;
            let resp = OwnerAccessServiceClient::new(rpc)
                .list_owner_devices(&ListOwnerDevicesRequest {}, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(map_owner_devices(resp))
        })
    }

    fn approve_device<'a>(
        &'a self,
        device_id: &'a str,
        expected_code: Option<&'a str>,
        expected_expires_at_ms: Option<i64>,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<bool, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let req = ApproveOwnerDeviceRequest {
            device_id: device_id.to_owned(),
            expected_code: expected_code.unwrap_or_default().to_owned(),
            has_expected_approval: expected_code.is_some(),
            expected_expires_at_ms: expected_expires_at_ms.unwrap_or(0),
        };
        Box::pin(async move {
            let rpc = rpc?;
            let resp = OwnerAccessServiceClient::new(rpc)
                .approve_owner_device(&req, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(resp.done)
        })
    }

    fn deny_device<'a>(
        &'a self,
        device_id: &'a str,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<bool, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let req = DenyOwnerDeviceRequest {
            device_id: device_id.to_owned(),
        };
        Box::pin(async move {
            let rpc = rpc?;
            let resp = OwnerAccessServiceClient::new(rpc)
                .deny_owner_device(&req, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(resp.done)
        })
    }

    fn confirm_owner_device<'a>(
        &'a self,
        device_id: &'a str,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<bool, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let req = ConfirmOwnerDeviceRequest {
            device_id: device_id.to_owned(),
        };
        Box::pin(async move {
            let rpc = rpc?;
            let resp = OwnerAccessServiceClient::new(rpc)
                .confirm_owner_device(&req, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(resp.done)
        })
    }

    fn revoke_owner_device<'a>(
        &'a self,
        device_id: &'a str,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<bool, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let req = RevokeOwnerDeviceRequest {
            device_id: device_id.to_owned(),
        };
        Box::pin(async move {
            let rpc = rpc?;
            let resp = OwnerAccessServiceClient::new(rpc)
                .revoke_owner_device(&req, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(resp.done)
        })
    }

    fn restore_owner_device<'a>(
        &'a self,
        device_id: &'a str,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<bool, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let req = RestoreOwnerDeviceRequest {
            device_id: device_id.to_owned(),
        };
        Box::pin(async move {
            let rpc = rpc?;
            let resp = OwnerAccessServiceClient::new(rpc)
                .restore_owner_device(&req, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(resp.done)
        })
    }

    fn set_owner_policy<'a>(
        &'a self,
        policy: &'a str,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<String, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let req = SetOwnerPolicyRequest {
            policy: policy.to_owned(),
        };
        Box::pin(async move {
            let rpc = rpc?;
            let resp = OwnerAccessServiceClient::new(rpc)
                .set_owner_policy(&req, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(resp.policy)
        })
    }

    fn open_raw_mux_stream(
        &self,
        priority: CarrierStreamPriority,
        compressible: bool,
        open_header: Vec<u8>,
    ) -> Result<Box<dyn CarrierStreamPort>, EnvironmentClientError> {
        let mux_priority = carrier_to_mux_priority(priority);
        let allow_compress = compressible
            && !matches!(
                mux_priority,
                StreamPriority::InteractiveTerminal | StreamPriority::BackgroundTerminal
            );
        let options = StreamOptions::new(mux_priority)
            .with_compressible(allow_compress)
            .with_metadata(open_header);
        let stream = self.with_rpc(|client| {
            client
                .open_raw_stream(&options)
                .map_err(|err| map_mux_error(&err))
        })?;
        Ok(Box::new(LocalCarrierStream { stream }))
    }

    fn open_terminal_records_stream(
        &self,
        priority: TerminalStreamPriority,
    ) -> Result<Box<dyn RecordsStreamPort>, EnvironmentClientError> {
        let mux_priority = match priority {
            TerminalStreamPriority::Interactive => StreamPriority::InteractiveTerminal,
            TerminalStreamPriority::Background => StreamPriority::BackgroundTerminal,
        };
        let stream = self.with_rpc(|client| {
            client
                .open_terminal_records_stream_with_priority(mux_priority)
                .map_err(|err| map_mux_error(&err))
        })?;
        Ok(Box::new(MuxRecordsStream::new(stream)))
    }

    fn unary_rpc_bytes<'a>(
        &'a self,
        method: &'a str,
        request: Vec<u8>,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<Vec<u8>, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let method = method.to_owned();
        Box::pin(async move {
            let rpc = rpc?;
            rpc.unary_bytes(method, request, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)
        })
    }

    fn open_server_stream_bytes<'a>(
        &'a self,
        method: &'a str,
        request: Vec<u8>,
    ) -> BoxFuture<'a, Result<Box<dyn RpcResponseStreamPort>, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let method = method.to_owned();
        Box::pin(async move {
            let rpc = rpc?;
            let call = rpc
                .open_call(method, RpcCallOptions::default())
                .map_err(map_rpc_error)?;
            call.send_request_bytes(request)
                .await
                .map_err(map_rpc_error)?;
            call.close_requests();
            Ok::<Box<dyn RpcResponseStreamPort>, _>(Box::new(MuxRpcResponseStream { call }))
        })
    }

    fn ping(&self, timeout: Duration) -> BoxFuture<'_, Result<(), EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        Box::pin(async move {
            let rpc = rpc?;
            let _ = EnvironmentServiceClient::new(rpc)
                .ping(&PingRequest {}, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(())
        })
    }

    fn prepare_restart(
        &self,
        next_executable: Option<String>,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<PrepareRestartInfo, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        Box::pin(async move {
            let rpc = rpc?;
            let resp = EnvironmentServiceClient::new(rpc)
                .prepare_restart(
                    &PrepareRestartRequest {
                        next_executable: next_executable.unwrap_or_default(),
                    },
                    rpc_options(timeout),
                )
                .await
                .map_err(map_rpc_error)?;
            Ok(map_prepare_restart(resp))
        })
    }

    fn get_local_environment(
        &self,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<LocalEnvironmentInfo, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        Box::pin(async move {
            let rpc = rpc?;
            let resp = CoreManagementServiceClient::new(rpc)
                .get_local_environment(&GetLocalEnvironmentRequest {}, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(map_local_environment(resp))
        })
    }

    fn get_account_link_status(
        &self,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<AccountLinkStatusInfo, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        Box::pin(async move {
            let rpc = rpc?;
            let resp = CoreManagementServiceClient::new(rpc)
                .get_account_link_status(&GetAccountLinkStatusRequest {}, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(map_account_link_status(resp))
        })
    }

    fn get_core_state(
        &self,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<CoreStateSnapshot, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        Box::pin(async move {
            let rpc = rpc?;
            let resp = CoreManagementServiceClient::new(rpc)
                .get_core_state(&GetCoreStateRequest {}, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(map_core_state(resp))
        })
    }

    fn select_core<'a>(
        &'a self,
        socket: &'a str,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<CoreSelectOutcomeInfo, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let socket = socket.to_owned();
        Box::pin(async move {
            let rpc = rpc?;
            let resp = CoreManagementServiceClient::new(rpc)
                .select_core(&SelectCoreRequest { socket }, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(map_select_core(resp))
        })
    }

    fn get_core_log(
        &self,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<Vec<CoreLogEntryInfo>, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        Box::pin(async move {
            let rpc = rpc?;
            let resp = CoreManagementServiceClient::new(rpc)
                .get_core_log(&GetCoreLogRequest {}, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(map_core_log(resp))
        })
    }

    fn report_core_power(
        &self,
        event: CorePowerEvent,
        at_ms: i64,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<CorePowerReport, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let proto_event = to_proto_power_event(event);
        Box::pin(async move {
            let rpc = rpc?;
            let resp = CoreManagementServiceClient::new(rpc)
                .report_core_power(
                    &ReportCorePowerRequest {
                        event: proto_event,
                        at_ms,
                    },
                    rpc_options(timeout),
                )
                .await
                .map_err(map_rpc_error)?;
            Ok(map_power_report(resp))
        })
    }

    fn get_host_daemon_status(
        &self,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<HostDaemonStatusInfo, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        Box::pin(async move {
            let rpc = rpc?;
            let resp = CoreManagementServiceClient::new(rpc)
                .get_host_daemon_status(&GetHostDaemonStatusRequest {}, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(map_host_daemon_status(resp))
        })
    }

    fn watch_activity(
        &self,
    ) -> BoxFuture<'_, Result<Box<dyn ActivityStreamPort>, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        Box::pin(async move {
            // The watch has no deadline, and closes with its connection.
            let stream = EnvironmentServiceClient::new(rpc?)
                .watch_activity(&WatchActivityRequest {}, RpcCallOptions::default())
                .await
                .map_err(map_rpc_error)?;
            Ok::<Box<dyn ActivityStreamPort>, _>(Box::new(LocalActivityStream(stream)))
        })
    }

    fn watch_update_requests(
        &self,
    ) -> BoxFuture<'_, Result<Box<dyn UpdateRequestStreamPort>, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        Box::pin(async move {
            // The watch has no deadline, and closes with its connection.
            let stream = EnvironmentServiceClient::new(rpc?)
                .watch_update_requests(&WatchUpdateRequestsRequest {}, RpcCallOptions::default())
                .await
                .map_err(map_rpc_error)?;
            Ok::<Box<dyn UpdateRequestStreamPort>, _>(Box::new(LocalUpdateRequests(stream)))
        })
    }

    fn report_update(
        &self,
        stage: UpdateStage,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<(), EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        Box::pin(async move {
            let request = ReportUpdateRequest {
                stage: wire_update_stage(stage) as i32,
            };
            EnvironmentServiceClient::new(rpc?)
                .report_update(&request, rpc_options(timeout))
                .await
                .map(drop)
                .map_err(map_rpc_error)
        })
    }

    fn stream_environment(
        &self,
        resume_cursor: Option<EnvironmentStreamCursor>,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<Box<dyn EnvironmentStreamPort>, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        Box::pin(async move {
            let rpc = rpc?;
            let req = StreamEnvironmentRequest {
                resume_cursor: to_proto_stream_cursor(resume_cursor),
            };
            // Subscriptions outlive the unary RPC deadline and close with their connection.
            let stream = EnvironmentStreamServiceClient::new(rpc)
                .stream_environment(&req, RpcCallOptions::default())
                .await
                .map_err(map_rpc_error)?;
            Ok::<Box<dyn EnvironmentStreamPort>, _>(Box::new(LocalEnvironmentStream::new(stream)))
        })
    }

    fn get_inbox_snapshot(
        &self,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<InboxSnapshotInfo, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        Box::pin(async move {
            let rpc = rpc?;
            let resp = InboxServiceClient::new(rpc)
                .get_inbox(&GetInboxRequest {}, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(map_get_inbox_response(resp))
        })
    }

    fn stream_inbox(
        &self,
        resume_cursor: Option<InboxCursorInfo>,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<Box<dyn InboxStreamPort>, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let req = StreamInboxRequest {
            enable_resume: resume_cursor.is_some(),
            resume_cursor: to_proto_inbox_cursor(resume_cursor),
        };
        Box::pin(async move {
            let rpc = rpc?;
            let stream = InboxServiceClient::new(rpc)
                .stream_inbox(&req, RpcCallOptions::default())
                .await
                .map_err(map_rpc_error)?;
            Ok::<Box<dyn InboxStreamPort>, _>(Box::new(LocalInboxStream {
                stream: Some(stream),
            }))
        })
    }

    fn mark_inbox(
        &self,
        action: InboxMarkActionKind,
        target: InboxMarkTarget,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<bool, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let req = build_mark_inbox_request(action, target);
        Box::pin(async move {
            let rpc = rpc?;
            let resp = InboxServiceClient::new(rpc)
                .mark_inbox(&req, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(resp.marked)
        })
    }

    fn decide_operation_approval<'a>(
        &'a self,
        request_id: &'a str,
        decision: OperationApprovalDecisionKind,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<OperationApprovalInfo, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let req = build_decide_operation_approval_request(request_id, decision);
        Box::pin(async move {
            let rpc = rpc?;
            let resp = InboxServiceClient::new(rpc)
                .decide_operation_approval(&req, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            map_decide_operation_approval_response(resp)
        })
    }

    fn stream_inbox_display(
        &self,
        resume_cursor: Option<InboxCursorInfo>,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<Box<dyn InboxDisplayStreamPort>, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let req = build_stream_inbox_display_request(resume_cursor);
        Box::pin(async move {
            let rpc = rpc?;
            let stream = InboxServiceClient::new(rpc)
                .stream_inbox_display(&req, RpcCallOptions::default())
                .await
                .map_err(map_rpc_error)?;
            Ok::<Box<dyn InboxDisplayStreamPort>, _>(Box::new(LocalInboxDisplayStream {
                stream: Some(stream),
            }))
        })
    }

    fn report_handoff_focus(
        &self,
        target: Option<HandoffFocusTarget>,
        since_ms: u64,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<bool, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let req = build_report_handoff_focus_request(target, since_ms);
        Box::pin(async move {
            let rpc = rpc?;
            let resp = NotificationsServiceClient::new(rpc)
                .report_handoff_focus(&req, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(resp.reported)
        })
    }

    fn report_handoff_presence(
        &self,
        away: bool,
        at_ms: u64,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<bool, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let req = build_report_handoff_presence_request(away, at_ms);
        Box::pin(async move {
            let rpc = rpc?;
            let resp = NotificationsServiceClient::new(rpc)
                .report_handoff_presence(&req, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(resp.reported)
        })
    }

    fn get_worktree_catalog<'a>(
        &'a self,
        core_id: &'a str,
        space_id: &'a str,
        source: Option<&'a WorktreeSourceInfo>,
        branch: Option<&'a str>,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<WorktreeCatalogInfo, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let req = build_get_worktree_catalog_request(core_id, space_id, source, branch);
        Box::pin(async move {
            let rpc = rpc?;
            let resp = WorktreeServiceClient::new(rpc)
                .get_worktree_catalog(&req, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(map_get_worktree_catalog_response(resp))
        })
    }

    fn enter_worktree<'a>(
        &'a self,
        core_id: &'a str,
        space_id: &'a str,
        source: &'a WorktreeSourceInfo,
        choice: &'a EnterWorktreeChoice,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<EnterWorktreeInfo, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let req = build_enter_worktree_request(core_id, space_id, source, choice);
        Box::pin(async move {
            let rpc = rpc?;
            let resp = WorktreeServiceClient::new(rpc)
                .enter_worktree(&req, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(map_enter_worktree_response(resp))
        })
    }

    fn get_agent_availability<'a>(
        &'a self,
        core_id: &'a str,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<AgentAvailabilityInfo, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let req = build_get_agent_availability_request(core_id);
        Box::pin(async move {
            let rpc = rpc?;
            let resp = WorktreeServiceClient::new(rpc)
                .get_agent_availability(&req, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(map_get_agent_availability_response(resp))
        })
    }

    fn summon_scratch(
        &self,
        target: ScratchSummonTarget,
        timeout: Duration,
    ) -> BoxFuture<'_, Result<ScratchTerminalInfo, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let req = build_summon_scratch_request(target);
        Box::pin(async move {
            let rpc = rpc?;
            let resp = WorktreeServiceClient::new(rpc)
                .summon_scratch(&req, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(map_summon_scratch_response(resp))
        })
    }

    fn remove_scratch<'a>(
        &'a self,
        environment_id: &'a str,
        core_id: &'a str,
        terminal_id: &'a str,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<bool, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let req = build_remove_scratch_request(environment_id, core_id, terminal_id);
        Box::pin(async move {
            let rpc = rpc?;
            let resp = WorktreeServiceClient::new(rpc)
                .remove_scratch(&req, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(resp.removed)
        })
    }

    fn end_terminal<'a>(
        &'a self,
        environment_id: &'a str,
        core_id: &'a str,
        terminal_id: &'a str,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<(), EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let req = build_end_terminal_request(environment_id, core_id, terminal_id);
        Box::pin(async move {
            TerminalDirectoryServiceClient::new(rpc?)
                .end_terminal(&req, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(())
        })
    }

    fn reconnect_machine<'a>(
        &'a self,
        environment_id: &'a str,
        machine_id: &'a str,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<(), EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let req = ReconnectMachineRequest {
            environment_id: environment_id.to_owned(),
            machine_id: machine_id.to_owned(),
        };
        Box::pin(async move {
            TerminalDirectoryServiceClient::new(rpc?)
                .reconnect_machine(&req, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(())
        })
    }

    fn remove_machine<'a>(
        &'a self,
        environment_id: &'a str,
        machine_id: &'a str,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<(), EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let req = RemoveMachineRequest {
            environment_id: environment_id.to_owned(),
            machine_id: machine_id.to_owned(),
        };
        Box::pin(async move {
            TerminalDirectoryServiceClient::new(rpc?)
                .remove_machine(&req, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(())
        })
    }

    fn remove_worktree<'a>(
        &'a self,
        core_id: &'a str,
        space_id: &'a str,
        step: &'a WorktreeRemovalStep,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<WorktreeRemovalInfo, EnvironmentClientError>> {
        let req = build_remove_worktree_request(core_id, space_id, step);
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        Box::pin(async move {
            let resp = WorktreeServiceClient::new(rpc?)
                .remove_worktree(&req, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(map_remove_worktree_response(resp))
        })
    }

    fn rerun_terminal<'a>(
        &'a self,
        environment_id: &'a str,
        core_id: &'a str,
        terminal_id: &'a str,
        timeout: Duration,
    ) -> BoxFuture<'a, Result<String, EnvironmentClientError>> {
        let rpc = self.with_rpc(|c| Ok(c.rpc().clone()));
        let req = build_rerun_terminal_request(environment_id, core_id, terminal_id);
        Box::pin(async move {
            let resp = TerminalDirectoryServiceClient::new(rpc?)
                .rerun_terminal(&req, rpc_options(timeout))
                .await
                .map_err(map_rpc_error)?;
            Ok(resp.terminal_id)
        })
    }

    fn wait_closed(&self) -> BoxFuture<'_, Option<ChannelClose>> {
        let wait = self
            .client
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .as_ref()
            .map(LocalDaemonClient::wait_closed);
        Box::pin(async move {
            let wait = wait?;
            Some(ChannelClose::Lost(wait.await))
        })
    }

    fn close(&self) {
        let client = self
            .client
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        if let Some(client) = client {
            client.close();
        }
    }
}

struct MuxRpcResponseStream {
    call: RpcCallStream,
}

impl RpcResponseStreamPort for MuxRpcResponseStream {
    fn recv(&mut self) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>> {
        Box::pin(async move { self.call.recv_response_bytes().await.map_err(map_rpc_error) })
    }

    fn cancel(&self) {
        self.call.cancel();
    }
}

trait EnvResponseSource: Send {
    fn recv_next(
        &mut self,
    ) -> BoxFuture<'_, Result<Option<StreamEnvironmentResponse>, EnvironmentClientError>>;
}

impl EnvResponseSource for ServerResponseStream<StreamEnvironmentResponse> {
    fn recv_next(
        &mut self,
    ) -> BoxFuture<'_, Result<Option<StreamEnvironmentResponse>, EnvironmentClientError>> {
        Box::pin(async move { self.recv().await.map_err(map_rpc_error) })
    }
}

struct LocalActivityStream(ServerResponseStream<WatchActivityResponse>);

impl ActivityStreamPort for LocalActivityStream {
    fn next(&mut self) -> BoxFuture<'_, Result<Option<HostActivity>, EnvironmentClientError>> {
        Box::pin(async move {
            while let Some(response) = self.0.recv().await.map_err(map_rpc_error)? {
                if let Some(activity) = map_activity(response.activity) {
                    return Ok(Some(activity));
                }
            }
            Ok(None)
        })
    }
}

struct LocalUpdateRequests(ServerResponseStream<WatchUpdateRequestsResponse>);

impl UpdateRequestStreamPort for LocalUpdateRequests {
    fn next(&mut self) -> BoxFuture<'_, Result<bool, EnvironmentClientError>> {
        Box::pin(async move {
            let request = self.0.recv().await.map_err(map_rpc_error)?;
            Ok(request.is_some())
        })
    }
}

struct StreamCheckout<'a, S> {
    slot: &'a Mutex<Option<S>>,
    closed: &'a CancellationToken,
    stream: Option<S>,
}

impl<S> StreamCheckout<'_, S> {
    fn discard(&mut self) {
        let _ = self.stream.take();
    }
}

impl<S> Drop for StreamCheckout<'_, S> {
    fn drop(&mut self) {
        if let Some(stream) = self.stream.take()
            && !self.closed.is_cancelled()
            && let Ok(mut guard) = self.slot.lock()
        {
            *guard = Some(stream);
        }
    }
}

struct LocalEnvironmentStream<S = ServerResponseStream<StreamEnvironmentResponse>> {
    stream: Mutex<Option<S>>,
    closed: CancellationToken,
}

impl<S> LocalEnvironmentStream<S> {
    fn new(stream: S) -> Self {
        Self {
            stream: Mutex::new(Some(stream)),
            closed: CancellationToken::new(),
        }
    }
}

impl<S: EnvResponseSource + 'static> EnvironmentStreamPort for LocalEnvironmentStream<S> {
    fn next_event(
        &self,
    ) -> BoxFuture<'_, Result<Option<EnvironmentStreamEvent>, EnvironmentClientError>> {
        Box::pin(async move {
            if self.closed.is_cancelled() {
                return Ok(None);
            }
            let taken = self.stream.lock().ok().and_then(|mut guard| guard.take());
            let Some(stream) = taken else {
                return Ok(None);
            };
            let mut checkout = StreamCheckout {
                slot: &self.stream,
                closed: &self.closed,
                stream: Some(stream),
            };
            loop {
                let Some(active) = checkout.stream.as_mut() else {
                    return Ok(None);
                };
                tokio::select! {
                    biased;
                    () = self.closed.cancelled() => {
                        checkout.discard();
                        return Ok(None);
                    }
                    result = active.recv_next() => {
                        match result {
                            Ok(Some(resp)) => {
                                if let Some(event) = map_stream_event(resp) {
                                    return Ok(Some(event));
                                }
                            }
                            Ok(None) => {
                                checkout.discard();
                                return Ok(None);
                            }
                            Err(err) => {
                                checkout.discard();
                                return Err(err);
                            }
                        }
                    }
                }
            }
        })
    }

    fn close(&self) {
        self.closed.cancel();
        if let Ok(mut guard) = self.stream.lock() {
            let _ = guard.take();
        }
    }
}

struct LocalInboxStream {
    stream: Option<ServerResponseStream<StreamInboxResponse>>,
}

struct LocalInboxDisplayStream {
    stream: Option<ServerResponseStream<StreamInboxDisplayResponse>>,
}

impl InboxDisplayStreamPort for LocalInboxDisplayStream {
    fn next_event(
        &mut self,
    ) -> BoxFuture<'_, Result<Option<InboxDisplayStreamEvent>, EnvironmentClientError>> {
        Box::pin(async move {
            let Some(stream) = self.stream.as_mut() else {
                return Ok(None);
            };
            loop {
                match stream.recv().await {
                    Ok(Some(resp)) => {
                        if let Some(event) = map_stream_inbox_display_response(resp) {
                            return Ok(Some(event));
                        }
                    }
                    Ok(None) => {
                        self.stream = None;
                        return Ok(None);
                    }
                    Err(err) => {
                        self.stream = None;
                        return Err(map_rpc_error(err));
                    }
                }
            }
        })
    }

    fn close(&mut self) {
        self.stream = None;
    }
}

impl InboxStreamPort for LocalInboxStream {
    fn next_event(
        &mut self,
    ) -> BoxFuture<'_, Result<Option<InboxStreamEvent>, EnvironmentClientError>> {
        Box::pin(async move {
            let Some(stream) = self.stream.as_mut() else {
                return Ok(None);
            };
            loop {
                match stream.recv().await {
                    Ok(Some(resp)) => {
                        if let Some(event) = map_stream_inbox_response(resp) {
                            return Ok(Some(event));
                        }
                    }
                    Ok(None) => return Ok(None),
                    Err(err) => return Err(map_rpc_error(err)),
                }
            }
        })
    }

    fn close(&mut self) {
        let _ = self.stream.take();
    }
}

fn carrier_to_mux_priority(priority: CarrierStreamPriority) -> StreamPriority {
    match priority {
        CarrierStreamPriority::Control => StreamPriority::Control,
        CarrierStreamPriority::InteractiveTerminal => StreamPriority::InteractiveTerminal,
        CarrierStreamPriority::Metadata => StreamPriority::Metadata,
        CarrierStreamPriority::BackgroundTerminal => StreamPriority::BackgroundTerminal,
        CarrierStreamPriority::Bulk => StreamPriority::Bulk,
    }
}

struct LocalCarrierStream {
    stream: MuxStream,
}

impl CarrierStreamPort for LocalCarrierStream {
    fn send(&self, bytes: Vec<u8>) -> BoxFuture<'_, Result<(), EnvironmentClientError>> {
        Box::pin(async move {
            self.stream
                .send(bytes)
                .await
                .map_err(|err| map_mux_error(&err))
        })
    }

    fn recv(&self) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>> {
        Box::pin(async move { self.stream.recv().await.map_err(|err| map_mux_error(&err)) })
    }

    fn close(&self) {
        self.stream.close();
    }

    fn reset(&self) {
        self.stream.reset();
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt;
    use std::sync::Arc;
    use std::time::Duration;

    use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
    use sigo_rpc::{StatusCode, Trailer, encode_trailer_frame};
    use sigo_types::error::ErrorKind;
    use tokio::net::UnixListener;
    use tokio::sync::mpsc;

    use super::*;

    #[tokio::test]
    async fn local_wait_closed_resolves_when_daemon_socket_session_closes() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir =
            PathBuf::from("/tmp").join(format!("sigo-local-close-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).unwrap();
        let socket = dir.join("daemon.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o600)).unwrap();
        let (close_tx, close_rx) = tokio::sync::oneshot::channel::<()>();
        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let session = MuxSession::open_local_unix(
                stream,
                SessionRole::Responder,
                SessionOptions::default(),
            )
            .unwrap();
            let _ = close_rx.await;
            session.close("daemon shutting down");
            tokio::time::sleep(Duration::from_millis(50)).await;
        });

        let connector = LocalUnixConnector;
        let target = TransportTarget::Local {
            state_dir: dir.clone(),
        };
        let conn = connector
            .connect(&target, Duration::from_secs(2))
            .await
            .unwrap();
        let _ = close_tx.send(());
        let reason = tokio::time::timeout(Duration::from_secs(2), conn.wait_closed())
            .await
            .expect("wait_closed must resolve on session close")
            .expect("closed session reports a reason");
        assert!(matches!(reason, ChannelClose::Lost(text) if !text.is_empty()));
        server.await.unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A draining Host daemon answers a records stream with an RPC trailer. Read as records, its
    /// first four bytes are a length far over the limit ("Terminal record too_large: record").
    #[tokio::test]
    async fn a_refused_records_stream_reports_the_refusal_and_not_record_bytes() {
        let dir = PathBuf::from("/tmp").join(format!("sigo-refused-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).unwrap();
        let socket = dir.join("daemon.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o600)).unwrap();
        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let session = MuxSession::open_local_unix(
                stream,
                SessionRole::Responder,
                SessionOptions::default(),
            )
            .unwrap();
            let refused = session.accept_stream().await.unwrap();
            let trailer = Trailer::error(
                StatusCode::Unavailable,
                "unavailable",
                "Host daemon is draining.",
            );
            refused.send(encode_trailer_frame(&trailer)).await.unwrap();
            refused.close_and_flush().await;
            let served = session.accept_stream().await.unwrap();
            // A hello record, then a record whose own first byte is the trailer tag.
            for bytes in [vec![7, 0, 0, 0, 0x41], vec![1, 0, 0, 0, 0x4b]] {
                served.send(bytes).await.unwrap();
            }
            session.closed().await;
        });

        let target = TransportTarget::Local {
            state_dir: dir.clone(),
        };
        let conn = LocalUnixConnector
            .connect(&target, Duration::from_secs(2))
            .await
            .unwrap();
        let refused = conn
            .open_terminal_records_stream(TerminalStreamPriority::Interactive)
            .unwrap();
        let Err(EnvironmentClientError::Call(err)) = refused.recv().await else {
            panic!("the refusal must reach the caller as a call error");
        };
        assert_eq!(err.kind, ErrorKind::Unavailable);
        assert!(
            err.to_string().contains("Host daemon is draining."),
            "{err}"
        );

        let served = conn
            .open_terminal_records_stream(TerminalStreamPriority::Background)
            .unwrap();
        assert_eq!(
            served.recv().await.unwrap(),
            Some(vec![7, 0, 0, 0, 0x41]),
            "records pass unchanged"
        );
        assert_eq!(served.recv().await.unwrap(), Some(vec![1, 0, 0, 0, 0x4b]));
        conn.close();
        server.await.unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    struct ChannelResponseSource {
        rx: mpsc::UnboundedReceiver<
            Result<Option<StreamEnvironmentResponse>, EnvironmentClientError>,
        >,
    }

    impl EnvResponseSource for ChannelResponseSource {
        fn recv_next(
            &mut self,
        ) -> BoxFuture<'_, Result<Option<StreamEnvironmentResponse>, EnvironmentClientError>>
        {
            Box::pin(async move {
                match self.rx.recv().await {
                    Some(res) => res,
                    None => Ok(None),
                }
            })
        }
    }

    #[tokio::test]
    async fn close_immediately_interrupts_pending_next_event() {
        let (_tx, rx) = mpsc::unbounded_channel();
        let stream = Arc::new(LocalEnvironmentStream::new(ChannelResponseSource { rx }));

        let reader = Arc::clone(&stream);
        let handle = tokio::spawn(async move { reader.next_event().await });

        // Yield so `next_event` enters `recv_next().await` without holding any lock.
        tokio::task::yield_now().await;
        tokio::time::sleep(Duration::from_millis(10)).await;

        stream.close();

        let result = tokio::time::timeout(Duration::from_millis(200), handle)
            .await
            .expect("close must immediately interrupt pending next_event")
            .expect("reader task did not panic");
        assert!(matches!(result, Ok(None)));

        // Subsequent reads also return Ok(None) immediately.
        let after = stream.next_event().await;
        assert!(matches!(after, Ok(None)));
    }
}
