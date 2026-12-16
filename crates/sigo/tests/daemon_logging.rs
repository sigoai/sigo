use std::fs;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

fn sigo_bin() -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_sigo"));
    cmd.env_remove("SIGO_TOKEN");
    cmd.env_remove("SIGO_WORKSPACE");
    cmd
}

fn temp_dir(prefix: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = PathBuf::from("/tmp").join(format!("{prefix}-{}-{nanos}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    #[cfg(unix)]
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
    dir
}

#[test]
fn fast_cli_commands_never_initialize_daemon_log_files() {
    let root = temp_dir("sigo-fast-nolog");
    let state = root.join("state");

    for args in [
        &["--help"][..],
        &["version"][..],
        &["completion", "bash"][..],
        &["status"][..],
    ] {
        let out = sigo_bin()
            .args(args)
            .env("HOME", &root)
            .env("SIGO_STATE_DIR", &state)
            .output()
            .unwrap();
        assert_eq!(out.status.code(), Some(0), "command {args:?} failed");
    }

    assert!(
        !state.join("logs").exists(),
        "fast CLI commands must never create <state_dir>/logs"
    );

    let _ = fs::remove_dir_all(&root);
}

#[cfg(unix)]
#[test]
fn daemon_run_writes_owner_only_redacted_tracing_logs_readable_by_daemon_logs() {
    let root = temp_dir("sigo-daemon-log");
    let state = root.join("state");
    fs::create_dir_all(&state).unwrap();
    fs::set_permissions(&state, fs::Permissions::from_mode(0o700)).unwrap();

    // A known signing key, so its value can be searched for in the log. The trailing `A` makes it
    // canonical base64url for 32 bytes; the daemon replaces a key that does not decode.
    let owner_key = format!("{}A", &"sentinelOwnerKey".repeat(3)[..42]);
    let owner_key_path = state.join("local-owner.key");
    fs::write(&owner_key_path, &owner_key).unwrap();
    fs::set_permissions(&owner_key_path, fs::Permissions::from_mode(0o600)).unwrap();

    let mut child = sigo_bin()
        .args(["daemon", "run"])
        .env("HOME", &root)
        .env("SIGO_STATE_DIR", &state)
        .env("SIGO_LOG", "trace")
        .env("HC_SOCKET", state.join("missing-core.sock"))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();

    let stdout = child.stdout.take().unwrap();
    let mut reader = BufReader::new(stdout);
    let mut workbench_token: Option<String> = None;
    let mut saw_listening = false;
    let mut line = String::new();
    for _ in 0..10 {
        line.clear();
        let n = reader.read_line(&mut line).unwrap();
        if n == 0 {
            break;
        }
        if line.starts_with("Listening at http://127.0.0.1:") {
            saw_listening = true;
        }
        if let Some((_, tok)) = line.trim().split_once("/?token=") {
            workbench_token = Some(tok.to_owned());
            break;
        }
    }
    assert!(saw_listening, "daemon did not print Listening at line");
    let secret_token = workbench_token.expect("daemon did not print workbench token URL");
    assert!(!secret_token.is_empty());

    // Send SIGTERM for clean graceful shutdown.
    let pid = child.id() as libc::pid_t;
    // SAFETY: `pid` is the live child process spawned above.
    unsafe {
        libc::kill(pid, libc::SIGTERM);
    }
    let status = child.wait().unwrap();
    assert_eq!(status.code(), Some(0));

    let log_dir = state.join("logs");
    let log_file = log_dir.join("daemon.log");
    assert!(log_file.is_file(), "daemon.log was not created");

    let dir_mode = fs::symlink_metadata(&log_dir).unwrap().permissions().mode() & 0o777;
    let file_mode = fs::symlink_metadata(&log_file)
        .unwrap()
        .permissions()
        .mode()
        & 0o777;
    assert_eq!(dir_mode, 0o700);
    assert_eq!(file_mode, 0o600);

    let log_contents = fs::read_to_string(&log_file).unwrap();
    assert!(
        log_contents.contains("Host daemon started"),
        "missing startup tracing event:\n{log_contents}"
    );
    assert!(
        log_contents.contains("stopping Host daemon"),
        "missing shutdown tracing event:\n{log_contents}"
    );
    assert!(
        !log_contents.contains(&secret_token),
        "daemon.log leaked a single-use Local owner token:\n{log_contents}"
    );
    assert_eq!(fs::read_to_string(&owner_key_path).unwrap(), owner_key);
    assert!(
        !log_contents.contains(&owner_key),
        "daemon.log leaked the Local owner signing key:\n{log_contents}"
    );

    // `sigo daemon logs` returns the structured tracing log output.
    let logs_out = sigo_bin()
        .args(["daemon", "logs", "--json"])
        .env("HOME", &root)
        .env("SIGO_STATE_DIR", &state)
        .output()
        .unwrap();
    assert_eq!(logs_out.status.code(), Some(0));
    let parsed: serde_json::Value = serde_json::from_slice(&logs_out.stdout).unwrap();
    assert_eq!(parsed["type"], "daemon_logs");
    assert!(
        parsed["text"]
            .as_str()
            .unwrap()
            .contains("Host daemon started")
    );

    let _ = fs::remove_dir_all(&root);
}
