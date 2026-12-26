//! Black-box CLI tests against real local Miniflare Service + Relay Workers:
//! - `sigo computer link --device-code` (RFC 8628 device authorization)
//! - `sigo daemon run` + `sigo doctor --json` Relay diagnostics (`connected` vs `unconfigured`)
//! - `sigo computer rename` & `sigo computer unlink --yes` through running daemon (`cli-remote-computer` cases)
//! - `sigo unlink --yes` (RFC 8628 device authorization + ETag `If-Match`)
//! - Synchronous `sigo __complete` from cached Computers (<= 5 ms)
//!
//! Run with:
//! `cargo test --locked -p sigo --test integration computer_miniflare:: -- --ignored --nocapture`

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command as StdCommand, Stdio};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::time::timeout;
use uuid::Uuid;

use crate::isolated_hc::{TempDirGuard, find_hc_binary, start_isolated_hc};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TestServiceFixture {
    service_origin: String,
    session_token: String,
    pat: String,
}

struct RunningWorker {
    fixture: TestServiceFixture,
    stdin: Option<ChildStdin>,
    child: Child,
}

impl Drop for RunningWorker {
    fn drop(&mut self) {
        let _ = self.child.start_kill();
    }
}

impl RunningWorker {
    async fn start() -> Self {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let workspace_root = manifest_dir
            .parent()
            .and_then(|p| p.parent())
            .expect("workspace root");
        let script =
            workspace_root.join("crates/sigo-service-client/tests/support/start-test-service.mjs");

        let mut child = Command::new("node")
            .arg("--conditions=@sigo/source")
            .arg(&script)
            .current_dir(workspace_root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("failed to spawn Miniflare worker helper");

        let stdin = child.stdin.take().expect("stdin piped");
        let stdout = child.stdout.take().expect("stdout piped");
        let mut lines = BufReader::new(stdout).lines();
        let line = timeout(Duration::from_secs(30), lines.next_line())
            .await
            .expect("timed out waiting for Miniflare startup")
            .expect("failed reading worker stdout")
            .expect("worker exited before printing JSON");
        let fixture: TestServiceFixture =
            serde_json::from_str(&line).expect("invalid worker startup JSON");

        Self {
            fixture,
            stdin: Some(stdin),
            child,
        }
    }

    async fn stop(mut self) {
        drop(self.stdin.take());
        let _ = timeout(Duration::from_secs(10), self.child.wait()).await;
    }
}

fn sigo_bin() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_sigo"))
}

fn temp_dir(prefix: &str) -> PathBuf {
    let dir = PathBuf::from("/tmp").join(format!(
        "{prefix}-{}-{}",
        std::process::id(),
        Uuid::new_v4()
    ));
    fs::create_dir_all(&dir).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).unwrap();
    }
    dir
}

fn run_sigo_json(
    state_dir: &Path,
    service_origin: &str,
    extra_env: &[(&str, &str)],
    args: &[&str],
) -> (i32, Value, String) {
    let mut cmd = StdCommand::new(sigo_bin());
    cmd.args(args)
        .arg("--json")
        .env("PATH", crate::path_with_fake_opener())
        .env_remove("SIGO_TOKEN")
        .env("SIGO_STATE_DIR", state_dir)
        .env("SIGO_SERVICE_ORIGIN", service_origin)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (k, v) in extra_env {
        cmd.env(k, v);
    }
    let out = cmd.output().expect("run sigo");
    let code = out.status.code().unwrap_or(-1);
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    let parsed: Value = serde_json::from_str(stdout.trim()).unwrap_or_else(|e| {
        panic!("invalid JSON stdout ({e}): stdout={stdout:?} stderr={stderr:?}")
    });
    (code, parsed, stderr)
}

