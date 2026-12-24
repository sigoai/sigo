#![cfg(unix)]

use std::path::Path;
use std::process::Command;
use std::thread;

use sigo_platform::host::{
    computer_name, current_user, effective_user_id, hostname, platform_id, real_user_id,
};

/// Output of a system command, used as a source of truth independent of this crate.
fn command_output(program: &str, args: &[&str]) -> String {
    let output = Command::new(program).args(args).output().unwrap();
    assert!(output.status.success(), "{program} {args:?} failed");
    String::from_utf8(output.stdout).unwrap().trim().to_owned()
}

#[test]
fn user_ids_match_the_id_command() {
    assert_eq!(
        effective_user_id().to_string(),
        command_output("id", &["-u"])
    );
    assert_eq!(real_user_id().to_string(), command_output("id", &["-ru"]));
}

#[test]
fn current_user_matches_the_account_database() {
    let user = current_user()
        .unwrap()
        .expect("the test user has an account");
    assert_eq!(user.name, command_output("id", &["-run"]).as_str());
    // The shell expands `~name` from the account database, not from `$HOME`.
    let home = command_output("sh", &["-c", "eval echo \"~$(id -run)\""]);
    assert_eq!(user.home_dir, Path::new(&home));
    assert!(user.shell.is_absolute());
}

#[test]
#[cfg(target_os = "macos")]
fn platform_id_is_the_hardware_uuid_and_is_redacted() {
    let id = platform_id().expect("a Mac has a hardware UUID");
    let registry = command_output("ioreg", &["-rd1", "-c", "IOPlatformExpertDevice"]);
    let expected = format!("\"IOPlatformUUID\" = \"{}\"", id.expose_secret());
    // No values in the messages: the ID must not reach a test log either.
    assert!(
        registry.contains(&expected),
        "differs from the I/O registry"
    );
    assert!(
        !format!("{id:?} {id}").contains(id.expose_secret()),
        "not redacted"
    );
}

#[test]
#[cfg(target_os = "linux")]
fn platform_id_is_the_machine_id_when_there_is_one() {
    let file = std::fs::read_to_string("/etc/machine-id").unwrap_or_default();
    match platform_id() {
        Some(id) => assert!(id.expose_secret() == file.trim(), "differs from the file"),
        None => assert_ne!(file.trim().len(), 32),
    }
}

#[test]
fn current_user_is_consistent_across_threads() {
    let expected = current_user().unwrap();
    thread::scope(|scope| {
        for _ in 0..8 {
            scope.spawn(|| {
                for _ in 0..50 {
                    assert_eq!(current_user().unwrap(), expected);
                }
            });
        }
    });
}

#[test]
fn hostname_matches_the_kernel_node_name() {
    assert_eq!(hostname().unwrap(), command_output("uname", &["-n"]));
}

#[test]
fn computer_name_is_the_one_in_system_settings() {
    #[cfg(target_os = "macos")]
    assert_eq!(
        computer_name().unwrap(),
        command_output("scutil", &["--get", "ComputerName"])
    );
    #[cfg(not(target_os = "macos"))]
    assert_eq!(computer_name(), None);
}
