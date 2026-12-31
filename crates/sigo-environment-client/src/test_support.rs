//! Scripted Host replies for client tests. Only domain values and raw bytes cross this seam.

use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::{
    CallError, ChannelError, EnvironmentClient, EnvironmentClientError, EnvironmentClientOptions,
    EnvironmentConnectionPort, EnvironmentConnector, InboxMarkActionKind, InboxMarkTarget,
    OperationApprovalDecisionKind, RpcResponseStreamPort, TransportTarget,
};
use prost::Message;
use sigo_protocol::bots::v1::StreamBotsResponse;
use sigo_protocol::environment::v1::{
    CoreDiagnostics, CoreHealthState, DaemonDescriptor, DiagnosticsResponse,
    GetLocalEnvironmentResponse, HelloRequest, HelloResponse, core_management_service,
    environment_service,
};
use sigo_protocol::notifications::v1::{
    ReportHandoffFocusRequest, ReportHandoffFocusResponse, ReportHandoffPresenceRequest,
    ReportHandoffPresenceResponse, notifications_service,
};
use sigo_types::BoxFuture;
use sigo_types::id::EnvironmentId;
use sigo_types::time::SystemClock;

type Recorded<T> = Arc<Mutex<Vec<T>>>;

/// Host daemon with one core and no Spaces. It records the changes it is asked for.
#[derive(Clone)]
pub struct FakeHost {
    environment_id: EnvironmentId,
    decisions: Recorded<(String, OperationApprovalDecisionKind)>,
    marks: Recorded<(InboxMarkActionKind, InboxMarkTarget)>,
    /// Terminals to end and worktrees to check or remove, as `call core/id`, and Bots to delete.
    row_calls: Recorded<String>,
    /// How many Secure channels were opened to it.
    connects: Arc<AtomicUsize>,
    pause_catalog: tokio::sync::watch::Sender<bool>,
    inbox_reads: Arc<AtomicUsize>,
    bots: Recorded<String>,
    bot_events: tokio::sync::broadcast::Sender<&'static str>,
}

/// A client connected to its own [`FakeHost`].
pub struct ConnectedFakeHost {
    pub host: FakeHost,
    pub client: EnvironmentClient,
}

impl FakeHost {
    #[expect(
        clippy::expect_used,
        reason = "a test fails on a request it did not script"
    )]
    pub async fn connect(environment: &'static str) -> ConnectedFakeHost {
        let host = Self {
            environment_id: EnvironmentId::from_static(environment),
            decisions: Recorded::default(),
            marks: Recorded::default(),
            row_calls: Recorded::default(),
            connects: Arc::default(),
            pause_catalog: tokio::sync::watch::Sender::new(false),
            inbox_reads: Arc::default(),
            bots: Recorded::default(),
            bot_events: tokio::sync::broadcast::Sender::new(8),
        };
        let client = EnvironmentClient::connect_with_ports(
            TransportTarget::Local {
                state_dir: PathBuf::from("/nonexistent"),
            },
            Arc::new(host.clone()),
            Arc::new(SystemClock),
            EnvironmentClientOptions::default(),
        )
        .await
        .expect("fake Host connects");
        ConnectedFakeHost { host, client }
    }

    pub fn pause_catalog(&self, paused: bool) {
        self.pause_catalog.send_replace(paused);
    }

    pub fn inbox_reads(&self) -> usize {
        self.inbox_reads.load(Ordering::Relaxed)
    }

    pub fn connects(&self) -> usize {
        self.connects.load(Ordering::Relaxed)
    }

    #[expect(
        clippy::unwrap_used,
        reason = "a test fails on a request it did not script"
    )]
    pub fn decisions(&self) -> Vec<(String, OperationApprovalDecisionKind)> {
        self.decisions.lock().unwrap().clone()
    }

    #[expect(
        clippy::unwrap_used,
        reason = "a test fails on a request it did not script"
    )]
    pub fn marks(&self) -> Vec<(InboxMarkActionKind, InboxMarkTarget)> {
        self.marks.lock().unwrap().clone()
    }

    /// Adds a Bot and reports the change on any open Bot streams.
    #[expect(
        clippy::unwrap_used,
        reason = "a test fails on a request it did not script"
    )]
    pub fn add_bot(&self, name: &str, event: &'static str) {
        self.bots.lock().unwrap().push(name.to_owned());
        let _ = self.bot_events.send(event);
    }

    #[expect(
        clippy::unwrap_used,
        reason = "a test fails on a request it did not script"
    )]
    pub fn row_calls(&self) -> Vec<String> {
        self.row_calls.lock().unwrap().clone()
    }
}

struct BotEvents {
    bots: Recorded<String>,
    events: tokio::sync::broadcast::Receiver<&'static str>,
    opened: bool,
}

