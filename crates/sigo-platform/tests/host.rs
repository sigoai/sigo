#![cfg(unix)]

use std::path::Path;
use std::process::Command;
use std::thread;

use sigo_platform::host::{current_user, effective_user_id, hostname, real_user_id};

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