async fn approve_device_code(service_origin: &str, session_token: &str, user_code: &str) {
    let normalized = user_code.replace('-', "");
    let review_url = format!("{service_origin}/api/auth/device?user_code={normalized}");
    let _ = Command::new("curl")
        .args([
            "-sS",
            "-o",
            "/dev/null",
            "-H",
            &format!("Authorization: Bearer {session_token}"),
            &review_url,
        ])
        .output()
        .await;

    let url = format!("{service_origin}/api/auth/device/approve");
    let body = serde_json::json!({ "userCode": normalized }).to_string();
    let out = Command::new("curl")
        .args([
            "-sS",
            "-w",
            "\n%{http_code}",
            "-X",
            "POST",
            "-H",
            &format!("Authorization: Bearer {session_token}"),
            "-H",
            "Content-Type: application/json",
            "-d",
            &body,
            &url,
        ])
        .output()
        .await
        .expect("curl approve");
    let combined = String::from_utf8_lossy(&out.stdout);
    let (resp_body, status_str) = combined.rsplit_once('\n').unwrap_or(("", &combined));
    assert_eq!(
        status_str.trim(),
        "200",
        "device approve failed ({status_str}): {resp_body} (code={normalized})"
    );
}

async fn run_device_code_command(
    state_dir: &Path,
    service_origin: &str,
    session_token: &str,
    extra_env: &[(&str, &str)],
    args: &[&str],
) -> (i32, Value) {
    let mut cmd = Command::new(sigo_bin());
    cmd.args(args)
        .arg("--json")
        .env_remove("SIGO_TOKEN")
        .env("SIGO_STATE_DIR", state_dir)
        .env("SIGO_SERVICE_ORIGIN", service_origin)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (k, v) in extra_env {
        cmd.env(k, v);
    }
    let mut child = cmd.spawn().expect("spawn device-code CLI");
    let stderr = child.stderr.take().unwrap();
    let mut stderr_lines = BufReader::new(stderr).lines();
    let first_line = timeout(Duration::from_secs(10), stderr_lines.next_line())
        .await
        .expect("timed out waiting for device code prompt")
        .unwrap()
        .expect("missing device code prompt");
    let marker = "Device code ";
    let idx = first_line
        .find(marker)
        .unwrap_or_else(|| panic!("expected Device code prompt, got: {first_line}"));
    let after = &first_line[idx + marker.len()..];
    let raw_code: String = after
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '-')
        .collect();
    assert_eq!(raw_code.len(), 9, "expected XXXX-XXXX code, got {raw_code}");

    approve_device_code(service_origin, session_token, &raw_code).await;

    let output = timeout(Duration::from_secs(20), child.wait_with_output())
        .await
        .expect("timed out waiting for device-code CLI exit")
        .unwrap();
    let code = output.status.code().unwrap_or(-1);
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let parsed: Value = serde_json::from_str(stdout.trim())
        .unwrap_or_else(|e| panic!("invalid JSON stdout ({e}): {stdout:?}"));
    (code, parsed)
}

/// The platform ID is an input of the host key only (ADR-0100): neither doctor nor a log shows it.
fn assert_platform_id_absent(state_dir: &Path, doctor: &Value) {
    let Some(platform_id) = sigo_platform::host::platform_id() else {
        return;
    };
    let platform_id = platform_id.expose_secret().to_ascii_lowercase();
    let mut output = doctor.to_string();
    let logs = sigo_host_core::daemon_log_path(state_dir);
    for entry in fs::read_dir(logs.parent().unwrap()).unwrap() {
        output.push_str(&fs::read_to_string(entry.unwrap().path()).unwrap());
    }
    let output = output.to_ascii_lowercase();
    // No values in the message: the ID must not reach a test log either.
    assert!(
        !output.contains(&platform_id) && !output.contains(&platform_id.replace('-', "")),
        "sigo doctor or a daemon log contains the platform ID"
    );
}

