use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sigo_environment_client::{
    BoxFuture, CreateTerminalSpec, DaemonDescriptorInfo, DaemonDiagnostics, DaemonStatus,
    EnvironmentCatalog, EnvironmentClient, EnvironmentClientError, EnvironmentClientOptions,
    EnvironmentConnectionPort, EnvironmentConnector, HelloInfo, LayoutEditOutcome, LayoutSnapshot,
    OperationApprovalDecisionKind, OperationApprovalInfo, OperationApprovalStateKind,
    RecordsStreamPort, TerminalStreamPriority, TransportTarget,
};
use sigo_types::time::SystemClock;

use super::decide;
use crate::account::AccountController;
use crate::computers::ComputersManager;
use crate::runtime::ShellRuntime;
use crate::state::ShellStore;
use crate::workbench::WorkbenchManager;

type Decisions = Arc<Mutex<Vec<(String, OperationApprovalDecisionKind)>>>;

/// Host daemon that records the decisions it receives.
#[derive(Clone)]
struct FakeHost {
    environment_id: &'static str,
    decisions: Decisions,
}

fn unsupported<T>() -> Result<T, EnvironmentClientError> {
    Err(EnvironmentClientError::Transport(String::from(
        "not used by operation approvals",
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

    fn wait_closed(&self) -> BoxFuture<'_, Option<String>> {
        Box::pin(std::future::pending())
    }
}

async fn host(environment_id: &'static str) -> (EnvironmentClient, Decisions) {
    let decisions = Decisions::default();
    let client = EnvironmentClient::connect_with_ports(
        TransportTarget::Local {
            state_dir: PathBuf::from("/nonexistent"),
        },
        Arc::new(FakeHost {
            environment_id,
            decisions: Arc::clone(&decisions),
        }),
        Arc::new(SystemClock),
        EnvironmentClientOptions::default(),
    )
    .await
    .expect("fake Host connects");
    (client, decisions)
}

fn manager(runtime: &ShellRuntime) -> (ComputersManager, WorkbenchManager) {
    let store = ShellStore::new();
    let workbench = WorkbenchManager::new(store.clone());
    workbench.allow_local_connection(false);
    let account = AccountController::from_env_with_override(runtime, store, None).expect("account");
    let computers = ComputersManager::new(runtime, account, workbench.clone());
    (computers, workbench)
}

#[test]
fn a_decision_goes_to_the_computer_that_asked() {
    let runtime = ShellRuntime::new().expect("runtime");
    let (computers, workbench) = manager(&runtime);
    runtime.handle().block_on(async {
        let (local, local_decisions) = host("env-local").await;
        let (remote, remote_decisions) = host("env-remote").await;
        workbench.bind_environment(local);
        computers.add_remote_for_test("env-remote", "online", Some(remote));

        let state = decide(&computers, "env-remote", "op-1", "approve").await;
        assert_eq!(state.expect("decided"), "approved");
        assert_eq!(
            *remote_decisions.lock().unwrap(),
            [(String::from("op-1"), OperationApprovalDecisionKind::Approve)]
        );
        assert_eq!(*local_decisions.lock().unwrap(), []);

        let state = decide(&computers, "env-local", "op-2", "decline").await;
        assert_eq!(state.expect("decided"), "declined");
        assert_eq!(
            *local_decisions.lock().unwrap(),
            [(String::from("op-2"), OperationApprovalDecisionKind::Decline)]
        );
        assert_eq!(remote_decisions.lock().unwrap().len(), 1);
    });
}

#[test]
fn a_decision_without_a_connection_to_its_computer_goes_nowhere() {
    let runtime = ShellRuntime::new().expect("runtime");
    let (computers, workbench) = manager(&runtime);
    runtime.handle().block_on(async {
        // Nothing is connected yet, this computer included.
        assert!(
            decide(&computers, "env-local", "op", "approve")
                .await
                .is_err()
        );

        let (local, local_decisions) = host("env-local").await;
        let (offline, offline_decisions) = host("env-offline").await;
        workbench.bind_environment(local);
        computers.add_remote_for_test("env-offline", "offline", Some(offline));
        computers.add_remote_for_test("env-connecting", "connecting", None);
        for environment_id in ["env-offline", "env-connecting", "env-unknown", "local", ""] {
            assert!(
                decide(&computers, environment_id, "op", "approve")
                    .await
                    .is_err(),
                "{environment_id}"
            );
        }
        // Only the two exact words are decisions.
        for decision in ["", "approved", "Approve", "yes"] {
            assert!(
                decide(&computers, "env-local", "op", decision)
                    .await
                    .is_err(),
                "{decision}"
            );
        }
        assert_eq!(*local_decisions.lock().unwrap(), []);
        assert_eq!(*offline_decisions.lock().unwrap(), []);
    });
}
