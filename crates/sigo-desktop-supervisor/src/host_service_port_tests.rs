use super::*;
use crate::bundled_runtime::enforcing;
use crate::bundled_runtime::testing::FakeRuntime;

async fn update_with(script: &str) -> (Result<(), UpdateFailure>, Option<String>) {
    let fake = FakeRuntime::new(script);
    let runtime = enforcing(fake.executable(), |_| true)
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
        decide_role(Build::Release, true, "0.1.30"),
        ServiceRole::Converge(_)
    ));
    for build in [Build::Preview, Build::Development] {
        assert_eq!(decide_role(build, true, "0.1.30"), ServiceRole::Refuse);
    }
    for build in [Build::Release, Build::Preview, Build::Development] {
        assert_eq!(decide_role(build, false, "0.1.30"), ServiceRole::Attach);
    }
}

#[test]
fn the_command_runs_the_installed_runtime_and_changes_nothing_else() {
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    let fake = FakeRuntime::new("exit 0");
    let home = fake.state_dir();
    let command = home.join(".local/bin/sigo");
    // The command would only say that no runtime is there.
    assert!(install_command(&home).is_err());
    assert!(!command.exists());

    let store = home.join(".sigo-host/runtime");
    let release = store.join("versions/0.1.30");
    fs::create_dir_all(&release).unwrap();
    fs::write(release.join("sigo"), "#!/bin/sh\necho \"daily $*\"\n").unwrap();
    fs::set_permissions(release.join("sigo"), fs::Permissions::from_mode(0o755)).unwrap();
    std::os::unix::fs::symlink("versions/0.1.30", store.join("current")).unwrap();
    assert_eq!(install_command(&home), Ok(()));
    let output = std::process::Command::new(&command)
        .arg("status")
        .env("HOME", &home)
        .env_remove("SIGO_RUNTIME_DIR")
        .output()
        .unwrap();
    assert_eq!(output.stdout, b"daily status\n");
    let selected = fs::read_link(store.join("current")).unwrap();
    assert_eq!(selected, Path::new("versions/0.1.30"));
    assert_eq!(fs::read_dir(store.join("versions")).unwrap().count(), 1);

    fs::write(&command, "something else").unwrap();
    assert!(install_command(&home).is_err());
    assert_eq!(fs::read_to_string(&command).unwrap(), "something else");
}
