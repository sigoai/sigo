//! Host daemon wiring and narrow Port adapters for `sigo-peer-environment` (ADR-0082 section 3).

use std::path::PathBuf;
use std::sync::Arc;

use sigo_channel::session::MuxStream;
use sigo_peer_environment as peer;
use sigo_records::records::ControlHolder;
use sigo_rpc::RpcContext;
use sigo_terminal_streams::{ControllerId, RecordsCaller};
use sigo_types::BoxFuture;
use sigo_types::error::{DomainError, ErrorKind, codes};
use sigo_types::id::{DeviceId, EnvironmentId};
use sigo_types::peer::PeerCredentials;
use sigo_types::time::UnixMs;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::streams::TerminalStreamManager;
use sigo_access::AccessManager;
use sigo_inbox::AgentProjectionManager;
use sigo_inbox::{
    ApprovalExecutionOutcome as OperationExecutionOutcome, InboxRequest, OperationAdmissionError,
    OperationApprovalFacts, OperationApprovals, TerminalReference,
};
use sigo_notifications::NotificationsManager;

/// Constructor-injected host dependencies of the PeerEnvironment adapters and pool.
pub(crate) struct PeerEnvironmentDeps {
    pub state_dir: PathBuf,
    pub app_version: String,
    pub features: Vec<String>,
    pub remote_updater: Option<sigo_peer_environment::RemoteUpdater>,
    pub workbench_origin: String,
    pub access: AccessManager,
    pub streams: TerminalStreamManager,
    pub agents: AgentProjectionManager,
    pub operation_approvals: OperationApprovals,
    pub notifications: NotificationsManager,
    pub allow_remote_writes: bool,
}

/// Host daemon adapter for Environment identity and Account link reads.
pub(crate) struct DaemonPeerIdentityPort {
    state: Arc<PeerEnvironmentDeps>,
}

impl sigo_peer_environment::PeerIdentityPort for DaemonPeerIdentityPort {
    fn linked_environment(
        &self,
    ) -> BoxFuture<'_, Option<sigo_peer_environment::LinkedEnvironment>> {
        Box::pin(async move {
            let snapshot = sigo_environment_store::EnvironmentStore::new(&self.state.state_dir)
                .read_link_snapshot()
                .await
                .ok()
                .flatten()?;
            Some(sigo_peer_environment::LinkedEnvironment {
                environment_id: snapshot.environment_id,
                service_origin: snapshot.service_origin,
                account_id: snapshot.account_id,
                linked_at: UnixMs(snapshot.linked_at),
                unlinked_at: snapshot.ended.map(|ended| UnixMs(ended.at)),
                identity_pkcs8: snapshot.identity_pkcs8,
            })
        })
    }

    fn environment_public_key_b64u(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(async move { self.state.access.environment_public_key_b64u().await })
    }

    fn local_environment_id(&self) -> BoxFuture<'_, EnvironmentId> {
        Box::pin(self.state.streams.local_environment_id())
    }
}

/// Host daemon adapter from Inbox Operation Approvals to the peer approval gate port.
#[derive(Clone)]
pub(crate) struct DaemonApprovalGatePort {
    approvals: OperationApprovals,
}

impl sigo_peer_environment::ApprovalGatePort for DaemonApprovalGatePort {
    fn admit(
        &self,
        peer: PeerCredentials,
        facts: sigo_peer_environment::ApprovalFacts,
        immediate: Box<
            dyn FnOnce() -> BoxFuture<'static, sigo_peer_environment::ApprovalResponse>
                + Send
                + 'static,
        >,
        deferred: Box<
            dyn FnOnce() -> BoxFuture<'static, sigo_peer_environment::ApprovalExecutionOutcome>
                + Send
                + 'static,
        >,
    ) -> BoxFuture<
        'static,
        Result<
            sigo_peer_environment::ApprovalResponse,
            sigo_peer_environment::ApprovalAdmissionError,
        >,
    > {
        let approvals = self.approvals.clone();
        Box::pin(async move {
            let result = approvals
                .admit(
                    &peer,
                    OperationApprovalFacts {
                        action: facts.action,
                        target: facts.target,
                    },
                    move || async move { immediate().await },
                    move || async move {
                        match deferred().await {
                            sigo_peer_environment::ApprovalExecutionOutcome::Succeeded => {
                                OperationExecutionOutcome::Succeeded
                            }
                            sigo_peer_environment::ApprovalExecutionOutcome::Unavailable => {
                                OperationExecutionOutcome::Unavailable
                            }
                            sigo_peer_environment::ApprovalExecutionOutcome::OutcomeUnknown => {
                                OperationExecutionOutcome::OutcomeUnknown
                            }
                        }
                    },
                )
                .await;
            match result {
                Ok(response) => Ok(response),
                Err(err) => Err(match err {
                    OperationAdmissionError::ApprovalRequired { request_id } => {
                        sigo_peer_environment::ApprovalAdmissionError::ApprovalRequired {
                            request_id,
                        }
                    }
                    OperationAdmissionError::CallerIdentityUnavailable => {
                        sigo_peer_environment::ApprovalAdmissionError::CallerIdentityUnavailable
                    }
                    OperationAdmissionError::ApprovalUnavailable => {
                        sigo_peer_environment::ApprovalAdmissionError::ApprovalUnavailable
                    }
                }),
            }
        })
    }
}

