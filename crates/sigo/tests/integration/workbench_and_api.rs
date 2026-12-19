//! Real-`hc` black-box integration tests for `sigo terminal list/view`, `sigo space list/open`,
//! and descriptor-driven `sigo api` (SIGO-834, ADR-0063, ADR-0072).

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use sigo_platform::process::{Signal, is_process_alive, signal_process};
use uuid::Uuid;

fn sigo_bin() -> &'static str {
    env!("CARGO_BIN_EXE_sigo")
}

fn find_hc_binary() -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("SIGO_TEST_HC")
        && !explicit.is_empty()
    {
        let p = PathBuf::from(explicit);
        if p.is_file() {
            return Some(p);
        }
    }
    let out = Command::new("which").arg("hc").output().ok()?;
    if !out.status.success() {
        return None;
    }
    let path = String::from_utf8(out.stdout).ok()?.trim().to_owned();
    (!path.is_empty()).then(|| PathBuf::from(path))
}

struct ChildGuard(Child);

impl Drop for ChildGuard {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn temp_dir(prefix: &str) -> PathBuf {
    let dir = PathBuf::from("/tmp").join(format!(
        "{prefix}-{}",
        &Uuid::new_v4().simple().to_string()[..8]
    ));
    fs::create_dir_all(&dir).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
    }
    dir
}

struct TempDirGuard(PathBuf);

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct HcServerGuard {
    hc: PathBuf,
    dir: PathBuf,
    socket: PathBuf,
    pid: Option<u32>,
}