impl RpcResponseStreamPort for BotEvents {
    #[expect(
        clippy::unwrap_used,
        reason = "a test fails on a request it did not script"
    )]
    fn recv(&mut self) -> BoxFuture<'_, Result<Option<Vec<u8>>, EnvironmentClientError>> {
        Box::pin(async {
            let kind = if std::mem::replace(&mut self.opened, true) {
                self.events.recv().await.ok()
            } else {
                Some("snapshot")
            };
            Ok(kind.map(|kind| {
                let bots: Vec<_> = self
                    .bots
                    .lock()
                    .unwrap()
                    .iter()
                    .map(|name| serde_json::json!({ "id": name.replace(' ', "-"), "name": name }))
                    .collect();
                StreamBotsResponse {
                    kind: kind.to_owned(),
                    event_json: serde_json::json!({ "kind": kind, "bots": bots }).to_string(),
                    ..Default::default()
                }
                .encode_to_vec()
            }))
        })
    }

    fn cancel(&self) {}
}

fn unsupported<T>() -> Result<T, EnvironmentClientError> {
    Err(CallError::unsupported("not part of the fake Host").into())
}

impl EnvironmentConnector for FakeHost {
    fn connect<'a>(
        &'a self,
        _target: &'a TransportTarget,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<Box<dyn EnvironmentConnectionPort>, ChannelError>> {
        self.connects.fetch_add(1, Ordering::Relaxed);
        let connection: Box<dyn EnvironmentConnectionPort> = Box::new(self.clone());
        Box::pin(async move { Ok(connection) })
    }
}