/// Host daemon adapter bridging target-side local workbench, agents, terminals, and records.
pub(crate) struct DaemonLocalStreamBridgePort {
    state: Arc<PeerEnvironmentDeps>,
}

fn inbox_reference(value: peer::TerminalReference) -> TerminalReference {
    TerminalReference {
        environment_id: value.environment_id,
        core_id: value.core_id,
        address: value.terminal_id,
    }
}

fn peer_reference(value: TerminalReference) -> peer::TerminalReference {
    peer::TerminalReference {
        environment_id: value.environment_id,
        core_id: value.core_id,
        terminal_id: value.address,
    }
}

fn command_target(value: peer::TerminalReference) -> sigo_terminal_streams::CommandTarget {
    sigo_terminal_streams::CommandTarget {
        environment_id: value.environment_id,
        core_id: value.core_id,
        terminal_id: value.terminal_id,
    }
}

fn command_error_code(error: sigo_terminal_streams::CommandError) -> String {
    use sigo_terminal_streams::CommandError;
    match error {
        CommandError::TerminalUnavailable => codes::TERMINAL_UNAVAILABLE,
        CommandError::CoreUnavailable => codes::CORE_UNAVAILABLE,
        CommandError::Unsupported => codes::UNSUPPORTED,
        CommandError::ExecFailed => codes::EXEC_FAILED,
        CommandError::OutcomeUnknown => codes::OUTCOME_UNKNOWN,
    }
    .to_owned()
}

fn agent_entry(entry: sigo_inbox::InboxEntry) -> peer::AgentEntry {
    peer::AgentEntry {
        reference: Some(peer_reference(entry.reference)),
        created_at: entry.created_at,
        group: match entry.group {
            sigo_inbox::InboxGroup::Attention => peer::InboxGroup::Attention,
            sigo_inbox::InboxGroup::Done => peer::InboxGroup::Done,
            sigo_inbox::InboxGroup::Active => peer::InboxGroup::Active,
            sigo_inbox::InboxGroup::Idle => peer::InboxGroup::Idle,
        },
        state: match entry.state {
            Some(sigo_inbox::AgentState::Blocked) => peer::AgentState::Blocked,
            Some(sigo_inbox::AgentState::Working) => peer::AgentState::Working,
            Some(sigo_inbox::AgentState::Done) => peer::AgentState::Done,
            Some(sigo_inbox::AgentState::Idle) => peer::AgentState::Idle,
            Some(sigo_inbox::AgentState::Error) => peer::AgentState::Error,
            None => peer::AgentState::Unknown(0),
        },
        title: entry.title,
        agent: entry.agent.unwrap_or_default(),
        kind: entry.kind.unwrap_or_default(),
        message: entry.message,
        progress: entry.progress,
        since: entry.since,
        turn: entry.turn,
        parent: entry.parent.map(peer_reference),
        detached: entry.detached,
        cwd: entry.cwd.unwrap_or_default(),
        request: entry.request.map(|query| peer::AgentRequest {
            reference: Some(peer_reference(query.reference)),
            created_at: query.created_at,
            turn: query.turn,
            blocked_at: query.blocked_at,
        }),
        pinned: entry.mark.pinned,
    }
}