impl Drop for HcServerGuard {
    fn drop(&mut self) {
        let _ = Command::new(&self.hc)
            .args(["server", "stop"])
            .env("HOME", &self.dir)
            .env("XDG_RUNTIME_DIR", &self.dir)
            .env("XDG_CONFIG_HOME", &self.dir)
            .env("XDG_DATA_HOME", &self.dir)
            .env("XDG_STATE_HOME", &self.dir)
            .env("XDG_CACHE_HOME", &self.dir)
            .env("HC_SOCKET", &self.socket)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        #[cfg(unix)]
        if let Some(pid) = self.pid {
            // Wait briefly for graceful shutdown; if the isolated server still lingers, terminate it by PID.
            let deadline = Instant::now() + Duration::from_secs(2);
            while Instant::now() < deadline {
                if !is_process_alive(pid) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            if is_process_alive(pid) {
                let _ = signal_process(pid, Signal::Kill);
            }
        }
    }
}

fn start_isolated_hc(hc: &Path, dir: &Path) -> (HcServerGuard, PathBuf) {
    fs::create_dir_all(dir).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    let socket = dir.join("hc.sock");
    let out = Command::new(hc)
        .args(["server", "start"])
        .env("HOME", dir)
        .env("XDG_RUNTIME_DIR", dir)
        .env("XDG_CONFIG_HOME", dir)
        .env("XDG_DATA_HOME", dir)
        .env("XDG_STATE_HOME", dir)
        .env("XDG_CACHE_HOME", dir)
        .env("HC_SOCKET", &socket)
        .output()
        .expect("hc server start");
    assert!(
        out.status.success(),
        "hc server start failed: stdout={}, stderr={}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    let pid = Command::new(hc)
        .args(["server", "status", "--json"])
        .env("HOME", dir)
        .env("XDG_RUNTIME_DIR", dir)
        .env("XDG_CONFIG_HOME", dir)
        .env("XDG_DATA_HOME", dir)
        .env("XDG_STATE_HOME", dir)
        .env("XDG_CACHE_HOME", dir)
        .env("HC_SOCKET", &socket)
        .output()
        .ok()
        .and_then(|res| serde_json::from_slice::<Value>(&res.stdout).ok())
        .and_then(|v| v.get("pid").and_then(Value::as_u64))
        .and_then(|p| u32::try_from(p).ok());
    (
        HcServerGuard {
            hc: hc.to_path_buf(),
            dir: dir.to_path_buf(),
            socket: socket.clone(),
            pid,
        },
        socket,
    )
}

fn hc_rpc(socket: &Path, method: &str, params: Value) -> Value {
    #[cfg(unix)]
    {
        use std::os::unix::net::UnixStream;
        let mut stream = UnixStream::connect(socket).expect("connect hc socket");
        let hello = json!({ "jsonrpc": "2.0", "id": 1, "method": "hello", "params": { "generation": 1, "framed": false } });
        let call = json!({ "jsonrpc": "2.0", "id": 2, "method": method, "params": params });
        writeln!(stream, "{hello}").unwrap();
        writeln!(stream, "{call}").unwrap();
        stream.flush().unwrap();

        let mut reader = BufReader::new(stream);
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        line.clear();
        reader.read_line(&mut line).unwrap();
        let parsed: Value = serde_json::from_str(&line).expect("parse hc rpc reply");
        parsed.get("result").cloned().unwrap_or(parsed)
    }
    #[cfg(not(unix))]
    {
        let _ = (socket, method, params);
        Value::Null
    }
}

fn run_sigo(
    env: &[(&str, String)],
    args: &[&str],
    stdin_body: Option<&str>,
    cwd: Option<&Path>,
) -> (i32, String, String) {
    let mut cmd = Command::new(sigo_bin());
    cmd.args(args)
        .env_clear()
        .env("PATH", std::env::var("PATH").unwrap_or_default())
        .stdin(if stdin_body.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (k, v) in env {
        cmd.env(k, v);
    }
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    let mut child = cmd.spawn().expect("spawn sigo");
    if let Some(body) = stdin_body
        && let Some(mut stdin) = child.stdin.take()
    {
        let _ = stdin.write_all(body.as_bytes());
    }
    let out = child.wait_with_output().expect("wait sigo");
    (
        out.status.code().unwrap_or(-1),
        String::from_utf8_lossy(&out.stdout).into_owned(),
        String::from_utf8_lossy(&out.stderr).into_owned(),
    )
}

#[test]
fn real_hc_workbench_commands_remote_machine_and_descriptor_api() {
    let Some(hc) = find_hc_binary() else {
        eprintln!(
            "Skipping real_hc_workbench_commands_remote_machine_and_descriptor_api: hc not found"
        );
        return;
    };

    let root = temp_dir("sigo-wb");
    // Drop TempDirGuard last so HcServerGuard::drop can stop both isolated cores while their
    // sockets still exist (preventing lingering hc --hc-launchd / herdr-core hold children).
    let _root_guard = TempDirGuard(root.clone());
    let main_repo = root.join("main");
    let linked_repo = root.join("linked");
    fs::create_dir_all(&main_repo).unwrap();

    // Seed git repo + linked worktree for ADR-0063 Space checkout inference.
    let git = |args: &[&str]| {
        let out = Command::new("git")
            .args(args)
            .current_dir(&main_repo)
            .output()
            .expect("run git");
        assert!(
            out.status.success(),
            "git {args:?} failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
    };
    git(&["init", "--initial-branch=main"]);
    git(&[
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.test",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "--allow-empty",
        "-m",
        "Seed worktrees",
    ]);
    git(&[
        "worktree",
        "add",
        "-b",
        "linked",
        linked_repo.to_str().unwrap(),
    ]);
    let nested = linked_repo.join("nested");
    fs::create_dir_all(&nested).unwrap();

    let local_dir = root.join("local");
    let machine_dir = root.join("machine");
    // Start machine core before local core so Drop stops local core (and its machine bridge)
    // first, then stops machine core, before TempDirGuard removes `root`.
    let (_machine_core, machine_sock) = start_isolated_hc(&hc, &machine_dir);
    let (_local_core, local_sock) = start_isolated_hc(&hc, &local_dir);

    // Register `machine` as a real Remote machine (`box`) on `local`.
    let script = root.join("machine.sh");
    fs::write(
        &script,
        format!(
            "#!/bin/sh\nexport HOME=\"{d}\"\nexport XDG_RUNTIME_DIR=\"{d}\"\nexport XDG_CONFIG_HOME=\"{d}\"\nexport XDG_DATA_HOME=\"{d}\"\nexport XDG_STATE_HOME=\"{d}\"\nexport XDG_CACHE_HOME=\"{d}\"\nexport HC_SOCKET=\"{s}\"\nexec /bin/sh -c \"$1\"\n",
            d = machine_dir.display(),
            s = machine_sock.display()
        ),
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&script, fs::Permissions::from_mode(0o700)).unwrap();
    }

    let state_dir = root.join("state");
    let add_out = Command::new(&hc)
        .args([
            "machine",
            "add",
            "--via",
            script.to_str().unwrap(),
            "--name",
            "box",
            "--json",
        ])
        .env("HOME", &local_dir)
        .env("XDG_RUNTIME_DIR", &local_dir)
        .env("XDG_CONFIG_HOME", &local_dir)
        .env("XDG_DATA_HOME", &local_dir)
        .env("XDG_STATE_HOME", &local_dir)
        .env("XDG_CACHE_HOME", &local_dir)
        .env("HC_SOCKET", &local_sock)
        .output()
        .expect("hc machine add");
    assert!(
        add_out.status.success(),
        "hc machine add failed: {}",
        String::from_utf8_lossy(&add_out.stderr)
    );

    let py_script = |title: &str| {
        format!(
            "import sys, time; print(\"\\x1b]2;{title}\\x07\", end=\"\"); print(\"{title}  \"); print(\"  second line\"); sys.stdout.flush(); time.sleep(60)"
        )
    };
    let local_addr = hc_rpc(
        &local_sock,
        "terminal.run",
        json!({
            "argv": ["python3", "-c", py_script("ABCD")],
            "cwd": nested.to_str().unwrap(),
            "name": "local-width",
            "no_parent": true,
            "no_notify": true,
        }),
    )["address"]
        .as_str()
        .unwrap()
        .to_owned();

    let machine_addr = hc_rpc(
        &machine_sock,
        "terminal.run",
        json!({
            "argv": ["python3", "-c", py_script("界界")],
            "name": "machine-width",
            "no_parent": true,
            "no_notify": true,
        }),
    )["address"]
        .as_str()
        .unwrap()
        .to_owned();

    let space_doc = |id: &str, addr: &str| {
        json!({
            "id": id,
            "name": id,
            "tabs": [{
                "id": "tab",
                "name": "Shell",
                "root": { "id": "pane", "type": "block", "content": { "terminal": addr } }
            }]
        })
    };
    hc_rpc(
        &local_sock,
        "doc.set",
        json!({
            "name": "herdr.layout",
            "version": 0,
            "value": { "spaces": [space_doc("decoy", "t99"), space_doc("chosen", &local_addr)] }
        }),
    );
    hc_rpc(
        &machine_sock,
        "doc.set",
        json!({
            "name": "herdr.layout",
            "version": 0,
            "value": { "spaces": [space_doc("remote-space", &machine_addr)] }
        }),
    );

    // Start Rust Host daemon.
    let mut daemon_child = Command::new(sigo_bin())
        .args(["daemon", "run", "--json"])
        .env("HOME", &local_dir)
        .env("HC_SOCKET", &local_sock)
        .env("SIGO_CORE_SOCKETS", "[]")
        .env("SIGO_STATE_DIR", &state_dir)
        .env("SIGO_PORT", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn sigo daemon run");

    let stdout_pipe = daemon_child.stdout.take().unwrap();
    let mut reader = BufReader::new(stdout_pipe);
    let mut ready_line = String::new();
    reader.read_line(&mut ready_line).unwrap();
    let _daemon_guard = ChildGuard(daemon_child);
    let ready: Value = serde_json::from_str(&ready_line).expect("parse daemon_ready");
    assert!(
        ready["origin"].as_str().is_some(),
        "expected daemon_ready origin"
    );

    let env: Vec<(&str, String)> = vec![
        ("HOME", local_dir.to_string_lossy().into_owned()),
        ("HC_SOCKET", local_sock.to_string_lossy().into_owned()),
        ("SIGO_CORE_SOCKETS", "[]".to_owned()),
        ("SIGO_STATE_DIR", state_dir.to_string_lossy().into_owned()),
        ("NO_COLOR", "1".to_owned()),
    ];

    // 1. Poll `sigo terminal list --json` until both local ("ABCD") and remote ("界界") titles appear.
    let mut terminals: Vec<Value> = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(15);
    while Instant::now() < deadline {
        let (code, stdout, stderr) = run_sigo(&env, &["terminal", "list", "--json"], None, None);
        assert_eq!(code, 0, "terminal list failed: {stdout}{stderr}");
        let parsed: Value = serde_json::from_str(&stdout).unwrap();
        assert_eq!(parsed["schemaVersion"], json!(1));
        assert_eq!(parsed["type"], json!("terminal_list"));
        terminals = parsed["terminals"].as_array().unwrap().clone();
        let has_local = terminals.iter().any(|t| t["title"] == "ABCD");
        let has_remote = terminals.iter().any(|t| t["title"] == "界界");
        if has_local && has_remote {
            break;
        }
        std::thread::sleep(Duration::from_millis(150));
    }

    let remote_row = terminals
        .iter()
        .find(|t| t["name"] == "machine-width")
        .expect("remote machine terminal row");
    assert_eq!(remote_row["target"], json!("box"));
    assert_eq!(remote_row["address"], json!(machine_addr));

    let local_row = terminals
        .iter()
        .find(|t| t["title"] == "ABCD")
        .expect("local terminal row");

    // 2. Verify CJK width alignment and zero ANSI escapes under NO_COLOR=1.
    let (code, human_list, stderr) = run_sigo(&env, &["terminal", "list"], None, None);
    assert_eq!(code, 0, "{human_list}{stderr}");
    assert!(!human_list.contains('\x1b'));
    let narrow_pad = human_list
        .lines()
        .find_map(|l| l.strip_prefix("  ABCD"))
        .map(|rest| rest.chars().take_while(|&c| c == ' ').count())
        .unwrap();
    let wide_pad = human_list
        .lines()
        .find_map(|l| l.strip_prefix("  界界"))
        .map(|rest| rest.chars().take_while(|&c| c == ' ').count())
        .unwrap();
    assert!(narrow_pad >= 2);
    assert_eq!(wide_pad, narrow_pad);

    // 3. `sigo terminal view <remote.selector>` returns exact remote machine screen text.
    let expected_remote = hc_rpc(
        &machine_sock,
        "terminal.read",
        json!({ "terminal": &machine_addr, "lines": 0 }),
    )["text"]
        .as_str()
        .unwrap()
        .to_owned();
    let (code, viewed, stderr) = run_sigo(
        &env,
        &["terminal", "view", remote_row["selector"].as_str().unwrap()],
        None,
        None,
    );
    assert_eq!(code, 0, "{viewed}{stderr}");
    assert_eq!(viewed, expected_remote);

    // 4. `sigo terminal view` inferred from HC_TERMINAL_SOCKET + HC_TERMINAL_ID.
    let expected_local = hc_rpc(
        &local_sock,
        "terminal.read",
        json!({ "terminal": &local_addr, "lines": 0 }),
    )["text"]
        .as_str()
        .unwrap()
        .to_owned();
    let mut inferred_env = env.clone();
    inferred_env.push((
        "HC_TERMINAL_SOCKET",
        local_sock.to_string_lossy().into_owned(),
    ));
    inferred_env.push(("HC_TERMINAL_ID", local_addr));
    let (code, inferred_out, stderr) = run_sigo(&inferred_env, &["terminal", "view"], None, None);
    assert_eq!(code, 0, "{inferred_out}{stderr}");
    assert_eq!(inferred_out, expected_local);

    // 5. `sigo terminal view <local> --open --json` launches Sigo Desktop with a sigo:// URI on macOS
    //    (and exits non-zero with a clear retirement message on Linux).
    if cfg!(target_os = "macos") {
        let opener = root.join("open");
        let desktop_out = root.join("desktop-url");
        fs::write(
            &opener,
            "#!/bin/sh\nprintf \"%s\" \"$1\" > \"$SIGO_TEST_DESKTOP_URL\"\n",
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&opener, fs::Permissions::from_mode(0o700)).unwrap();
        }
        let mut desktop_env = env.clone();
        desktop_env.push((
            "PATH",
            format!(
                "{}:{}",
                root.display(),
                std::env::var("PATH").unwrap_or_default()
            ),
        ));
        desktop_env.push((
            "SIGO_TEST_DESKTOP_URL",
            desktop_out.to_string_lossy().into_owned(),
        ));
        let (code, open_out, stderr) = run_sigo(
            &desktop_env,
            &[
                "terminal",
                "view",
                local_row["selector"].as_str().unwrap(),
                "--open",
                "--json",
            ],
            None,
            None,
        );
        assert_eq!(code, 0, "{open_out}{stderr}");
        let open_json: Value = serde_json::from_str(&open_out).unwrap();
        assert_eq!(open_json["type"], json!("open"));
        let printed_url = open_json["url"].as_str().unwrap();
        assert!(printed_url.starts_with("sigo://workbench/computers/"));
        assert!(printed_url.contains("/terminals/"));
        assert!(!printed_url.contains("token="));
        let launched_url = fs::read_to_string(&desktop_out).unwrap();
        assert_eq!(launched_url, printed_url);

        let (open_code, sigo_open_out, open_stderr) =
            run_sigo(&desktop_env, &["open", "--json"], None, None);
        assert_eq!(open_code, 0, "{sigo_open_out}{open_stderr}");
        let sigo_open_json: Value = serde_json::from_str(&sigo_open_out).unwrap();
        assert_eq!(sigo_open_json["type"], json!("open"));
        assert!(
            sigo_open_json["url"]
                .as_str()
                .unwrap()
                .starts_with("sigo://")
        );
    }

    // 6. `sigo space list --json` & `sigo space open --print --json` inferred from linked worktree.
    let (code, space_list_out, stderr) = run_sigo(&env, &["space", "list", "--json"], None, None);
    assert_eq!(code, 0, "{space_list_out}{stderr}");
    let space_list_json: Value = serde_json::from_str(&space_list_out).unwrap();
    assert_eq!(space_list_json["type"], json!("space_list"));
    let space_ids: Vec<&str> = space_list_json["spaces"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|s| s["id"].as_str())
        .collect();
    assert!(space_ids.contains(&"chosen"));
    assert!(space_ids.contains(&"remote-space"));

    let (code, space_open_out, stderr) = run_sigo(
        &env,
        &["space", "open", "--print", "--json"],
        None,
        Some(&nested),
    );
    assert_eq!(code, 0, "{space_open_out}{stderr}");
    let space_open_json: Value = serde_json::from_str(&space_open_out).unwrap();
    assert_eq!(space_open_json["type"], json!("space_open"));
    let space_url = space_open_json["url"].as_str().unwrap();
    assert!(space_url.starts_with("sigo://workbench/computers/"));
    assert!(space_url.contains("space=chosen"));

    // `--web` is retired on `sigo space open` (ADR-0087 §6) and rejected with exit code 2.
    let (code, retired_out, _) = run_sigo(&env, &["space", "open", "--web", "--json"], None, None);
    assert_eq!(code, 2, "{retired_out}");

    // 7. Descriptor-driven `sigo api` calls (unary, streaming, mutating --yes, structured trailer errors).
    let (code, api_status, stderr) = run_sigo(
        &env,
        &[
            "api",
            "/sigo.environment.v1.EnvironmentService/Status",
            "--json",
        ],
        Some(""),
        None,
    );
    assert_eq!(code, 0, "{api_status}{stderr}");
    let api_status_json: Value = serde_json::from_str(&api_status).unwrap();
    assert_eq!(api_status_json["schemaVersion"], json!(1));
    assert_eq!(api_status_json["type"], json!("api_result"));
    assert_eq!(api_status_json["result"]["daemon"]["host"], json!("cli"));

    // ReadScreen with unknown core maps structured trailer to exit code 5 (computer_offline).
    let (code, err_out, _) = run_sigo(
        &env,
        &[
            "api",
            "/sigo.terminals.v1.WorkbenchService/ReadScreen",
            "--json",
        ],
        Some(
            &json!({
                "reference": {
                    "environmentId": local_row["computerId"].as_str().unwrap(),
                    "coreId": "missing-core",
                    "terminalId": "t1"
                }
            })
            .to_string(),
        ),
        None,
    );
    assert_eq!(code, 5, "{err_out}");
    let err_json: Value = serde_json::from_str(&err_out).unwrap();
    assert_eq!(err_json["error"]["code"], json!("computer_offline"));

    // Server-streaming RPC via descriptor (`AgentService/WaitAgent` returns an error event frame).
    let (code, stream_out, stderr) = run_sigo(
        &env,
        &["api", "/sigo.terminals.v1.AgentService/WaitAgent", "--json"],
        Some(
            &json!({
                "reference": {
                    "environmentId": local_row["computerId"].as_str().unwrap(),
                    "coreId": local_row["targetId"].as_str().unwrap(),
                    "terminalId": local_row["address"].as_str().unwrap()
                },
                "timeoutMs": 1000
            })
            .to_string(),
        ),
        None,
    );
    assert_eq!(code, 0, "{stream_out}{stderr}");
    let first_line = stream_out.lines().next().expect("streamed NDJSON record");
    let streamed_json: Value = serde_json::from_str(first_line).unwrap();
    assert_eq!(streamed_json["schemaVersion"], json!(1));
    assert_eq!(streamed_json["type"], json!("api_result"));
    assert_eq!(
        streamed_json["result"]["kind"],
        json!("WAIT_AGENT_EVENT_KIND_ERROR")
    );
}
