use sigo_environment_client::OperationApprovalDecisionKind;

use super::{ApprovalRequestId, EnvironmentId, decide};
use crate::account::AccountController;
use crate::computers::{ComputerStatus, ComputersManager};
use crate::fake_host::FakeHost;
use crate::runtime::ShellRuntime;
use crate::state::ShellStore;
use crate::workbench::WorkbenchManager;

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
        let local = FakeHost::connect("env-local").await;
        let remote = FakeHost::connect("env-remote").await;
        workbench.bind_environment(local.client);
        computers.add_remote_for_test(
            &EnvironmentId::from_static("env-remote"),
            ComputerStatus::Online,
            Some(remote.client),
        );

        let state = decide(
            &computers,
            &EnvironmentId::from_static("env-remote"),
            &ApprovalRequestId::from_static("op-1"),
            "approve",
        )
        .await;
        assert_eq!(state.expect("decided"), "approved");
        assert_eq!(
            remote.host.decisions(),
            [(String::from("op-1"), OperationApprovalDecisionKind::Approve)]
        );
        assert_eq!(local.host.decisions(), []);

        let state = decide(
            &computers,
            &EnvironmentId::from_static("env-local"),
            &ApprovalRequestId::from_static("op-2"),
            "decline",
        )
        .await;
        assert_eq!(state.expect("decided"), "declined");
        assert_eq!(
            local.host.decisions(),
            [(String::from("op-2"), OperationApprovalDecisionKind::Decline)]
        );
        assert_eq!(remote.host.decisions().len(), 1);
    });
}

#[test]
fn a_decision_without_a_connection_to_its_computer_goes_nowhere() {
    let runtime = ShellRuntime::new().expect("runtime");
    let (computers, workbench) = manager(&runtime);
    runtime.handle().block_on(async {
        // Nothing is connected yet, this computer included.
        assert!(
            decide(
                &computers,
                &EnvironmentId::from_static("env-local"),
                &ApprovalRequestId::from_static("op"),
                "approve"
            )
            .await
            .is_err()
        );

        let local = FakeHost::connect("env-local").await;
        let offline = FakeHost::connect("env-offline").await;
        workbench.bind_environment(local.client);
        computers.add_remote_for_test(
            &EnvironmentId::from_static("env-offline"),
            ComputerStatus::Offline,
            Some(offline.client),
        );
        computers.add_remote_for_test(
            &EnvironmentId::from_static("env-connecting"),
            ComputerStatus::Connecting,
            None,
        );
        assert!("".parse::<EnvironmentId>().is_err());
        for environment_id in ["env-offline", "env-connecting", "env-unknown", "local"] {
            assert!(
                decide(
                    &computers,
                    &environment_id.parse().unwrap(),
                    &ApprovalRequestId::from_static("op"),
                    "approve"
                )
                .await
                .is_err(),
                "{environment_id}"
            );
        }
        // Only the two exact words are decisions.
        for decision in ["", "approved", "Approve", "yes"] {
            assert!(
                decide(
                    &computers,
                    &EnvironmentId::from_static("env-local"),
                    &ApprovalRequestId::from_static("op"),
                    decision
                )
                .await
                .is_err(),
                "{decision}"
            );
        }
        assert_eq!(local.host.decisions(), []);
        assert_eq!(offline.host.decisions(), []);
    });
}