impl sigo_peer_environment::LocalStreamBridgePort for DaemonLocalStreamBridgePort {
    fn get_catalog(&self) -> BoxFuture<'static, peer::EnvironmentCatalog> {
        let state = Arc::clone(&self.state);
        Box::pin(async move {
            crate::workbench::handle_get_catalog_for_caller(&state.streams, false).await
        })
    }

    fn read_screen(
        &self,
        request: peer::ReadScreen,
    ) -> BoxFuture<'static, Result<String, DomainError>> {
        let state = Arc::clone(&self.state);
        Box::pin(async move { crate::workbench::handle_read_screen(&state.streams, request).await })
    }

    fn list_agents(&self) -> BoxFuture<'static, peer::AgentList> {
        let state = Arc::clone(&self.state);
        Box::pin(async move {
            match state.agents.list_agents_native().await {
                Ok(entries) => peer::AgentList {
                    entries: entries.into_iter().map(agent_entry).collect(),
                    error_code: String::new(),
                },
                Err(error) => peer::AgentList {
                    entries: Vec::new(),
                    error_code: error.code.into_owned(),
                },
            }
        })
    }

    fn wait_agent(
        &self,
        request: peer::WaitAgent,
        responses: peer::AgentEventSink,
        ctx: RpcContext,
    ) -> BoxFuture<'static, Result<(), DomainError>> {
        let state = Arc::clone(&self.state);
        Box::pin(async move {
            let target = request.reference.ok_or_else(|| {
                DomainError::new(
                    ErrorKind::InvalidArgument,
                    "",
                    "Missing agent terminal reference.",
                )
            })?;
            state
                .agents
                .wait_agent_native(
                    inbox_reference(target),
                    request.created_at,
                    request.timeout_ms,
                    &ctx,
                    |event| {
                        let responses = responses.clone();
                        async move {
                            let (kind, entry, error_code) = match event {
                                sigo_inbox::AgentEvent::Agent(entry) => (
                                    peer::AgentEventKind::Agent,
                                    Some(agent_entry(entry)),
                                    String::new(),
                                ),
                                sigo_inbox::AgentEvent::Done(entry) => (
                                    peer::AgentEventKind::Done,
                                    Some(agent_entry(entry)),
                                    String::new(),
                                ),
                                sigo_inbox::AgentEvent::Error(code) => {
                                    (peer::AgentEventKind::Error, None, code)
                                }
                            };
                            responses
                                .send(peer::AgentEvent {
                                    kind,
                                    entry,
                                    error_code,
                                })
                                .await
                        }
                    },
                )
                .await
        })
    }

    fn reply_agent(
        &self,
        device_id: DeviceId,
        request: peer::ReplyAgent,
    ) -> BoxFuture<'static, peer::AgentReply> {
        let state = Arc::clone(&self.state);
        Box::pin(async move {
            let input = match request.input {
                peer::ReplyInput::Key(key) => Some(sigo_inbox::ReplyInput::Key(key)),
                peer::ReplyInput::Text(text) => Some(sigo_inbox::ReplyInput::Text(text)),
                peer::ReplyInput::Unknown(..) => None,
            };
            let query = request.request.and_then(|query| {
                Some(InboxRequest {
                    reference: inbox_reference(query.reference?),
                    created_at: query.created_at,
                    turn: query.turn,
                    blocked_at: query.blocked_at,
                })
            });
            let (Some(query), Some(input)) = (query, input) else {
                return peer::AgentReply {
                    error_code: "invalid_input".to_owned(),
                    ..Default::default()
                };
            };
            let replied = state.agents.reply_agent_native(query.clone(), input).await;
            if replied.status == "sent" {
                state.notifications.record_replied(&device_id, &query);
            }
            peer::AgentReply {
                status: replied.status,
                error_code: replied.error_code,
                agent: replied.agent.map(agent_entry),
            }
        })
    }

    fn stop_agent(&self, request: peer::StopAgent) -> BoxFuture<'static, peer::AgentStopped> {
        let state = Arc::clone(&self.state);
        Box::pin(async move {
            let Some(reference) = request.reference else {
                return peer::AgentStopped {
                    stopped: false,
                    error_code: "agent_gone".to_owned(),
                };
            };
            let result = state
                .agents
                .stop_agent_native(sigo_inbox::InboxEntryIdentity {
                    reference: inbox_reference(reference),
                    created_at: request.created_at,
                    turn: request.turn,
                    state: match request.state {
                        peer::AgentState::Blocked => Some(sigo_inbox::AgentState::Blocked),
                        peer::AgentState::Working => Some(sigo_inbox::AgentState::Working),
                        peer::AgentState::Done => Some(sigo_inbox::AgentState::Done),
                        peer::AgentState::Idle => Some(sigo_inbox::AgentState::Idle),
                        peer::AgentState::Error => Some(sigo_inbox::AgentState::Error),
                        peer::AgentState::Unknown(_) => None,
                    },
                    since: request.since,
                })
                .await;
            peer::AgentStopped {
                stopped: result.stopped,
                error_code: result.error_code,
            }
        })
    }

    fn send_input(&self, request: peer::SendInput) -> BoxFuture<'static, peer::InputSent> {
        let state = Arc::clone(&self.state);
        Box::pin(async move {
            let Some(reference) = request.reference else {
                return peer::InputSent {
                    accepted: false,
                    error_code: codes::TERMINAL_UNAVAILABLE.to_owned(),
                };
            };
            let result = state
                .streams
                .send_input(sigo_terminal_streams::SendInput {
                    target: command_target(reference),
                    data: request.data,
                })
                .await;
            peer::InputSent {
                accepted: result.is_ok(),
                error_code: result.err().map(command_error_code).unwrap_or_default(),
            }
        })
    }

    fn exec_program(&self, request: peer::ExecProgram) -> BoxFuture<'static, peer::ProgramOutput> {
        let state = Arc::clone(&self.state);
        Box::pin(async move {
            let Some(reference) = request.reference else {
                return peer::ProgramOutput {
                    error_code: codes::EXEC_FAILED.to_owned(),
                    ..Default::default()
                };
            };
            match state
                .streams
                .exec_program(sigo_terminal_streams::ExecProgram {
                    target: command_target(reference),
                    argv: request.argv,
                    timeout_seconds: request.timeout_seconds,
                })
                .await
            {
                Ok(output) => peer::ProgramOutput {
                    stdout: output.stdout,
                    stderr: output.stderr,
                    exit_code: output.exit_code,
                    timed_out: output.timed_out,
                    truncated: output.truncated,
                    error_code: String::new(),
                },
                Err(error) => peer::ProgramOutput {
                    error_code: command_error_code(error),
                    ..Default::default()
                },
            }
        })
    }

    fn target_terminal_records(
        &self,
        stream: Arc<MuxStream>,
        device_id: Option<DeviceId>,
        ctx: RpcContext,
    ) -> BoxFuture<'static, ()> {
        let state = Arc::clone(&self.state);
        Box::pin(async move {
            let device = if let Some(id) = device_id {
                let enrollment = state
                    .access
                    .device_enrollment(&id)
                    .await
                    .flatten()
                    .map_or(0, |time| time.0);
                Some((id, enrollment))
            } else {
                None
            };
            let caller = RecordsCaller {
                holder: ControlHolder::Computer,
                resume_scope: device.as_ref().map_or_else(
                    || "local".to_owned(),
                    |(device_id, enrollment)| format!("device:{device_id}:{enrollment}"),
                ),
                controller: device.map(|(device_id, enrollment)| ControllerId::Device {
                    device_id,
                    enrollment,
                }),
                allow_control: state.allow_remote_writes,
            };
            state
                .streams
                .handle_records_stream_scoped_with_control(stream, caller, ctx)
                .await;
        })
    }
}

