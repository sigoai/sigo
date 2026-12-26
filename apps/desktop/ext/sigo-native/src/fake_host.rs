//! A Host daemon for tests of what goes to which Computer.

use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sigo_environment_client::{
    CallError, CatalogTargetInfo, ChannelError, CreateTerminalSpec, DaemonDescriptorInfo,
    DaemonDiagnostics, DaemonStatus, EnvironmentCatalog, EnvironmentClient, EnvironmentClientError,
    EnvironmentClientOptions, EnvironmentConnectionPort, EnvironmentConnector, HelloInfo,
    InboxMarkActionKind, InboxMarkTarget, LayoutEditOutcome, LayoutSnapshot,
    OperationApprovalDecisionKind, OperationApprovalInfo, OperationApprovalStateKind,
    RecordsStreamPort, TerminalStreamPriority, TransportTarget, WorktreeRemovalInfo,
    WorktreeRemovalStep,
};
use sigo_types::time::SystemClock;
use sigo_types::{
    BoxFuture,
    id::{ApprovalRequestId, CoreId, EnvironmentId, SpaceId, TerminalId},
};

type Recorded<T> = Arc<Mutex<Vec<T>>>;

/// Host daemon with one core and no Spaces. It records the changes it is asked for.
#[derive(Clone)]
pub(crate) struct FakeHost {
    environment_id: &'static str,
    decisions: Recorded<(String, OperationApprovalDecisionKind)>,
    marks: Recorded<(InboxMarkActionKind, InboxMarkTarget)>,
    /// Terminals to end and worktrees to check or remove, as `call core/id`, and Bots to delete.
    row_calls: Recorded<String>,
    /// How many Secure channels were opened to it.
    connects: Arc<AtomicUsize>,
}

/// A client connected to its own [`FakeHost`].
pub(crate) struct ConnectedFakeHost {
    pub(crate) host: FakeHost,
    pub(crate) client: EnvironmentClient,
}