impl EnvironmentConnectionPort for FakeHost {
    #[expect(
        clippy::unwrap_used,
        clippy::panic,
        clippy::indexing_slicing,
        reason = "a test fails on a request it did not script"
    )]
    fn unary_rpc_bytes<'a>(
        &'a self,
        method: &'a str,
        request: Vec<u8>,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<Vec<u8>, EnvironmentClientError>> {
        Box::pin(async move {
            use sigo_protocol::terminals::v1::{
                CatalogTarget, DecideOperationApprovalRequest, DecideOperationApprovalResponse,
                EndTerminalRequest, EnvironmentCatalog, GetCatalogResponse, InboxMarkAction,
                MarkInboxRequest, MarkInboxResponse, OperationApproval, OperationApprovalDecision,
                OperationApprovalState, RemoveWorktreeRequest, RemoveWorktreeResponse, TerminalRef,
                inbox_service, terminal_directory_service, workbench_service, worktree_service,
            };
            match method {
                environment_service::methods::HELLO => {
                    hello_reply(&request, self.environment_id.as_str(), 100)
                }
                workbench_service::methods::GET_CATALOG => {
                    let _ = self
                        .pause_catalog
                        .subscribe()
                        .wait_for(|paused| !paused)
                        .await;
                    Ok(GetCatalogResponse {
                        catalog: Some(EnvironmentCatalog {
                            environment_id: self.environment_id.to_string(),
                            name: self.environment_id.to_string(),
                            targets: vec![CatalogTarget {
                                id: "core-1".into(),
                                status: "ready".into(),
                                ..Default::default()
                            }],
                        }),
                    }
                    .encode_to_vec())
                }
                inbox_service::methods::GET_INBOX => {
                    self.inbox_reads.fetch_add(1, Ordering::Relaxed);
                    unsupported()
                }
                inbox_service::methods::DECIDE_OPERATION_APPROVAL => {
                    let req = DecideOperationApprovalRequest::decode(request.as_slice()).unwrap();
                    let (decision, state) = match req.decision() {
                        OperationApprovalDecision::Approve => (
                            OperationApprovalDecisionKind::Approve,
                            OperationApprovalState::Approved,
                        ),
                        OperationApprovalDecision::Decline => (
                            OperationApprovalDecisionKind::Decline,
                            OperationApprovalState::Declined,
                        ),
                        OperationApprovalDecision::Unspecified => {
                            panic!("unexpected operation approval")
                        }
                    };
                    self.decisions
                        .lock()
                        .unwrap()
                        .push((req.request_id.clone(), decision));
                    Ok(DecideOperationApprovalResponse {
                        approval: Some(OperationApproval {
                            id: req.request_id,
                            origin: "This computer".into(),
                            agent: "claude-code".into(),
                            terminal: Some(TerminalRef {
                                environment_id: self.environment_id.to_string(),
                                core_id: "core".into(),
                                terminal_id: "t1".into(),
                            }),
                            action: "Delete workspace".into(),
                            target: "payments".into(),
                            created_at: 1,
                            expires_at: 2,
                            state: state as i32,
                            ..Default::default()
                        }),
                    }
                    .encode_to_vec())
                }
                inbox_service::methods::MARK_INBOX => {
                    let req = MarkInboxRequest::decode(request.as_slice()).unwrap();
                    let action = match req.action() {
                        InboxMarkAction::Read => InboxMarkActionKind::Read,
                        InboxMarkAction::Unread => InboxMarkActionKind::Unread,
                        InboxMarkAction::Snooze => InboxMarkActionKind::Snooze,
                        InboxMarkAction::Unsnooze => InboxMarkActionKind::Unsnooze,
                        InboxMarkAction::Mute => InboxMarkActionKind::Mute,
                        InboxMarkAction::Unmute => InboxMarkActionKind::Unmute,
                        InboxMarkAction::Pin => InboxMarkActionKind::Pin,
                        InboxMarkAction::Unpin => InboxMarkActionKind::Unpin,
                        InboxMarkAction::Unspecified => panic!("unexpected mark action"),
                    };
                    let entry = req.entry.unwrap();
                    let state = match entry.state() {
                        sigo_protocol::terminals::v1::AgentState::NeedsYou => "Needs you",
                        sigo_protocol::terminals::v1::AgentState::InProgress => "In progress",
                        sigo_protocol::terminals::v1::AgentState::Done => "Done",
                        sigo_protocol::terminals::v1::AgentState::Idle => "Idle",
                        sigo_protocol::terminals::v1::AgentState::Error => "Error",
                        sigo_protocol::terminals::v1::AgentState::Unspecified => {
                            panic!("unexpected agent state")
                        }
                    };
                    let reference = entry.reference.unwrap();
                    self.marks.lock().unwrap().push((
                        action,
                        InboxMarkTarget {
                            environment_id: reference.environment_id.parse().unwrap(),
                            core_id: reference.core_id.parse().unwrap(),
                            terminal_id: reference.terminal_id.parse().unwrap(),
                            created_at: entry.has_created_at.then_some(entry.created_at),
                            turn: entry.turn,
                            state: state.into(),
                            since: entry.has_since.then_some(entry.since),
                        },
                    ));
                    Ok(MarkInboxResponse { marked: true }.encode_to_vec())
                }
                terminal_directory_service::methods::END_TERMINAL => {
                    let req = EndTerminalRequest::decode(request.as_slice()).unwrap();
                    let reference = req.reference.unwrap();
                    assert_eq!(reference.environment_id, self.environment_id.as_str());
                    let call = format!("end {}/{}", reference.core_id, reference.terminal_id);
                    self.row_calls.lock().unwrap().push(call);
                    Ok(Vec::new())
                }
                worktree_service::methods::REMOVE_WORKTREE => {
                    let req = RemoveWorktreeRequest::decode(request.as_slice()).unwrap();
                    let path = format!("/{}/{}", self.environment_id, req.space_id);
                    if !req.check_only {
                        assert_eq!(req.expected_path.as_deref(), Some(path.as_str()));
                    }
                    let call = if req.check_only { "check" } else { "remove" };
                    let call = format!("{call} {}/{}", req.core_id, req.space_id);
                    self.row_calls.lock().unwrap().push(call);
                    Ok(RemoveWorktreeResponse {
                        removed: !req.check_only,
                        path,
                        branch: "fix/pay".into(),
                        ..Default::default()
                    }
                    .encode_to_vec())
                }
                // The agent `quiet` was asked nothing yet, and the Host `older` does not know the call.
                sigo_protocol::chat::v1::chat_service::methods::READ_AGENT_WORK
                    if self.environment_id.as_str() != "older" =>
                {
                    use sigo_protocol::chat::v1::{
                        ChatAgentWork, ChatServiceReadAgentWorkRequest,
                        ChatServiceReadAgentWorkResponse,
                    };
                    let req = ChatServiceReadAgentWorkRequest::decode(request.as_slice()).unwrap();
                    assert!(req.terminals.len() <= 64);
                    let agents = req.terminals.iter().map(|one| match &*one.terminal_id {
                        "quiet" => ChatAgentWork::default(),
                        id => ChatAgentWork {
                            asked: format!("asked {id}"),
                            branch: format!("fix/{id}"),
                        },
                    });
                    Ok(ChatServiceReadAgentWorkResponse {
                        agents: agents.collect(),
                    }
                    .encode_to_vec())
                }
                terminal_directory_service::methods::READ_TERMINAL_PREVIEWS => {
                    use sigo_protocol::terminals::v1::{
                        ReadTerminalPreviewsRequest, ReadTerminalPreviewsResponse,
                    };
                    let req = ReadTerminalPreviewsRequest::decode(request.as_slice()).unwrap();
                    assert!(req.references.len() <= 16);
                    let previews = req.references.iter().map(|one| {
                        let id = &one.terminal_id;
                        let screen = format!("output of {id}\n\n$ {id}  ");
                        (format!("{}:{id}", one.core_id), screen)
                    });
                    Ok(ReadTerminalPreviewsResponse {
                        previews: previews.collect(),
                    }
                    .encode_to_vec())
                }
                crate::bots::TASKS_GET_INBOX_PATH => {
                    Ok(sigo_protocol::bots::v1::GetBotInboxResponse {
                        environment_id: self.environment_id.to_string(),
                        ..Default::default()
                    }
                    .encode_to_vec())
                }
                // An empty message is an empty layout, and a Bot that was deleted.
                sigo_protocol::layout::v1::layout_service::methods::READ_LAYOUT => Ok(Vec::new()),
                _ if method.ends_with("/DeleteBot") => {
                    let bot_id = String::from_utf8_lossy(&request[2..]);
                    let call = format!("delete bot {bot_id}");
                    self.row_calls.lock().unwrap().push(call);
                    Ok(Vec::new())
                }
                _ => unsupported(),
            }
        })
    }

    fn open_server_stream_bytes<'a>(
        &'a self,
        method: &'a str,
        _request: Vec<u8>,
        _timeout: Option<Duration>,
    ) -> BoxFuture<'a, Result<Box<dyn RpcResponseStreamPort>, EnvironmentClientError>> {
        Box::pin(async move {
            if method != crate::bots::BOTS_STREAM_PATH {
                return unsupported();
            }
            let stream: Box<dyn RpcResponseStreamPort> = Box::new(BotEvents {
                bots: Arc::clone(&self.bots),
                events: self.bot_events.subscribe(),
                opened: false,
            });
            Ok(stream)
        })
    }

    fn close(&self) {}

    fn wait_closed(&self) -> BoxFuture<'_, Option<crate::ChannelClose>> {
        Box::pin(std::future::pending())
    }
}