/// Constructs the daemon-owned PeerEnvironment services and pool.
pub(crate) fn new_peer_environment(
    state: &Arc<PeerEnvironmentDeps>,
    tasks: TaskTracker,
    shutdown: CancellationToken,
) -> (
    sigo_peer_environment::PeerEnvironmentPool,
    sigo_peer_environment::PeerEnvironmentRpc,
    sigo_peer_environment::PeerEnvironmentTargetRpc,
) {
    let config = sigo_peer_environment::Config::new(state.state_dir.clone(), tasks)
        .with_app_version(state.app_version.clone())
        .with_features(state.features.clone())
        .with_remote_updater(state.remote_updater.clone())
        .with_workbench_origin(state.workbench_origin.clone())
        .with_allow_remote_writes(state.allow_remote_writes)
        .with_shutdown(shutdown);
    let identity: Arc<dyn sigo_peer_environment::PeerIdentityPort> =
        Arc::new(DaemonPeerIdentityPort {
            state: Arc::clone(state),
        });
    let target_identity: Arc<dyn sigo_peer_environment::PeerIdentityPort> =
        Arc::new(DaemonPeerIdentityPort {
            state: Arc::clone(state),
        });
    let approval: Arc<dyn sigo_peer_environment::ApprovalGatePort> =
        Arc::new(DaemonApprovalGatePort {
            approvals: state.operation_approvals.clone(),
        });
    let bridge: Arc<dyn sigo_peer_environment::LocalStreamBridgePort> =
        Arc::new(DaemonLocalStreamBridgePort {
            state: Arc::clone(state),
        });
    let pool = sigo_peer_environment::PeerEnvironmentPool::start(&config, Arc::clone(&identity));
    let rpc = sigo_peer_environment::PeerEnvironmentRpc::new(
        config.clone(),
        pool.clone(),
        identity,
        approval,
    );
    let target =
        sigo_peer_environment::PeerEnvironmentTargetRpc::new(config, target_identity, bridge);
    (pool, rpc, target)
}