impl FakeHost {
    pub(crate) async fn connect(environment_id: &'static str) -> ConnectedFakeHost {
        let host = Self {
            environment_id,
            decisions: Recorded::default(),
            marks: Recorded::default(),
            row_calls: Recorded::default(),
            connects: Arc::default(),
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

    pub(crate) fn connects(&self) -> usize {
        self.connects.load(Ordering::Relaxed)
    }

    pub(crate) fn decisions(&self) -> Vec<(String, OperationApprovalDecisionKind)> {
        self.decisions.lock().unwrap().clone()
    }

    pub(crate) fn marks(&self) -> Vec<(InboxMarkActionKind, InboxMarkTarget)> {
        self.marks.lock().unwrap().clone()
    }

    pub(crate) fn row_calls(&self) -> Vec<String> {
        self.row_calls.lock().unwrap().clone()
    }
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
    fn hello<'a>(
        &'a self,
        app_version: &'a str,
        features: &'a [String],
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<HelloInfo, EnvironmentClientError>> {
        let hello = HelloInfo {
            protocol_version: 1,
            app_version: app_version.to_owned(),
            features: features.to_vec(),
            daemon: Some(DaemonDescriptorInfo {
                environment_id: EnvironmentId::from_static(self.environment_id),
                app_version: String::from("0.1.0"),
                pid: 100,
                started_at_ms: 1_000,
                host: String::from("cli"),
            }),
            degraded: vec![],
        };
        Box::pin(async move { Ok(hello) })
    }

    fn decide_operation_approval<'a>(
        &'a self,
        request_id: &'a ApprovalRequestId,
        decision: OperationApprovalDecisionKind,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<OperationApprovalInfo, EnvironmentClientError>> {
        self.decisions
            .lock()
            .unwrap()
            .push((request_id.to_string(), decision));
        let decided = OperationApprovalInfo {
            id: request_id.to_owned(),
            origin: String::from("This computer"),
            agent: String::from("claude-code"),
            environment_id: Some(EnvironmentId::from_static(self.environment_id)),
            core_id: Some(CoreId::from_static("core")),
            terminal_id: Some(TerminalId::from_static("t1")),
            action: String::from("Delete workspace"),
            target: String::from("payments"),
            created_at: 1,
            expires_at: 2,
            state: match decision {
                OperationApprovalDecisionKind::Approve => OperationApprovalStateKind::Approved,
                OperationApprovalDecisionKind::Decline => OperationApprovalStateKind::Declined,
            },
            decided_by: None,
            explainer: None,
        };
        Box::pin(async move { Ok(decided) })
    }

    fn mark_inbox(
        &self,
        action: InboxMarkActionKind,
        target: InboxMarkTarget,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<bool, EnvironmentClientError>> {
        self.marks.lock().unwrap().push((action, target));
        Box::pin(async { Ok(true) })
    }

    fn status(
        &self,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<DaemonStatus, EnvironmentClientError>> {
        Box::pin(async { unsupported() })
    }

    fn diagnostics(
        &self,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<DaemonDiagnostics, EnvironmentClientError>> {
        Box::pin(async { unsupported() })
    }

    fn get_catalog(
        &self,
        _timeout: Duration,
    ) -> BoxFuture<'_, Result<EnvironmentCatalog, EnvironmentClientError>> {
        let catalog = EnvironmentCatalog {
            environment_id: EnvironmentId::from_static(self.environment_id),
            name: self.environment_id.to_owned(),
            targets: vec![CatalogTargetInfo {
                id: CoreId::from_static("core-1"),
                name: String::new(),
                // As another Computer reports its own core.
                socket_path: String::new(),
                status: String::from("ready"),
                spaces: Vec::new(),
                terminals: Vec::new(),
            }],
        };
        Box::pin(async move { Ok(catalog) })
    }

    fn end_terminal<'a>(
        &'a self,
        environment_id: &'a EnvironmentId,
        core_id: &'a CoreId,
        terminal_id: &'a TerminalId,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<(), EnvironmentClientError>> {
        assert_eq!(environment_id.as_str(), self.environment_id);
        let call = format!("end {core_id}/{terminal_id}");
        self.row_calls.lock().unwrap().push(call);
        Box::pin(async { Ok(()) })
    }

    fn remove_worktree<'a>(
        &'a self,
        core_id: &'a CoreId,
        space_id: &'a SpaceId,
        step: &'a WorktreeRemovalStep,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<WorktreeRemovalInfo, EnvironmentClientError>> {
        let path = format!("/{}/{space_id}", self.environment_id);
        let removed = match step {
            WorktreeRemovalStep::Check => false,
            WorktreeRemovalStep::Remove { expected_path, .. } => {
                assert_eq!(*expected_path, path);
                true
            }
        };
        let call = if removed { "remove" } else { "check" };
        let call = format!("{call} {core_id}/{space_id}");
        self.row_calls.lock().unwrap().push(call);
        Box::pin(async move {
            Ok(WorktreeRemovalInfo {
                removed,
                path,
                branch: String::from("fix/pay"),
                changed_files: 0,
                refusal: None,
            })
        })
    }

    fn read_layout<'a>(
        &'a self,
        _core_id: &'a CoreId,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<LayoutSnapshot, EnvironmentClientError>> {
        Box::pin(async { unsupported() })
    }

    /// An empty message is an empty layout, and a Bot that was deleted.
    fn unary_rpc_bytes<'a>(
        &'a self,
        method: &'a str,
        request: Vec<u8>,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<Vec<u8>, EnvironmentClientError>> {
        let delete = method.ends_with("/DeleteBot");
        if delete {
            // The ID follows the tag and the length of the only field.
            let bot_id = String::from_utf8_lossy(&request[2..]);
            let call = format!("delete bot {bot_id}");
            self.row_calls.lock().unwrap().push(call);
        }
        let known = delete || method.ends_with("/ReadLayout");
        Box::pin(async move { if known { Ok(Vec::new()) } else { unsupported() } })
    }

    fn create_terminal<'a>(
        &'a self,
        _core_id: &'a CoreId,
        _version: u64,
        _spec: CreateTerminalSpec,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<LayoutEditOutcome, EnvironmentClientError>> {
        Box::pin(async { unsupported() })
    }

    fn open_terminal_records_stream(
        &self,
        _priority: TerminalStreamPriority,
    ) -> Result<Box<dyn RecordsStreamPort>, EnvironmentClientError> {
        unsupported()
    }

    fn close(&self) {}

    fn wait_closed(&self) -> BoxFuture<'_, Option<sigo_environment_client::ChannelClose>> {
        Box::pin(std::future::pending())
    }
}