/// Encode the Host handshake for a scripted transport.
fn hello_reply(
    request: &[u8],
    environment: &str,
    pid: u64,
) -> Result<Vec<u8>, EnvironmentClientError> {
    let req = HelloRequest::decode(request).map_err(CallError::invalid_decode)?;
    Ok(HelloResponse {
        protocol_version: 1,
        app_version: req.app_version,
        features: req.features,
        daemon: Some(DaemonDescriptor {
            environment_id: environment.to_owned(),
            app_version: "0.1.0".into(),
            pid,
            started_at_ms: 1_000,
            host: "cli".into(),
            ..Default::default()
        }),
        degraded: vec![],
    }
    .encode_to_vec())
}

/// Handle the two identity calls before a test transport records feature requests.
pub fn local_environment_reply(
    method: &str,
    request: &[u8],
    environment: &str,
    name: &str,
) -> Option<Result<Vec<u8>, EnvironmentClientError>> {
    match method {
        environment_service::methods::HELLO => Some(hello_reply(request, environment, 1)),
        core_management_service::methods::GET_LOCAL_ENVIRONMENT => {
            Some(Ok(GetLocalEnvironmentResponse {
                id: environment.into(),
                name: name.into(),
            }
            .encode_to_vec()))
        }
        _ => None,
    }
}

/// Reports observed on the wire by a scripted Handoff host.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HandoffReport {
    Focus(Option<String>),
    Presence(bool),
}

/// Answer connection and Handoff calls, retaining the reported focus or presence.
pub fn handoff_reply(
    method: &str,
    request: &[u8],
) -> Result<(Vec<u8>, Option<HandoffReport>), EnvironmentClientError> {
    match method {
        environment_service::methods::HELLO => Ok((hello_reply(request, "env-fake", 100)?, None)),
        environment_service::methods::DIAGNOSTICS => Ok((
            DiagnosticsResponse {
                core: Some(CoreDiagnostics {
                    state: CoreHealthState::Reachable as i32,
                    ..Default::default()
                }),
                ..Default::default()
            }
            .encode_to_vec(),
            None,
        )),
        notifications_service::methods::REPORT_HANDOFF_FOCUS => {
            let req =
                ReportHandoffFocusRequest::decode(request).map_err(CallError::invalid_decode)?;
            Ok((
                ReportHandoffFocusResponse { reported: true }.encode_to_vec(),
                Some(HandoffReport::Focus(
                    req.terminal.map(|target| target.terminal_id),
                )),
            ))
        }
        notifications_service::methods::REPORT_HANDOFF_PRESENCE => {
            let req =
                ReportHandoffPresenceRequest::decode(request).map_err(CallError::invalid_decode)?;
            Ok((
                ReportHandoffPresenceResponse { reported: true }.encode_to_vec(),
                Some(HandoffReport::Presence(req.away)),
            ))
        }
        _ => unsupported(),
    }
}
