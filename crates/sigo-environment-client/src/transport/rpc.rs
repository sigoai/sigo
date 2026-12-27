//! Typed Environment RPCs shared by Unix and Relay connections.

mod streams;
#[cfg(test)]
mod tests;

use std::time::Duration;

use self::streams::InboxStream;
pub use self::streams::{
    ActivityStream, EnvironmentStream, InboxDisplayStream, UpdateRequestStream,
};
use super::{EnvironmentConnectionPort, RpcResponseStreamPort};
use crate::core_mgmt::{
    AccountLinkStatusInfo, CoreLogEntryInfo, CorePowerEvent, CorePowerReport,
    CoreSelectOutcomeInfo, CoreStateSnapshot, EnvironmentStreamCursor, EnvironmentStreamEvent,
    HostDaemonStatusInfo, LocalEnvironmentInfo, PrepareRestartInfo,
};
use crate::error::{CallError, EnvironmentClientError};
use crate::inbox_handoff::{
    HandoffFocusTarget, InboxCursorInfo, InboxDisplayStreamEvent, InboxMarkActionKind,
    InboxMarkTarget, InboxSnapshotInfo, InboxStreamEvent, InboxStreamPort,
    OperationApprovalDecisionKind, OperationApprovalInfo, build_decide_operation_approval_request,
    build_mark_inbox_request, build_report_handoff_focus_request,
    build_report_handoff_presence_request, build_stream_inbox_display_request,
    map_decide_operation_approval_response, map_get_inbox_response,
    map_stream_inbox_display_response, map_stream_inbox_response, to_proto_inbox_cursor,
};
use crate::proto_edge::{
    build_create_terminal_request, build_end_terminal_request, build_rename_space_request,
    build_rerun_terminal_request, map_account_link_status, map_activity, map_catalog, map_core_log,
    map_core_state, map_diagnostics, map_edit_layout, map_hello, map_host_daemon_status, map_inbox,
    map_link_account, map_local_environment, map_owner_devices, map_power_report,
    map_prepare_restart, map_read_layout, map_remote_devices, map_rpc_error, map_select_core,
    map_status, map_stream_event, to_proto_power_event, to_proto_stream_cursor,
};
use crate::types::{
    CreateTerminalSpec, DaemonDiagnostics, DaemonStatus, EnvironmentCatalog,
    EnvironmentDevicesInfo, EnvironmentInbox, HelloInfo, LayoutEditOutcome, LayoutSnapshot,
    LinkAccountResult, UpdateStage,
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
use prost::Message;
use sigo_protocol::environment::v1 as wire;
use sigo_protocol::{
    access::v1::{
        ApproveDeviceRequest, ApproveDeviceResponse, ApproveOwnerDeviceRequest,
        ApproveOwnerDeviceResponse, ConfirmOwnerDeviceRequest, ConfirmOwnerDeviceResponse,
        DenyDeviceRequest, DenyDeviceResponse, DenyOwnerDeviceRequest, DenyOwnerDeviceResponse,
        ListDevicesRequest, ListDevicesResponse, ListOwnerDevicesRequest, ListOwnerDevicesResponse,
        RestoreOwnerDeviceRequest, RestoreOwnerDeviceResponse, RevokeDeviceRequest,
        RevokeDeviceResponse, RevokeOwnerDeviceRequest, RevokeOwnerDeviceResponse,
        SetOwnerPolicyRequest, SetOwnerPolicyResponse, device_access_service, owner_access_service,
    },
    environment::v1::{
        DiagnosticsRequest, GetAccountLinkStatusRequest, GetAccountLinkStatusResponse,
        GetCoreLogRequest, GetCoreLogResponse, GetCoreStateRequest, GetCoreStateResponse,
        GetHostDaemonStatusRequest, GetHostDaemonStatusResponse, GetLocalEnvironmentRequest,
        GetLocalEnvironmentResponse, HelloRequest, LinkAccountRequest, LinkAccountResponse,
        PingRequest, PingResponse, PrepareRestartRequest, PrepareRestartResponse,
        ReportCorePowerRequest, ReportCorePowerResponse, ReportUpdateRequest, ReportUpdateResponse,
        SelectCoreRequest, SelectCoreResponse, StatusRequest, StreamEnvironmentRequest,
        WatchActivityRequest, WatchUpdateRequestsRequest, core_management_service,
        environment_service, environment_stream_service,
    },
    layout::v1::{EditLayoutResponse, ReadLayoutRequest, ReadLayoutResponse, layout_service},
    notifications::v1::{
        ReportHandoffFocusResponse, ReportHandoffPresenceResponse, notifications_service,
    },
    terminals::v1::{
        DecideOperationApprovalResponse, EndTerminalResponse, EnterWorktreeResponse,
        GetAgentAvailabilityResponse, GetCatalogRequest, GetCatalogResponse, GetInboxRequest,
        GetInboxResponse, GetWorktreeCatalogResponse, MarkInboxResponse, ReconnectMachineRequest,
        ReconnectMachineResponse, RemoveMachineRequest, RemoveMachineResponse,
        RemoveScratchResponse, RemoveWorktreeResponse, RerunTerminalResponse, StreamInboxRequest,
        SummonScratchResponse, inbox_service, terminal_directory_service, workbench_service,
        worktree_service,
    },
};
use sigo_types::error::{ErrorKind, codes};
use sigo_types::id::{ApprovalRequestId, CoreId, DeviceId, EnvironmentId, SpaceId, TerminalId};

pub(crate) struct EnvironmentConnection {
    pub(crate) transport: Box<dyn EnvironmentConnectionPort>,
    local: bool,
}

impl EnvironmentConnection {
    pub(crate) fn new(
        transport: Box<dyn EnvironmentConnectionPort>,
        target: &crate::types::TransportTarget,
    ) -> Self {
        Self {
            transport,
            local: matches!(target, crate::types::TransportTarget::Local { .. }),
        }
    }

    async fn unary<T: Message + Default>(
        &self,
        method: &str,
        request: &impl Message,
        timeout: Duration,
    ) -> Result<T, EnvironmentClientError> {
        let bytes = self
            .transport
            .unary_rpc_bytes(method, request.encode_to_vec(), timeout)
            .await?;
        decode(&bytes)
    }

    async fn stream(
        &self,
        method: &str,
        request: &impl Message,
        timeout: Option<Duration>,
    ) -> Result<Box<dyn RpcResponseStreamPort>, EnvironmentClientError> {
        self.transport
            .open_server_stream_bytes(method, request.encode_to_vec(), timeout)
            .await
    }
}

fn decode<T: Message + Default>(bytes: &[u8]) -> Result<T, EnvironmentClientError> {
    T::decode(bytes).map_err(|error| map_rpc_error(sigo_rpc::RpcError::Decode(error)))
}

const fn wire_update_stage(stage: UpdateStage) -> wire::UpdateStage {
    match stage {
        UpdateStage::Downloading => wire::UpdateStage::Downloading,
        UpdateStage::Installing => wire::UpdateStage::Installing,
        UpdateStage::UpToDate => wire::UpdateStage::UpToDate,
        UpdateStage::Failed => wire::UpdateStage::Failed,
    }
}

fn owner_only(call: &str) -> EnvironmentClientError {
    CallError::domain(
        ErrorKind::PermissionDenied,
        codes::OWNER_ONLY,
        format!("{call} requires a local Host daemon connection"),
    )
    .into()
}
impl EnvironmentConnection {
    pub(crate) async fn hello(
        &self,
        app_version: &str,
        features: &[String],
        timeout: Duration,
    ) -> Result<HelloInfo, EnvironmentClientError> {
        let req = HelloRequest {
            protocol_versions: sigo_protocol::SUPPORTED_PROTOCOL_VERSIONS.to_vec(),
            app_version: app_version.to_owned(),
            features: features.to_vec(),
        };
        let resp = self
            .unary(environment_service::methods::HELLO, &req, timeout)
            .await?;
        map_hello(resp)
    }

    pub(crate) async fn status(
        &self,
        timeout: Duration,
    ) -> Result<DaemonStatus, EnvironmentClientError> {
        let resp = self
            .unary(
                environment_service::methods::STATUS,
                &StatusRequest {},
                timeout,
            )
            .await?;
        map_status(resp)
    }

    pub(crate) async fn diagnostics(
        &self,
        timeout: Duration,
    ) -> Result<DaemonDiagnostics, EnvironmentClientError> {
        let resp = self
            .unary(
                environment_service::methods::DIAGNOSTICS,
                &DiagnosticsRequest {},
                timeout,
            )
            .await?;
        map_diagnostics(resp)
    }

    pub(crate) async fn get_catalog(
        &self,
        timeout: Duration,
    ) -> Result<EnvironmentCatalog, EnvironmentClientError> {
        let resp: GetCatalogResponse = self
            .unary(
                workbench_service::methods::GET_CATALOG,
                &GetCatalogRequest {},
                timeout,
            )
            .await?;
        map_catalog(resp)
    }

    pub(crate) async fn get_inbox(
        &self,
        timeout: Duration,
    ) -> Result<EnvironmentInbox, EnvironmentClientError> {
        map_inbox(self.inbox(timeout).await?)
    }

    async fn inbox(&self, timeout: Duration) -> Result<GetInboxResponse, EnvironmentClientError> {
        self.unary(
            inbox_service::methods::GET_INBOX,
            &GetInboxRequest {},
            timeout,
        )
        .await
    }

    pub(crate) async fn read_layout(
        &self,
        core_id: &CoreId,
        timeout: Duration,
    ) -> Result<LayoutSnapshot, EnvironmentClientError> {
        let core_id = core_id.to_string();
        let resp: ReadLayoutResponse = self
            .unary(
                layout_service::methods::READ_LAYOUT,
                &ReadLayoutRequest {
                    core_id,
                    create_operation_id: None,
                },
                timeout,
            )
            .await?;
        Ok(map_read_layout(resp))
    }

    pub(crate) async fn create_terminal(
        &self,
        core_id: &CoreId,
        version: u64,
        spec: CreateTerminalSpec,
        timeout: Duration,
    ) -> Result<LayoutEditOutcome, EnvironmentClientError> {
        let req = build_create_terminal_request(core_id, version, spec);
        let resp: EditLayoutResponse = self
            .unary(layout_service::methods::EDIT_LAYOUT, &req, timeout)
            .await?;
        map_edit_layout(resp)
    }

    pub(crate) async fn rename_space(
        &self,
        core_id: &CoreId,
        version: u64,
        space_id: &SpaceId,
        name: &str,
        timeout: Duration,
    ) -> Result<LayoutEditOutcome, EnvironmentClientError> {
        let req = build_rename_space_request(core_id, version, space_id, name);
        let resp: EditLayoutResponse = self
            .unary(layout_service::methods::EDIT_LAYOUT, &req, timeout)
            .await?;
        map_edit_layout(resp)
    }

    pub(crate) async fn link_account(
        &self,
        service_origin: &str,
        bearer: Option<&str>,
        replaces: Option<&str>,
        timeout: Duration,
    ) -> Result<LinkAccountResult, EnvironmentClientError> {
        if !self.local {
            return Err(owner_only("link_account"));
        }

        let req = LinkAccountRequest {
            service: service_origin.to_owned(),
            bearer: bearer.map(str::to_owned),
            replaces: replaces.map(str::to_owned),
        };
        let resp: LinkAccountResponse = self
            .unary(
                core_management_service::methods::LINK_ACCOUNT,
                &req,
                timeout,
            )
            .await?;
        map_link_account(resp)
    }

    pub(crate) async fn list_devices(
        &self,
        timeout: Duration,
    ) -> Result<EnvironmentDevicesInfo, EnvironmentClientError> {
        if !self.local {
            let resp: ListDevicesResponse = self
                .unary(
                    device_access_service::methods::LIST_DEVICES,
                    &ListDevicesRequest {},
                    timeout,
                )
                .await?;
            return map_remote_devices(resp);
        }

        let resp: ListOwnerDevicesResponse = self
            .unary(
                owner_access_service::methods::LIST_OWNER_DEVICES,
                &ListOwnerDevicesRequest {},
                timeout,
            )
            .await?;
        map_owner_devices(resp)
    }

    pub(crate) async fn approve_device(
        &self,
        device_id: &DeviceId,
        expected_code: Option<&str>,
        expected_expires_at_ms: Option<i64>,
        timeout: Duration,
    ) -> Result<bool, EnvironmentClientError> {
        if !self.local {
            let req = ApproveDeviceRequest {
                device_id: device_id.to_string(),
                code: expected_code.unwrap_or_default().to_owned(),
                expires_at_ms: expected_expires_at_ms.unwrap_or_default(),
            };
            let resp: ApproveDeviceResponse = self
                .unary(
                    device_access_service::methods::APPROVE_DEVICE,
                    &req,
                    timeout,
                )
                .await?;
            return Ok(resp.approved);
        }

        let req = ApproveOwnerDeviceRequest {
            device_id: device_id.to_string(),
            expected_code: expected_code.unwrap_or_default().to_owned(),
            has_expected_approval: expected_code.is_some(),
            expected_expires_at_ms: expected_expires_at_ms.unwrap_or(0),
        };
        let resp: ApproveOwnerDeviceResponse = self
            .unary(
                owner_access_service::methods::APPROVE_OWNER_DEVICE,
                &req,
                timeout,
            )
            .await?;
        Ok(resp.done)
    }

    pub(crate) async fn deny_device(
        &self,
        device_id: &DeviceId,
        timeout: Duration,
    ) -> Result<bool, EnvironmentClientError> {
        if !self.local {
            let req = DenyDeviceRequest {
                device_id: device_id.to_string(),
            };
            let resp: DenyDeviceResponse = self
                .unary(device_access_service::methods::DENY_DEVICE, &req, timeout)
                .await?;
            return Ok(resp.denied);
        }

        let req = DenyOwnerDeviceRequest {
            device_id: device_id.to_string(),
        };
        let resp: DenyOwnerDeviceResponse = self
            .unary(
                owner_access_service::methods::DENY_OWNER_DEVICE,
                &req,
                timeout,
            )
            .await?;
        Ok(resp.done)
    }

    pub(crate) async fn confirm_owner_device(
        &self,
        device_id: &DeviceId,
        timeout: Duration,
    ) -> Result<bool, EnvironmentClientError> {
        if !self.local {
            return Err(owner_only("confirm_owner_device"));
        }

        let req = ConfirmOwnerDeviceRequest {
            device_id: device_id.to_string(),
        };
        let resp: ConfirmOwnerDeviceResponse = self
            .unary(
                owner_access_service::methods::CONFIRM_OWNER_DEVICE,
                &req,
                timeout,
            )
            .await?;
        Ok(resp.done)
    }

    pub(crate) async fn revoke_owner_device(
        &self,
        device_id: &DeviceId,
        timeout: Duration,
    ) -> Result<bool, EnvironmentClientError> {
        if !self.local {
            return Err(owner_only("revoke_owner_device"));
        }

        let req = RevokeOwnerDeviceRequest {
            device_id: device_id.to_string(),
        };
        let resp: RevokeOwnerDeviceResponse = self
            .unary(
                owner_access_service::methods::REVOKE_OWNER_DEVICE,
                &req,
                timeout,
            )
            .await?;
        Ok(resp.done)
    }

    pub(crate) async fn restore_owner_device(
        &self,
        device_id: &DeviceId,
        timeout: Duration,
    ) -> Result<bool, EnvironmentClientError> {
        if !self.local {
            return Err(owner_only("restore_owner_device"));
        }

        let req = RestoreOwnerDeviceRequest {
            device_id: device_id.to_string(),
        };
        let resp: RestoreOwnerDeviceResponse = self
            .unary(
                owner_access_service::methods::RESTORE_OWNER_DEVICE,
                &req,
                timeout,
            )
            .await?;
        Ok(resp.done)
    }

    pub(crate) async fn set_owner_policy(
        &self,
        policy: &str,
        timeout: Duration,
    ) -> Result<String, EnvironmentClientError> {
        if !self.local {
            return Err(owner_only("set_owner_policy"));
        }

        let req = SetOwnerPolicyRequest {
            policy: policy.to_owned(),
        };
        let resp: SetOwnerPolicyResponse = self
            .unary(
                owner_access_service::methods::SET_OWNER_POLICY,
                &req,
                timeout,
            )
            .await?;
        Ok(resp.policy)
    }

    pub(crate) async fn ping(&self, timeout: Duration) -> Result<(), EnvironmentClientError> {
        // Relay keeps its own channel alive and does not probe the local daemon on wake.
        if !self.local {
            return Ok(());
        }
        let _: PingResponse = self
            .unary(environment_service::methods::PING, &PingRequest {}, timeout)
            .await?;
        Ok(())
    }

    pub(crate) async fn prepare_restart(
        &self,
        next_executable: Option<String>,
        timeout: Duration,
    ) -> Result<PrepareRestartInfo, EnvironmentClientError> {
        if !self.local {
            return Err(CallError::unsupported("PrepareRestart").into());
        }

        let resp: PrepareRestartResponse = self
            .unary(
                environment_service::methods::PREPARE_RESTART,
                &PrepareRestartRequest {
                    next_executable: next_executable.unwrap_or_default(),
                },
                timeout,
            )
            .await?;
        Ok(map_prepare_restart(resp))
    }

    pub(crate) async fn get_local_environment(
        &self,
        timeout: Duration,
    ) -> Result<LocalEnvironmentInfo, EnvironmentClientError> {
        if !self.local {
            return Err(CallError::unsupported("CoreManagementService").into());
        }

        let resp: GetLocalEnvironmentResponse = self
            .unary(
                core_management_service::methods::GET_LOCAL_ENVIRONMENT,
                &GetLocalEnvironmentRequest {},
                timeout,
            )
            .await?;
        map_local_environment(resp)
    }

    pub(crate) async fn get_account_link_status(
        &self,
        timeout: Duration,
    ) -> Result<AccountLinkStatusInfo, EnvironmentClientError> {
        if !self.local {
            return Err(CallError::unsupported("CoreManagementService").into());
        }

        let resp: GetAccountLinkStatusResponse = self
            .unary(
                core_management_service::methods::GET_ACCOUNT_LINK_STATUS,
                &GetAccountLinkStatusRequest {},
                timeout,
            )
            .await?;
        map_account_link_status(resp)
    }

    pub(crate) async fn get_core_state(
        &self,
        timeout: Duration,
    ) -> Result<CoreStateSnapshot, EnvironmentClientError> {
        if !self.local {
            return Err(CallError::unsupported("CoreManagementService").into());
        }

        let resp: GetCoreStateResponse = self
            .unary(
                core_management_service::methods::GET_CORE_STATE,
                &GetCoreStateRequest {},
                timeout,
            )
            .await?;
        map_core_state(resp)
    }

    pub(crate) async fn select_core(
        &self,
        socket: &str,
        timeout: Duration,
    ) -> Result<CoreSelectOutcomeInfo, EnvironmentClientError> {
        if !self.local {
            return Err(CallError::unsupported("CoreManagementService").into());
        }

        let resp: SelectCoreResponse = self
            .unary(
                core_management_service::methods::SELECT_CORE,
                &SelectCoreRequest {
                    socket: socket.to_owned(),
                },
                timeout,
            )
            .await?;
        Ok(map_select_core(resp))
    }

    pub(crate) async fn get_core_log(
        &self,
        timeout: Duration,
    ) -> Result<Vec<CoreLogEntryInfo>, EnvironmentClientError> {
        if !self.local {
            return Err(CallError::unsupported("CoreManagementService").into());
        }

        let resp: GetCoreLogResponse = self
            .unary(
                core_management_service::methods::GET_CORE_LOG,
                &GetCoreLogRequest {},
                timeout,
            )
            .await?;
        Ok(map_core_log(resp))
    }

    pub(crate) async fn report_core_power(
        &self,
        event: CorePowerEvent,
        at_ms: i64,
        timeout: Duration,
    ) -> Result<CorePowerReport, EnvironmentClientError> {
        if !self.local {
            return Err(CallError::unsupported("CoreManagementService").into());
        }

        let proto_event = to_proto_power_event(event);
        let resp: ReportCorePowerResponse = self
            .unary(
                core_management_service::methods::REPORT_CORE_POWER,
                &ReportCorePowerRequest {
                    event: proto_event,
                    at_ms,
                },
                timeout,
            )
            .await?;
        Ok(map_power_report(resp))
    }

    pub(crate) async fn get_host_daemon_status(
        &self,
        timeout: Duration,
    ) -> Result<HostDaemonStatusInfo, EnvironmentClientError> {
        if !self.local {
            return Err(CallError::unsupported("CoreManagementService").into());
        }

        let resp: GetHostDaemonStatusResponse = self
            .unary(
                core_management_service::methods::GET_HOST_DAEMON_STATUS,
                &GetHostDaemonStatusRequest {},
                timeout,
            )
            .await?;
        Ok(map_host_daemon_status(resp))
    }

    pub(crate) async fn watch_activity(&self) -> Result<ActivityStream, EnvironmentClientError> {
        if !self.local {
            return Err(CallError::unsupported("watch_activity").into());
        }
        let stream = self
            .stream(
                environment_service::methods::WATCH_ACTIVITY,
                &WatchActivityRequest {},
                None,
            )
            .await?;
        Ok(ActivityStream(stream))
    }

    pub(crate) async fn watch_update_requests(
        &self,
    ) -> Result<UpdateRequestStream, EnvironmentClientError> {
        if !self.local {
            return Err(CallError::unsupported("watch_update_requests").into());
        }
        let stream = self
            .stream(
                environment_service::methods::WATCH_UPDATE_REQUESTS,
                &WatchUpdateRequestsRequest {},
                None,
            )
            .await?;
        Ok(UpdateRequestStream(stream))
    }

    pub(crate) async fn report_update(
        &self,
        stage: UpdateStage,
        timeout: Duration,
    ) -> Result<(), EnvironmentClientError> {
        if !self.local {
            return Err(CallError::unsupported("report_update").into());
        }
        let request = ReportUpdateRequest {
            stage: wire_update_stage(stage) as i32,
        };
        let _: ReportUpdateResponse = self
            .unary(
                environment_service::methods::REPORT_UPDATE,
                &request,
                timeout,
            )
            .await?;
        Ok(())
    }

    pub(crate) async fn stream_environment(
        &self,
        resume_cursor: Option<EnvironmentStreamCursor>,
        _timeout: Duration,
    ) -> Result<EnvironmentStream, EnvironmentClientError> {
        if !self.local {
            return Err(CallError::unsupported("StreamEnvironment").into());
        }
        let req = StreamEnvironmentRequest {
            resume_cursor: to_proto_stream_cursor(resume_cursor),
        };
        let stream = self
            .stream(
                environment_stream_service::methods::STREAM_ENVIRONMENT,
                &req,
                None,
            )
            .await?;
        Ok(EnvironmentStream::new(stream))
    }

    pub(crate) async fn get_inbox_snapshot(
        &self,
        timeout: Duration,
    ) -> Result<InboxSnapshotInfo, EnvironmentClientError> {
        if !self.local {
            return Ok(InboxSnapshotInfo::default());
        }
        map_get_inbox_response(self.inbox(timeout).await?)
    }

    pub(crate) async fn stream_inbox(
        &self,
        resume_cursor: Option<InboxCursorInfo>,
        _timeout: Duration,
    ) -> Result<Box<dyn InboxStreamPort>, EnvironmentClientError> {
        if !self.local {
            return Err(CallError::unsupported("StreamInbox").into());
        }
        let req = StreamInboxRequest {
            enable_resume: resume_cursor.is_some(),
            resume_cursor: to_proto_inbox_cursor(resume_cursor),
        };
        let stream = self
            .stream(inbox_service::methods::STREAM_INBOX, &req, None)
            .await?;
        Ok(Box::new(InboxStream {
            stream: Some(stream),
        }))
    }

    pub(crate) async fn mark_inbox(
        &self,
        action: InboxMarkActionKind,
        target: InboxMarkTarget,
        timeout: Duration,
    ) -> Result<bool, EnvironmentClientError> {
        if !self.local {
            return Ok(false);
        }

        let req = build_mark_inbox_request(action, target);
        let resp: MarkInboxResponse = self
            .unary(inbox_service::methods::MARK_INBOX, &req, timeout)
            .await?;
        Ok(resp.marked)
    }

    pub(crate) async fn decide_operation_approval(
        &self,
        request_id: &ApprovalRequestId,
        decision: OperationApprovalDecisionKind,
        timeout: Duration,
    ) -> Result<OperationApprovalInfo, EnvironmentClientError> {
        let req = build_decide_operation_approval_request(request_id, decision);
        let resp: DecideOperationApprovalResponse = self
            .unary(
                inbox_service::methods::DECIDE_OPERATION_APPROVAL,
                &req,
                timeout,
            )
            .await?;
        map_decide_operation_approval_response(resp)
    }

    pub(crate) async fn stream_inbox_display(
        &self,
        resume_cursor: Option<InboxCursorInfo>,
        timeout: Duration,
    ) -> Result<InboxDisplayStream, EnvironmentClientError> {
        let req = build_stream_inbox_display_request(resume_cursor);
        // Remote display calls retain the Relay deadline. Local subscriptions last for the channel.
        let stream = self
            .stream(
                inbox_service::methods::STREAM_INBOX_DISPLAY,
                &req,
                (!self.local).then_some(timeout),
            )
            .await?;
        Ok(InboxDisplayStream {
            stream: Some(stream),
        })
    }

    pub(crate) async fn report_handoff_focus(
        &self,
        target: Option<HandoffFocusTarget>,
        since_ms: u64,
        timeout: Duration,
    ) -> Result<bool, EnvironmentClientError> {
        if !self.local {
            return Ok(false);
        }

        let req = build_report_handoff_focus_request(target, since_ms);
        let resp: ReportHandoffFocusResponse = self
            .unary(
                notifications_service::methods::REPORT_HANDOFF_FOCUS,
                &req,
                timeout,
            )
            .await?;
        Ok(resp.reported)
    }

    pub(crate) async fn report_handoff_presence(
        &self,
        away: bool,
        at_ms: u64,
        timeout: Duration,
    ) -> Result<bool, EnvironmentClientError> {
        if !self.local {
            return Ok(false);
        }

        let req = build_report_handoff_presence_request(away, at_ms);
        let resp: ReportHandoffPresenceResponse = self
            .unary(
                notifications_service::methods::REPORT_HANDOFF_PRESENCE,
                &req,
                timeout,
            )
            .await?;
        Ok(resp.reported)
    }

    pub(crate) async fn get_worktree_catalog(
        &self,
        core_id: &CoreId,
        space_id: &SpaceId,
        source: Option<&WorktreeSourceInfo>,
        branch: Option<&str>,
        timeout: Duration,
    ) -> Result<WorktreeCatalogInfo, EnvironmentClientError> {
        if !self.local {
            return Err(CallError::unsupported("GetWorktreeCatalog").into());
        }

        let req = build_get_worktree_catalog_request(core_id, space_id, source, branch);
        let resp: GetWorktreeCatalogResponse = self
            .unary(
                worktree_service::methods::GET_WORKTREE_CATALOG,
                &req,
                timeout,
            )
            .await?;
        map_get_worktree_catalog_response(resp)
    }

    pub(crate) async fn enter_worktree(
        &self,
        core_id: &CoreId,
        space_id: &SpaceId,
        source: &WorktreeSourceInfo,
        choice: &EnterWorktreeChoice,
        timeout: Duration,
    ) -> Result<EnterWorktreeInfo, EnvironmentClientError> {
        let req = build_enter_worktree_request(core_id, space_id, source, choice);
        let resp: EnterWorktreeResponse = self
            .unary(worktree_service::methods::ENTER_WORKTREE, &req, timeout)
            .await?;
        map_enter_worktree_response(resp)
    }

    pub(crate) async fn get_agent_availability(
        &self,
        core_id: &CoreId,
        timeout: Duration,
    ) -> Result<AgentAvailabilityInfo, EnvironmentClientError> {
        let req = build_get_agent_availability_request(core_id);
        let resp: GetAgentAvailabilityResponse = self
            .unary(
                worktree_service::methods::GET_AGENT_AVAILABILITY,
                &req,
                timeout,
            )
            .await?;
        Ok(map_get_agent_availability_response(resp))
    }

    pub(crate) async fn summon_scratch(
        &self,
        target: ScratchSummonTarget,
        timeout: Duration,
    ) -> Result<ScratchTerminalInfo, EnvironmentClientError> {
        if !self.local {
            return Err(CallError::unsupported("SummonScratch").into());
        }

        let req = build_summon_scratch_request(target);
        let resp: SummonScratchResponse = self
            .unary(worktree_service::methods::SUMMON_SCRATCH, &req, timeout)
            .await?;
        map_summon_scratch_response(resp)
    }

    pub(crate) async fn remove_scratch(
        &self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        terminal_id: &TerminalId,
        timeout: Duration,
    ) -> Result<bool, EnvironmentClientError> {
        if !self.local {
            return Ok(false);
        }

        let req = build_remove_scratch_request(environment_id, core_id, terminal_id);
        let resp: RemoveScratchResponse = self
            .unary(worktree_service::methods::REMOVE_SCRATCH, &req, timeout)
            .await?;
        Ok(resp.removed)
    }

    pub(crate) async fn end_terminal(
        &self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        terminal_id: &TerminalId,
        timeout: Duration,
    ) -> Result<(), EnvironmentClientError> {
        let req = build_end_terminal_request(environment_id, core_id, terminal_id);
        let _: EndTerminalResponse = self
            .unary(
                terminal_directory_service::methods::END_TERMINAL,
                &req,
                timeout,
            )
            .await?;
        Ok(())
    }

    pub(crate) async fn reconnect_machine(
        &self,
        environment_id: &EnvironmentId,
        machine_id: &CoreId,
        timeout: Duration,
    ) -> Result<(), EnvironmentClientError> {
        let req = ReconnectMachineRequest {
            environment_id: environment_id.to_string(),
            machine_id: machine_id.to_string(),
        };
        let _: ReconnectMachineResponse = self
            .unary(
                terminal_directory_service::methods::RECONNECT_MACHINE,
                &req,
                timeout,
            )
            .await?;
        Ok(())
    }

    pub(crate) async fn remove_machine(
        &self,
        environment_id: &EnvironmentId,
        machine_id: &CoreId,
        timeout: Duration,
    ) -> Result<(), EnvironmentClientError> {
        let req = RemoveMachineRequest {
            environment_id: environment_id.to_string(),
            machine_id: machine_id.to_string(),
        };
        let _: RemoveMachineResponse = self
            .unary(
                terminal_directory_service::methods::REMOVE_MACHINE,
                &req,
                timeout,
            )
            .await?;
        Ok(())
    }

    pub(crate) async fn remove_worktree(
        &self,
        core_id: &CoreId,
        space_id: &SpaceId,
        step: &WorktreeRemovalStep,
        timeout: Duration,
    ) -> Result<WorktreeRemovalInfo, EnvironmentClientError> {
        let req = build_remove_worktree_request(core_id, space_id, step);
        let resp: RemoveWorktreeResponse = self
            .unary(worktree_service::methods::REMOVE_WORKTREE, &req, timeout)
            .await?;
        Ok(map_remove_worktree_response(resp))
    }

    pub(crate) async fn rerun_terminal(
        &self,
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        terminal_id: &TerminalId,
        timeout: Duration,
    ) -> Result<String, EnvironmentClientError> {
        let req = build_rerun_terminal_request(environment_id, core_id, terminal_id);
        let resp: RerunTerminalResponse = self
            .unary(
                terminal_directory_service::methods::RERUN_TERMINAL,
                &req,
                timeout,
            )
            .await?;
        Ok(resp.terminal_id)
    }

    pub(crate) async fn revoke_device(
        &self,
        device_id: &DeviceId,
        timeout: Duration,
    ) -> Result<bool, EnvironmentClientError> {
        if self.local {
            return Err(CallError::unsupported("revoke_device").into());
        }

        let req = RevokeDeviceRequest {
            device_id: device_id.to_string(),
        };
        let resp: RevokeDeviceResponse = self
            .unary(device_access_service::methods::REVOKE_DEVICE, &req, timeout)
            .await?;
        Ok(resp.revoked)
    }
}
