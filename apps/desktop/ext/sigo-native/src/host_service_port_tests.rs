use super::*;
use crate::bundled_runtime::BundledRuntime;
use crate::bundled_runtime::testing::FakeRuntime;

async fn update_with(script: &str) -> (Result<(), UpdateFailure>, Option<String>) {
    let fake = FakeRuntime::new(script);
    let runtime = BundledRuntime::enforcing(fake.executable(), |_| true)
        .verify()
        .await
        .expect("a trusted runtime");
    let result = run_updater(&runtime, &fake.state_dir()).await;
    (result, fake.recorded())
}

fn error_line(code: &str) -> String {
    format!(
        r#"echo '{{"schemaVersion":1,"type":"error","error":{{"code":"{code}","message":"It failed.","next":"Try again."}}}}'; exit 1"#
    )
}

#[tokio::test]
async fn a_finished_update_ignores_lines_it_cannot_read() {
    let (result, ran) = update_with(
        r#"echo 'not json'
echo '{"schemaVersion":1,"type":"update_progress","stage":"starting","message":"Starting"}'
echo '{"schemaVersion":1,"type":"runtime_update","version":"0.2.0","changed":true,"active":true,"service":"running"}'"#,
    )
    .await;
    assert_eq!(result, Ok(()));
    assert_eq!(ran.as_deref(), Some("update --bootstrap --json"));
}

#[tokio::test]
async fn a_failed_update_keeps_its_typed_reason() {
    assert_eq!(
        update_with(&error_line("service_blocked")).await.0,
        Err(UpdateFailure::Blocked)
    );
    for code in ["update_rolled_back", "failed", "a_later_code"] {
        assert_eq!(
            update_with(&error_line(code)).await.0,
            Err(UpdateFailure::Failed {
                details: String::from("It failed. Try again.")
            })
        );
    }
    let (silent, _) = update_with("exit 3").await;
    assert!(
        matches!(&silent, Err(UpdateFailure::Failed { details }) if details.contains("ended early")),
        "{silent:?}"
    );
}

#[test]
fn only_the_process_of_the_service_owns_the_state_directory() {
    let status = |state, pid| ServiceStatus {
        installed: true,
        state,
        pid,
    };
    let running = status(ServiceState::Running, Some(7));
    assert_eq!(
        read_status(&running, Some(7)),
        (ServicePermission::Allowed, true)
    );
    // A child of Desktop 0.1.30 serves while the service waits for the lock.
    assert_eq!(
        read_status(&running, Some(8)),
        (ServicePermission::Allowed, false)
    );
    assert_eq!(
        read_status(&status(ServiceState::TurnedOff, None), None),
        (ServicePermission::TurnedOff, false)
    );
    assert_eq!(
        read_status(&status(ServiceState::Blocked, None), Some(8)),
        (ServicePermission::Blocked, false)
    );
}

#[test]
fn only_a_release_in_the_installed_directory_changes_the_service() {
    assert!(matches!(
        decide_role(Build::Release, true),
        ServiceRole::Converge(_)
    ));
    assert_eq!(decide_role(Build::Preview, true), ServiceRole::Refuse);
    for (build, installed) in [
        (Build::Development, true),
        (Build::Development, false),
        (Build::Preview, false),
        (Build::Release, false),
    ] {
        assert_eq!(decide_role(build, installed), ServiceRole::Attach);
    }
}