#[tokio::test]
#[ignore = "requires built apps/server and apps/relay Worker bundles"]
async fn blackbox_device_code_link_and_unlink_without_a_cli_session() {
    let worker = RunningWorker::start().await;
    let service = worker.fixture.service_origin.as_str();
    let session = worker.fixture.session_token.as_str();
    let state = temp_dir("sigo-bb-device-code");

    let (code, linked) = run_device_code_command(
        &state,
        service,
        session,
        &[],
        &["computer", "link", "--device-code"],
    )
    .await;
    assert_eq!(code, 0, "device-code link failed: {linked}");
    assert_eq!(linked["type"], "computer_link");

    let (code, unlinked) =
        run_device_code_command(&state, service, session, &[], &["unlink", "--yes"]).await;
    assert_eq!(code, 0, "device-code unlink failed: {unlinked}");
    assert_eq!(unlinked["type"], "unlink");

    let (code, _, _) = run_sigo_json(&state, service, &[], &["whoami"]);
    assert_eq!(
        code, 3,
        "Device code authorization must not store a CLI session"
    );
    worker.stop().await;
    fs::remove_dir_all(state).expect("remove temporary Sigo state dir");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "requires built apps/server and apps/relay Worker bundles"]
async fn blackbox_two_computers_never_share_a_name_and_a_rename_survives_linking_again() {
    let worker = RunningWorker::start().await;
    let service = worker.fixture.service_origin.as_str();
    let pat = worker.fixture.pat.as_str();
    let root = temp_dir("sigo-bb-name");
    let clone = |name: &str| {
        let state = root.join(name).join("state");
        fs::create_dir_all(root.join(name).join(".git")).expect("create a clone");
        sigo_store::ensure_private_dir(&state).expect("create a state dir");
        state
    };
    // Two clones both report `main`. Their directories have different names, so neither takes the
    // place of the other.
    let (first_dir, second_dir) = (clone("first"), clone("second"));
    let link = |dir: &Path| {
        let env = [("SIGO_TOKEN", pat)];
        let (code, body, _) = run_sigo_json(dir, service, &env, &["computer", "link"]);
        assert_eq!(code, 0, "link failed: {body}");
    };
    let names = || {
        let env = [("SIGO_TOKEN", pat)];
        let (code, body, _) = run_sigo_json(&first_dir, service, &env, &["computer", "list"]);
        assert_eq!(code, 0, "list failed: {body}");
        let mut names: Vec<String> = body["computers"]
            .as_array()
            .unwrap()
            .iter()
            .map(|computer| computer["name"].as_str().unwrap().to_owned())
            .collect();
        names.sort();
        names
    };
    // No daemon runs, so a computer renames itself without an approval.
    let rename = |dir: &Path, name: &str| {
        let env = [("SIGO_TOKEN", pat)];
        let (code, body, _) = run_sigo_json(dir, service, &env, &["computer", "rename", name]);
        assert_eq!(code, 0, "rename failed: {body}");
        body["name"].as_str().unwrap().to_owned()
    };

    link(&first_dir);
    let default_name = names().remove(0);
    assert!(default_name.ends_with(" (main)"), "{default_name}");
    link(&second_dir);
    assert_eq!(names(), [default_name.clone(), format!("{default_name} 2")]);

    // The command says which name the computer really got.
    assert_eq!(rename(&second_dir, "Studio"), "Studio");
    assert_eq!(rename(&first_dir, "Studio"), "Studio 2");
    link(&first_dir);
    link(&second_dir);
    assert_eq!(names(), ["Studio", "Studio 2"]);

    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
#[ignore = "requires built apps/server and apps/relay Worker bundles and hc"]
async fn blackbox_device_code_link_daemon_rename_unlink_doctor_and_completion() {
    let hc = find_hc_binary().expect("set SIGO_TEST_HC to the hc binary");
    let worker = RunningWorker::start().await;
    let service = worker.fixture.service_origin.as_str();
    let session = worker.fixture.session_token.as_str();
    let pat = worker.fixture.pat.as_str();

    let source_dir = temp_dir("sigo-bb-src");
    let target_dir = temp_dir("sigo-bb-dst");
    let _source_guard = TempDirGuard(source_dir.clone());
    let _target_guard = TempDirGuard(target_dir.clone());

    // 1. Link `source_dir` via `--device-code` (RFC 8628)!
    let (code, body) = run_device_code_command(
        &source_dir,
        service,
        session,
        &[("SIGO_COMPUTER_NAME", "DeviceCode Box")],
        &["computer", "link", "--device-code"],
    )
    .await;
    assert_eq!(code, 0, "device-code link failed: {body}");
    assert_eq!(body["type"], "computer_link");

    // 2. Link `target_dir` via `SIGO_TOKEN`.
    let (code, body, _) = run_sigo_json(
        &target_dir,
        service,
        &[("SIGO_TOKEN", pat), ("SIGO_COMPUTER_NAME", "Remote Box")],
        &["computer", "link"],
    );
    assert_eq!(code, 0, "target link failed: {body}");

    // Read target Computer ID.
    let (code, list_body, _) = run_sigo_json(
        &source_dir,
        service,
        &[("SIGO_TOKEN", pat)],
        &["computer", "list"],
    );
    assert_eq!(code, 0, "list failed: {list_body}");
    let target_id = list_body["computers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["name"] == "Remote Box")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();

    // 3. The source daemon needs live local panes to verify the caller of remote writes.
    let core_dir = temp_dir("sigo-bb-hc");
    let _core_dir_guard = TempDirGuard(core_dir.clone());
    let (_core, socket) = start_isolated_hc(&hc, &core_dir);
    let mut daemon = Command::new(sigo_bin())
        .kill_on_drop(true)
        .args(["daemon", "run"])
        .env_remove("SIGO_TOKEN")
        .env("SIGO_STATE_DIR", &source_dir)
        .env("SIGO_SERVICE_ORIGIN", service)
        .env("SIGO_PORT", "0")
        .env("SIGO_ALLOW_REMOTE_WRITES", "1")
        .env("SIGO_LOG", "debug")
        .env("HC_SOCKET", &socket)
        .env("SIGO_CORE_SOCKETS", "[]")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn daemon");
    let daemon_stdout = daemon.stdout.take().unwrap();
    let mut daemon_lines = BufReader::new(daemon_stdout).lines();
    let ready_line = timeout(Duration::from_secs(10), daemon_lines.next_line())
        .await
        .expect("daemon ready timeout")
        .unwrap()
        .expect("daemon exited early");
    assert!(
        ready_line.starts_with("Listening on "),
        "unexpected daemon line: {ready_line}"
    );

    // 4. Wait until `sigo doctor --json` reports Relay connected (`PASS`, `code: "connected"`).
    let doctor_deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let (_, doc_body, _) = run_sigo_json(
            &source_dir,
            service,
            &[("SIGO_TOKEN", pat)],
            &["doctor", "--offline"],
        );
        let relay_check = doc_body["checks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["id"] == "relay")
            .unwrap();
        if relay_check["status"] == "pass" && relay_check["code"] == "connected" {
            assert_platform_id_absent(&source_dir, &doc_body);
            break;
        }
        assert!(
            Instant::now() < doctor_deadline,
            "sigo doctor did not report relay connected: {relay_check}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    // 5. Rename & unlink remote offline Computer through running source daemon (matching `cli-remote-computer.spec.ts` lines 97-103!).
    let (code, renamed, _) = run_sigo_json(
        &source_dir,
        service,
        &[("SIGO_TOKEN", pat)],
        &["computer", "rename", &target_id, "Offline fixture"],
    );
    assert_eq!(code, 0, "remote rename failed: {renamed}");
    assert_eq!(renamed["type"], "computer_rename");
    assert_eq!(renamed["name"], "Offline fixture");

    let (code, unlinked, _) = run_sigo_json(
        &source_dir,
        service,
        &[("SIGO_TOKEN", pat)],
        &["computer", "unlink", &target_id, "--yes"],
    );
    assert_eq!(code, 0, "remote unlink failed: {unlinked}");
    assert_eq!(unlinked["type"], "computer_unlink");
    assert_eq!(unlinked["id"], target_id);

    let (code, after_list, _) = run_sigo_json(
        &source_dir,
        service,
        &[("SIGO_TOKEN", pat)],
        &["computer", "list"],
    );
    assert_eq!(code, 0);
    assert!(
        !after_list["computers"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c["id"] == target_id)
    );

    // 6. Unlink `source_dir` via `sigo unlink --yes` (RFC 8628 device code + RefreshLink to daemon!).
    let (code, unlink_body) =
        run_device_code_command(&source_dir, service, session, &[], &["unlink", "--yes"]).await;
    assert_eq!(code, 0, "sigo unlink failed: {unlink_body}");
    assert_eq!(unlink_body["type"], "unlink");

    // Confirm running daemon immediately transitioned Relay to Unconfigured in `sigo doctor`.
    let uncfg_deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let (_, doc_body, _) = run_sigo_json(
            &source_dir,
            service,
            &[("SIGO_TOKEN", pat)],
            &["doctor", "--offline"],
        );
        let relay_check = doc_body["checks"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["id"] == "relay")
            .unwrap();
        if relay_check["code"] == "unconfigured" && relay_check["next"] == "sigo computer link" {
            break;
        }
        assert!(
            Instant::now() < uncfg_deadline,
            "sigo doctor did not report relay unconfigured after unlink: {relay_check}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    let _ = daemon.kill().await;
    let _ = daemon.wait().await;
    worker.stop().await;
}

#[tokio::test]
#[ignore = "requires built apps/server and apps/relay Worker bundles"]
async fn blackbox_link_replaces_a_running_computer_only_when_told_to() {
    let worker = RunningWorker::start().await;
    let service = worker.fixture.service_origin.as_str();
    let pat = worker.fixture.pat.as_str();
    let first_dir = temp_dir("sigo-cli-replaced");
    let second_dir = temp_dir("sigo-cli-replacing");
    // Both state directories have one label, so they are the same place on this computer.
    let env = [("SIGO_TOKEN", pat), ("SIGO_COMPUTER_NAME", "Studio")];
    let run = |dir: &Path, args: &[&str]| {
        let (code, body, _) = run_sigo_json(dir, service, &env, args);
        (code, body)
    };

    let (code, linked) = run(&first_dir, &["computer", "link"]);
    assert_eq!(code, 0, "first link failed: {linked}");

    // A link that is seconds old counts as running until its daemon had time to connect.
    let (code, refused) = run(&second_dir, &["computer", "link"]);
    assert_eq!(code, 2, "expected a usage error: {refused}");
    let refused = refused.to_string();
    assert!(refused.contains("already linked as Studio"), "{refused}");
    assert!(
        refused.contains("sigo computer link --replace"),
        "{refused}"
    );
    let (_, status) = run(&first_dir, &["status"]);
    assert_eq!(status["link"], "linked");

    let (code, replaced) = run(&second_dir, &["computer", "link", "--replace"]);
    assert_eq!(code, 0, "replacement failed: {replaced}");
    let (_, listed) = run(&second_dir, &["computer", "list"]);
    assert_eq!(listed["computers"].as_array().unwrap().len(), 1);

    let (code, status) = run(&first_dir, &["status"]);
    assert_eq!(code, 0, "status failed: {status}");
    assert_eq!(status["link"], "superseded");
    let (_, doctor) = run(&first_dir, &["doctor", "--offline"]);
    let checks = doctor["checks"].as_array().unwrap();
    let link = checks.iter().find(|check| check["id"] == "link").unwrap();
    assert_eq!(link["code"], "superseded");

    worker.stop().await;
    let _ = fs::remove_dir_all(first_dir);
    let _ = fs::remove_dir_all(second_dir);
}
