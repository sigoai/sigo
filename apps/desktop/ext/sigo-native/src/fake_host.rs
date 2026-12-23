//! A Host daemon for tests of what goes to which Computer.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sigo_environment_client::{
    BoxFuture, CreateTerminalSpec, DaemonDescriptorInfo, DaemonDiagnostics, DaemonStatus,
    EnvironmentCatalog, EnvironmentClient, EnvironmentClientError, EnvironmentClientOptions,
    EnvironmentConnectionPort, EnvironmentConnector, HelloInfo, InboxMarkActionKind,
    InboxMarkTarget, LayoutEditOutcome, LayoutSnapshot, OperationApprovalDecisionKind,
    OperationApprovalInfo, OperationApprovalStateKind, RecordsStreamPort, TerminalStreamPriority,
    TransportTarget,
};
use sigo_types::time::SystemClock;

type Recorded<T> = Arc<Mutex<Vec<T>>>;

/// Host daemon that records the decisions and the Inbox marks it receives.
#[derive(Clone)]
pub(crate) struct FakeHost {
    environment_id: &'static str,
    decisions: Recorded<(String, OperationApprovalDecisionKind)>,
    marks: Recorded<(InboxMarkActionKind, InboxMarkTarget)>,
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

    pub(crate) fn decisions(&self) -> Vec<(String, OperationApprovalDecisionKind)> {
        self.decisions.lock().unwrap().clone()
    }

    pub(crate) fn marks(&self) -> Vec<(InboxMarkActionKind, InboxMarkTarget)> {
        self.marks.lock().unwrap().clone()
    }
}

fn unsupported<T>() -> Result<T, EnvironmentClientError> {
    Err(EnvironmentClientError::Transport(String::from(
        "not part of the fake Host",
    )))
}

impl EnvironmentConnector for FakeHost {
    fn connect<'a>(
        &'a self,
        _target: &'a TransportTarget,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<Box<dyn EnvironmentConnectionPort>, EnvironmentClientError>> {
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
                environment_id: self.environment_id.to_owned(),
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
        request_id: &'a str,
        decision: OperationApprovalDecisionKind,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<OperationApprovalInfo, EnvironmentClientError>> {
        self.decisions
            .lock()
            .unwrap()
            .push((request_id.to_owned(), decision));
        let decided = OperationApprovalInfo {
            id: request_id.to_owned(),
            origin: String::from("This computer"),
            agent: String::from("claude-code"),
            environment_id: self.environment_id.to_owned(),
            core_id: String::from("core"),
            terminal_id: String::from("t1"),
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
        Box::pin(async { unsupported() })
    }

    fn read_layout<'a>(
        &'a self,
        _core_id: &'a str,
        _timeout: Duration,
    ) -> BoxFuture<'a, Result<LayoutSnapshot, EnvironmentClientError>> {
        Box::pin(async { unsupported() })
    }

    fn create_terminal<'a>(
        &'a self,
        _core_id: &'a str,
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
