//! Black-box integration tests for `sigo agent`, `sigo inbox`, `sigo status`, bare `sigo`
//! overview, `NO_COLOR`, CJK/Emoji table alignment, and newer-core forward compatibility
//! (ADR-0063, ADR-0072, SIGO-833).

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::sync::Mutex as StdMutex;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use sigo_cli::table::display_width;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{UnixListener, UnixStream};
use tokio::sync::broadcast;
use uuid::Uuid;

// Minimal 9-byte `herdr-core` framed protocol helpers (zero extra crate deps).
const CONTROL_CHANNEL: u32 = 0;
const FRAME_DATA: u8 = 0;
const FRAME_CREDIT: u8 = 1;
const FRAME_CLOSE: u8 = 2;

fn encode_core_frame(channel: u32, kind: u8, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(9 + payload.len());
    out.extend_from_slice(&channel.to_le_bytes());
    out.push(kind);
    out.extend_from_slice(&(u32::try_from(payload.len()).unwrap()).to_le_bytes());
    out.extend_from_slice(payload);
    out
}

async fn read_ndjson_line(stream: &mut UnixStream, buf: &mut Vec<u8>) -> Option<Value> {
    let mut chunk = [0u8; 4096];
    loop {
        if let Some(pos) = buf.iter().position(|&b| b == b'\n') {
            let line = buf[..pos].to_vec();
            buf.drain(..=pos);
            return serde_json::from_slice(&line).ok();
        }
        let n = stream.read(&mut chunk).await.ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&chunk[..n]);
    }
}

async fn read_core_frame(stream: &mut UnixStream, buf: &mut Vec<u8>) -> Option<(u32, u8, Vec<u8>)> {
    let mut chunk = [0u8; 4096];
    loop {
        if buf.len() >= 9 {
            let len = u32::from_le_bytes([buf[5], buf[6], buf[7], buf[8]]) as usize;
            if buf.len() >= 9 + len {
                let channel = u32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]);
                let kind = buf[4];
                let payload = buf[9..9 + len].to_vec();
                buf.drain(..9 + len);
                return Some((channel, kind, payload));
            }
        }
        let n = stream.read(&mut chunk).await.ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&chunk[..n]);
    }
}

#[derive(Clone)]
struct MockNewerCoreState {
    terminals: Arc<StdMutex<Vec<Value>>>,
    seq: Arc<StdMutex<u64>>,
    events_tx: broadcast::Sender<Value>,
    received_replies: Arc<StdMutex<Vec<String>>>,
    received_attach_input: Arc<StdMutex<Vec<u8>>>,
}

impl MockNewerCoreState {
    fn new(initial_terminals: Vec<Value>) -> Self {
        let (events_tx, _) = broadcast::channel(64);
        Self {
            terminals: Arc::new(StdMutex::new(initial_terminals)),
            seq: Arc::new(StdMutex::new(1)),
            events_tx,
            received_replies: Arc::new(StdMutex::new(Vec::new())),
            received_attach_input: Arc::new(StdMutex::new(Vec::new())),
        }
    }

    fn set_terminal_status(
        &self,
        address: &str,
        state: &str,
        kind: Option<&str>,
        msg: Option<&str>,
    ) {
        let mut seq_guard = self.seq.lock().unwrap();
        *seq_guard += 1;
        let next_seq = *seq_guard;
        drop(seq_guard);

        let mut terms = self.terminals.lock().unwrap();
        for t in terms.iter_mut() {
            if t["address"] == address {
                let title = t["status"]["title"].clone();
                t["status"] = json!({
                    "state": state,
                    "app": "claude-code",
                    "kind": kind,
                    "msg": msg,
                    "title": title,
                    "x_future_status_meta": { "version": 3 }
                });
                t["status_ms"] = json!(1_700_000_000_000u64 + next_seq * 100);
                t["turn"] = json!(next_seq);
            }
        }
        drop(terms);

        let _ = self.events_tx.send(json!({
            "jsonrpc": "2.0",
            "method": "event",
            "params": {
                "seq": next_seq,
                "type": "status",
                "terminal": address,
                "data": { "state": state, "x_future_event_extra": true }
            }
        }));
    }

    fn emit_unknown_events(&self, address: &str) {
        let mut seq_guard = self.seq.lock().unwrap();
        *seq_guard += 1;
        let next_seq = *seq_guard;
        drop(seq_guard);

        // Unknown event type from a newer core.
        let _ = self.events_tx.send(json!({
            "jsonrpc": "2.0",
            "method": "event",
            "params": {
                "seq": next_seq,
                "type": "telemetry_v2",
                "terminal": address,
                "data": { "cpu_pct": 12.5 }
            }
        }));
        // Unknown notification method from a newer core.
        let _ = self.events_tx.send(json!({
            "jsonrpc": "2.0",
            "method": "future_ping_v2",
            "params": { "ts": 12345 }
        }));
    }
}

fn spawn_mock_newer_core(
    sock_path: &Path,
    state: MockNewerCoreState,
) -> tokio::task::JoinHandle<()> {
    let listener = UnixListener::bind(sock_path).expect("bind mock core socket");
    tokio::spawn(async move {
        let mut next_channel: u32 = 10;
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                break;
            };
            let state = state.clone();
            let base_channel = next_channel;
            next_channel += 10;
            tokio::spawn(async move {
                let mut buf = Vec::new();
                let Some(hello) = read_ndjson_line(&mut stream, &mut buf).await else {
                    return;
                };
                let hello_id = hello["id"].as_u64().unwrap_or(1);
                let framed = hello["params"]["framed"].as_bool().unwrap_or(false);
                let hello_reply = json!({
                    "jsonrpc": "2.0",
                    "id": hello_id,
                    "result": {
                        "generation": 1,
                        "version": "0.99.0-future",
                        "core": { "id": "core-future-1", "name": "future-core", "x_future_core": true },
                        "framed": framed,
                        "features": ["size_control", "future_quantum_mux"],
                        "methods": [
                            "hello", "terminal.list", "terminal.get", "terminal.attach",
                            "terminal.send", "terminal.keys", "terminal.interrupt",
                            "events.subscribe", "machine.list", "doc.get"
                        ],
                        "x_future_top_level": { "unsupported": [1, 2, 3] }
                    }
                });
                let mut line = serde_json::to_vec(&hello_reply).unwrap();
                line.push(b'\n');
                if stream.write_all(&line).await.is_err() {
                    return;
                }
                if !framed {
                    return;
                }

                let mut events_rx = state.events_tx.subscribe();
                let mut event_channel: Option<u32> = None;
                let mut attach_channel: Option<u32> = None;
                let mut ch_alloc = base_channel;

                loop {
                    tokio::select! {
                        frame = read_core_frame(&mut stream, &mut buf) => {
                            let Some((channel, kind, payload)) = frame else {
                                break;
                            };
                            if channel == CONTROL_CHANNEL && kind == FRAME_DATA {
                                let Ok(req) = serde_json::from_slice::<Value>(&payload) else {
                                    continue;
                                };
                                let id = req["id"].as_u64().unwrap_or(0);
                                let method = req["method"].as_str().unwrap_or("");
                                let params = &req["params"];

                                let reply = match method {
                                    "terminal.list" => {
                                        let terms = state.terminals.lock().unwrap().clone();
                                        json!({
                                            "jsonrpc": "2.0",
                                            "id": id,
                                            "result": {
                                                "terminals": terms,
                                                "hidden_finished": 0,
                                                "machines": [
                                                    {
                                                        "name": "future-box",
                                                        "target": "ssh://future-box",
                                                        "id": "m-future-1",
                                                        "host": "future-box.local",
                                                        "version": "0.99.0",
                                                        "state": "migrating_v2",
                                                        "x_future_machine": 42
                                                    }
                                                ],
                                                "x_future_list_meta": "ok"
                                            }
                                        })
                                    }
                                    "terminal.get" => {
                                        let addr = params["terminal"].as_str().unwrap_or("");
                                        let found = state
                                            .terminals
                                            .lock()
                                            .unwrap()
                                            .iter()
                                            .find(|t| t["address"] == addr)
                                            .cloned();
                                        match found {
                                            Some(t) => json!({ "jsonrpc": "2.0", "id": id, "result": t }),
                                            None => json!({
                                                "jsonrpc": "2.0",
                                                "id": id,
                                                "error": { "code": -32000, "message": "not found", "data": { "kind": "not_found" } }
                                            }),
                                        }
                                    }
                                    "machine.list" => json!({
                                        "jsonrpc": "2.0",
                                        "id": id,
                                        "result": {
                                            "machines": [
                                                {
                                                    "name": "future-box",
                                                    "target": "ssh://future-box",
                                                    "id": "m-future-1",
                                                    "host": "future-box.local",
                                                    "version": "0.99.0",
                                                    "state": "migrating_v2",
                                                    "x_future_machine": 42
                                                }
                                            ]
                                        }
                                    }),
                                    "doc.get" => json!({
                                        "jsonrpc": "2.0",
                                        "id": id,
                                        "error": { "code": -32000, "message": "not found", "data": { "kind": "not_found" } }
                                    }),
                                    "events.subscribe" => {
                                        ch_alloc += 1;
                                        let ch = ch_alloc;
                                        event_channel = Some(ch);
                                        let terms = state.terminals.lock().unwrap().clone();
                                        let seq = *state.seq.lock().unwrap();
                                        json!({
                                            "jsonrpc": "2.0",
                                            "id": id,
                                            "result": {
                                                "channel": ch,
                                                "seq": seq,
                                                "terminals": terms,
                                                "x_future_sub_flag": true
                                            }
                                        })
                                    }
                                    "terminal.send" => {
                                        let addr = params["terminal"].as_str().unwrap_or("").to_owned();
                                        let text = params["text"].as_str().unwrap_or("").to_owned();
                                        state.received_replies.lock().unwrap().push(text);
                                        state.set_terminal_status(&addr, "done", None, None);
                                        let seq = *state.seq.lock().unwrap();
                                        json!({
                                            "jsonrpc": "2.0",
                                            "id": id,
                                            "result": {
                                                "started": true,
                                                "status": "done",
                                                "turn": seq,
                                                "x_future_send_ack": 99
                                            }
                                        })
                                    }
                                    "terminal.keys" => {
                                        let addr = params["terminal"].as_str().unwrap_or("").to_owned();
                                        let keys = params["keys"].to_string();
                                        state.received_replies.lock().unwrap().push(keys);
                                        state.set_terminal_status(&addr, "done", None, None);
                                        let seq = *state.seq.lock().unwrap();
                                        json!({
                                            "jsonrpc": "2.0",
                                            "id": id,
                                            "result": {
                                                "status": "done",
                                                "turn": seq,
                                                "x_future_keys_ack": true
                                            }
                                        })
                                    }
                                    "terminal.interrupt" => {
                                        let addr = params["terminal"].as_str().unwrap_or("").to_owned();
                                        state.set_terminal_status(&addr, "idle", None, None);
                                        json!({
                                            "jsonrpc": "2.0",
                                            "id": id,
                                            "result": {
                                                "key": "esc",
                                                "outcome": "stopped",
                                                "x_future_latency_ns": 512
                                            }
                                        })
                                    }
                                    "terminal.attach" => {
                                        ch_alloc += 1;
                                        let ch = ch_alloc;
                                        let addr = params["terminal"].as_str().unwrap_or("");
                                        let observe = params["observe"].as_bool().unwrap_or(false);
                                        let found = state
                                            .terminals
                                            .lock()
                                            .unwrap()
                                            .iter()
                                            .find(|t| t["address"] == addr)
                                            .cloned();
                                        if let Some(t) = found {
                                            if observe {
                                                attach_channel = Some(ch);
                                            }
                                            let reply_json = json!({
                                                "jsonrpc": "2.0",
                                                "id": id,
                                                "result": {
                                                    "channel": ch,
                                                    "terminal": t,
                                                    "resize_notifications": true,
                                                    "size_control": true,
                                                    "automatic_input": false,
                                                    "x_future_encoding": "zstd2"
                                                }
                                            });
                                            let frame = encode_core_frame(
                                                CONTROL_CHANNEL,
                                                FRAME_DATA,
                                                &serde_json::to_vec(&reply_json).unwrap(),
                                            );
                                            if stream.write_all(&frame).await.is_err() {
                                                break;
                                            }
                                            if observe {
                                                let banner = encode_core_frame(
                                                    ch,
                                                    FRAME_DATA,
                                                    b"NEWER_CORE_READY\r\n",
                                                );
                                                if stream.write_all(&banner).await.is_err() {
                                                    break;
                                                }
                                            }
                                            continue;
                                        }
                                        json!({
                                            "jsonrpc": "2.0",
                                            "id": id,
                                            "error": { "code": -32000, "message": "not found", "data": { "kind": "not_found" } }
                                        })
                                    }
                                    _ => json!({
                                        "jsonrpc": "2.0",
                                        "id": id,
                                        "error": { "code": -32601, "message": "unknown method", "data": { "kind": "unknown_future_err" } }
                                    }),
                                };
                                let frame = encode_core_frame(
                                    CONTROL_CHANNEL,
                                    FRAME_DATA,
                                    &serde_json::to_vec(&reply).unwrap(),
                                );
                                if stream.write_all(&frame).await.is_err() {
                                    break;
                                }
                            } else if kind == FRAME_DATA {
                                state.received_attach_input.lock().unwrap().extend_from_slice(&payload);
                                if let Some(obs_ch) = attach_channel {
                                    let mut echoed = b"ECHO:".to_vec();
                                    echoed.extend_from_slice(&payload);
                                    let frame = encode_core_frame(obs_ch, FRAME_DATA, &echoed);
                                    let _ = stream.write_all(&frame).await;
                                }
                            } else if kind == FRAME_CREDIT || kind == FRAME_CLOSE {
                                // Accepted cleanly.
                            }
                        }
                        ev = events_rx.recv() => {
                            if let (Ok(notif), Some(ch)) = (ev, event_channel) {
                                let mut payload = serde_json::to_vec(&notif).unwrap();
                                payload.push(b'\n');
                                let frame = encode_core_frame(ch, FRAME_DATA, &payload);
                                if stream.write_all(&frame).await.is_err() {
                                    break;
                                }
                            }
                        }
                    }
                }
            });
        }
    })
}

struct RunningCliDaemon {
    child: Child,
}

impl RunningCliDaemon {
    fn start(state_dir: &Path, hc_socket: &Path) -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_sigo"))
            .args(["daemon", "run", "--json"])
            .env("SIGO_STATE_DIR", state_dir)
            .env("HC_SOCKET", hc_socket)
            .env("SIGO_PORT", "0")
            .env("NO_COLOR", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("spawn sigo daemon run");

        let stdout = child.stdout.take().expect("daemon stdout");
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        reader.read_line(&mut line).expect("read daemon_ready line");
        let parsed: Value = serde_json::from_str(&line)
            .unwrap_or_else(|err| panic!("invalid daemon_ready JSON `{line}`: {err}"));
        assert_eq!(parsed["type"], "daemon_ready");
        Self { child }
    }

    fn stop(mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn run_sigo(
    state_dir: &Path,
    hc_socket: &Path,
    args: &[&str],
    extra_env: &[(&str, &str)],
) -> (i32, String, String) {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_sigo"));
    cmd.args(args)
        .env("PATH", crate::path_with_fake_opener())
        .env("SIGO_STATE_DIR", state_dir)
        .env("HC_SOCKET", hc_socket)
        .env("SIGO_SERVICE_ORIGIN", "http://127.0.0.1:1")
        .env_remove("SIGO_TOKEN");
    for (k, v) in extra_env {
        cmd.env(k, v);
    }
    let out = cmd.output().expect("run sigo");
    (
        out.status.code().unwrap_or(-1),
        String::from_utf8_lossy(&out.stdout).into_owned(),
        String::from_utf8_lossy(&out.stderr).into_owned(),
    )
}

fn temp_root(prefix: &str) -> PathBuf {
    let dir = PathBuf::from("/tmp").join(format!(
        "{prefix}-{}",
        &Uuid::new_v4().simple().to_string()[..8]
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn make_future_terminal(
    address: &str,
    title: &str,
    term_state: &str,
    status_state: &str,
    kind: Option<&str>,
    msg: Option<&str>,
    status_ms: u64,
) -> Value {
    json!({
        "address": address,
        "argv": ["claude"],
        "cols": 100,
        "rows": 30,
        "created_ms": 1_700_000_000_000u64,
        "cwd": "/tmp/project",
        "foreground": {
            "argv": ["claude"],
            "cwd": "/tmp/project",
            "name": "claude",
            "pid": 4242,
            "x_future_fg": "ignored"
        },
        "labels": {},
        "name": title,
        "reported": true,
        "screen": "reconstructed_v2",
        "state": term_state,
        "status": {
            "state": status_state,
            "app": "claude-code",
            "kind": kind,
            "msg": msg,
            "title": title,
            "x_future_status_score": 0.99
        },
        "status_ms": status_ms,
        "title": title,
        "turn": 1,
        "x_future_terminal_flag": true,
        "x_future_nested": { "items": [1, 2, 3] }
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn no_color_and_cjk_emoji_alignment_blackbox() {
    let root = temp_root("sigo-nocolor");
    let state_dir = root.join("state");
    let sock_path = root.join("core.sock");

    let mock_state = MockNewerCoreState::new(vec![
        make_future_terminal(
            "t1",
            "审阅 🚀 构建",
            "live",
            "blocked",
            Some("question"),
            Some("继续吗？"),
            1_700_000_003_000,
        ),
        make_future_terminal(
            "t2",
            "alpha",
            "live",
            "working",
            None,
            None,
            1_700_000_002_000,
        ),
        make_future_terminal(
            "t3",
            "测试 ✅",
            "live",
            "done",
            None,
            None,
            1_700_000_001_000,
        ),
    ]);
    let server_handle = spawn_mock_newer_core(&sock_path, mock_state);
    let daemon = RunningCliDaemon::start(&state_dir, &sock_path);

    // Wait briefly until agent projection is live.
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let (code, stdout, _) = run_sigo(
            &state_dir,
            &sock_path,
            &["agent", "list", "--json"],
            &[("NO_COLOR", "1")],
        );
        if code == 0 && stdout.contains("审阅 🚀 构建") {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "timed out waiting for agents: {stdout}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    // 1. `sigo agent list` with NO_COLOR=1: zero ANSI escapes + exact Unicode column alignment.
    let (code, stdout, stderr) = run_sigo(
        &state_dir,
        &sock_path,
        &["agent", "list"],
        &[("NO_COLOR", "1")],
    );
    assert_eq!(code, 0, "stderr={stderr}");
    assert!(
        !stdout.contains('\x1b'),
        "NO_COLOR stdout must not contain ANSI escapes: {stdout:?}"
    );
    assert!(
        !stderr.contains('\x1b'),
        "NO_COLOR stderr must not contain ANSI escapes: {stderr:?}"
    );

    let lines: Vec<&str> = stdout.lines().collect();
    assert_eq!(lines.len(), 3, "expected 3 agent rows, got:\n{stdout}");

    let state_cols: Vec<usize> = lines
        .iter()
        .map(|line| {
            let marker = ["Needs you", "In progress", "Done"]
                .into_iter()
                .find(|m| line.contains(m))
                .unwrap_or_else(|| panic!("missing canonical state in line: {line}"));
            let idx = line.find(marker).unwrap();
            display_width(&line[..idx])
        })
        .collect();
    assert_eq!(
        state_cols[0], state_cols[1],
        "CJK/Emoji and ASCII state columns misaligned:\n{stdout}"
    );
    assert_eq!(
        state_cols[1], state_cols[2],
        "ASCII and CJK+Emoji state columns misaligned:\n{stdout}"
    );

    let selector_cols: Vec<usize> = lines
        .iter()
        .map(|line| {
            let colon = line
                .find(":core-future-1/")
                .unwrap_or_else(|| panic!("missing selector in line: {line}"));
            let idx = line[..colon].rfind(' ').map_or(0, |sp| sp + 1);
            display_width(&line[..idx])
        })
        .collect();
    assert_eq!(
        selector_cols[0], selector_cols[1],
        "selector columns misaligned:\n{stdout}"
    );
    assert_eq!(
        selector_cols[1], selector_cols[2],
        "selector columns misaligned:\n{stdout}"
    );

    // 2. `sigo inbox` with NO_COLOR=1 shows only `Needs you` row with zero ANSI escapes.
    let (code, inbox_out, inbox_err) =
        run_sigo(&state_dir, &sock_path, &["inbox"], &[("NO_COLOR", "1")]);
    assert_eq!(code, 0, "stderr={inbox_err}");
    assert!(!inbox_out.contains('\x1b'));
    assert!(!inbox_err.contains('\x1b'));
    assert!(inbox_out.contains("审阅 🚀 构建"));
    assert!(inbox_out.contains("Needs you"));
    assert!(!inbox_out.contains("alpha"));

    // 3. Error path with NO_COLOR=1 emits zero ANSI escapes.
    let (err_code, err_out, err_stderr) = run_sigo(
        &state_dir,
        &sock_path,
        &["agent", "view", "does-not-exist"],
        &[("NO_COLOR", "1")],
    );
    assert_ne!(err_code, 0);
    assert!(!err_out.contains('\x1b'));
    assert!(!err_stderr.contains('\x1b'));

    daemon.stop();
    server_handle.abort();
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn newer_core_unknown_enums_and_fields_pass_cli_agent_and_terminal_attach() {
    let root = temp_root("sigo-futurecore");
    let state_dir = root.join("state");
    let sock_path = root.join("core.sock");

    let mock_state = MockNewerCoreState::new(vec![
        // Known live agent with unknown `screen`, unknown `status.kind`, and unknown JSON fields.
        make_future_terminal(
            "t1",
            "未来代理",
            "live",
            "blocked",
            Some("biometric_v2"),
            Some("确认吗？"),
            1_700_000_005_000,
        ),
        // Live terminal with unknown `status.state` (`planning_v3`) must not crash projection.
        make_future_terminal(
            "t2",
            "FuturePlanner",
            "live",
            "planning_v3",
            None,
            None,
            1_700_000_004_000,
        ),
        // Terminal with unknown `TerminalState` (`hibernating_v2`) must not crash catalog or projection.
        make_future_terminal(
            "t3",
            "HibernatedTerm",
            "hibernating_v2",
            "idle",
            None,
            None,
            1_700_000_003_000,
        ),
    ]);
    let server_handle = spawn_mock_newer_core(&sock_path, mock_state.clone());
    let daemon = RunningCliDaemon::start(&state_dir, &sock_path);

    // Emit unknown event types & unknown notification methods while daemon is subscribed.
    let deadline = Instant::now() + Duration::from_secs(5);
    let selector = loop {
        let (code, stdout, _) = run_sigo(&state_dir, &sock_path, &["agent", "list", "--json"], &[]);
        if code == 0
            && let Ok(v) = serde_json::from_str::<Value>(&stdout)
            && let Some(arr) = v["agents"].as_array()
            && !arr.is_empty()
        {
            assert_eq!(v["schemaVersion"], 1);
            assert_eq!(v["type"], "agent_list");
            assert_eq!(arr[0]["name"], "未来代理");
            assert_eq!(arr[0]["state"], "Needs you");
            break arr[0]["selector"].as_str().unwrap().to_owned();
        }
        assert!(
            Instant::now() < deadline,
            "timed out waiting for agent list: {stdout}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    };

    mock_state.emit_unknown_events("t1");
    tokio::time::sleep(Duration::from_millis(80)).await;

    // 1. `sigo status` shows `Needs you (1)` and the agent name.
    let (code, status_out, status_err) =
        run_sigo(&state_dir, &sock_path, &["status"], &[("NO_COLOR", "1")]);
    assert_eq!(code, 0, "stderr={status_err}");
    assert!(
        status_out.contains("Needs you (1)"),
        "status should show Needs you: {status_out}"
    );
    assert!(
        status_out.contains("未来代理"),
        "status should list blocked agent: {status_out}"
    );

    // 2. `sigo inbox --json` + `sigo agent view --json`
    let (code, inbox_json, _) = run_sigo(&state_dir, &sock_path, &["inbox", "--json"], &[]);
    assert_eq!(code, 0);
    let inbox_val: Value = serde_json::from_str(&inbox_json).unwrap();
    assert_eq!(inbox_val["schemaVersion"], 1);
    assert_eq!(inbox_val["type"], "inbox");
    assert_eq!(inbox_val["agents"][0]["name"], "未来代理");

    let (code, view_json, _) = run_sigo(
        &state_dir,
        &sock_path,
        &["agent", "view", &selector, "--json"],
        &[],
    );
    assert_eq!(code, 0);
    let view_val: Value = serde_json::from_str(&view_json).unwrap();
    assert_eq!(view_val["type"], "agent_view");
    assert_eq!(view_val["agent"]["state"], "Needs you");
    assert_eq!(view_val["agent"]["message"], "确认吗？");

    // 3. `sigo agent reply` + `sigo agent wait --until done`
    let (code, reply_json, reply_err) = run_sigo(
        &state_dir,
        &sock_path,
        &["agent", "reply", &selector, "approved", "--json"],
        &[],
    );
    assert_eq!(code, 0, "reply stderr={reply_err}, out={reply_json}");
    let reply_val: Value = serde_json::from_str(&reply_json).unwrap();
    assert_eq!(reply_val["type"], "agent_reply");
    assert_eq!(
        mock_state.received_replies.lock().unwrap().as_slice(),
        &["approved"]
    );

    let (code, wait_json, wait_err) = run_sigo(
        &state_dir,
        &sock_path,
        &[
            "agent",
            "wait",
            &selector,
            "--until",
            "done",
            "--timeout",
            "5",
            "--json",
        ],
        &[],
    );
    assert_eq!(code, 0, "wait stderr={wait_err}, out={wait_json}");
    let wait_val: Value = serde_json::from_str(wait_json.trim()).unwrap();
    assert_eq!(wait_val["schemaVersion"], 1);
    assert_eq!(wait_val["type"], "agent_wait");
    assert_eq!(wait_val["state"], "Done");

    // 4. Transition back to working and run `sigo agent stop --yes`.
    mock_state.set_terminal_status("t1", "working", None, None);
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        let (_, out, _) = run_sigo(
            &state_dir,
            &sock_path,
            &["agent", "view", &selector, "--json"],
            &[],
        );
        if out.contains("In progress") {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "agent did not transition to working: {out}"
        );
        tokio::time::sleep(Duration::from_millis(40)).await;
    }

    let (code, stop_json, stop_err) = run_sigo(
        &state_dir,
        &sock_path,
        &["agent", "stop", &selector, "--yes", "--json"],
        &[],
    );
    assert_eq!(code, 0, "stop stderr={stop_err}, out={stop_json}");
    let stop_val: Value = serde_json::from_str(&stop_json).unwrap();
    assert_eq!(stop_val["type"], "agent_stop");

    // 5. `sigo terminal attach` against the SAME newer core with unknown enums & fields!
    let pty_script =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../tooling/tests/cli-attach-pty.py");
    let mut attach_child = Command::new("python3")
        .arg(&pty_script)
        .arg(env!("CARGO_BIN_EXE_sigo"))
        .args(["terminal", "attach", &selector])
        .env("SIGO_STATE_DIR", &state_dir)
        .env("HC_SOCKET", &sock_path)
        .env("NO_COLOR", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn cli-attach-pty.py");

    let mut stdin = attach_child.stdin.take().unwrap();
    let mut shown = tokio::process::ChildStdout::from_std(attach_child.stdout.take().unwrap())
        .expect("read attach output");
    let mut attach_stdout = Vec::new();
    // Each step waits for what the one before it shows; the asserts below say what is missing.
    read_until_shown(&mut shown, &mut attach_stdout, "NEWER_CORE_READY").await;
    writeln!(stdin, "input 70696e67").unwrap(); // hex("ping")
    stdin.flush().unwrap();
    read_until_shown(&mut shown, &mut attach_stdout, "ECHO:ping").await;
    writeln!(stdin, "stop").unwrap();
    stdin.flush().unwrap();
    drop(stdin);
    shown.read_to_end(&mut attach_stdout).await.unwrap();

    let output = attach_child.wait_with_output().expect("wait attach");
    let attach_stdout = String::from_utf8_lossy(&attach_stdout);
    let attach_stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        attach_stdout.contains("NEWER_CORE_READY"),
        "expected banner from newer core attach; stdout={attach_stdout:?}, stderr={attach_stderr:?}"
    );
    assert!(
        attach_stdout.contains("ECHO:ping"),
        "expected echoed input from newer core attach; stdout={attach_stdout:?}, stderr={attach_stderr:?}"
    );

    daemon.stop();
    server_handle.abort();
    let _ = fs::remove_dir_all(&root);
}

/// Reads into `shown` until it has `text`, the output ends, or 20 seconds have passed.
async fn read_until_shown(
    output: &mut tokio::process::ChildStdout,
    shown: &mut Vec<u8>,
    text: &str,
) {
    let _ = tokio::time::timeout(Duration::from_secs(20), async {
        while !String::from_utf8_lossy(shown).contains(text) {
            if output.read_buf(shown).await.unwrap() == 0 {
                break;
            }
        }
    })
    .await;
}

const REAL_HC_AGENT_PROBE: &str = r"
import base64, os, sys, tty
def encoded(value): return base64.b64encode(value.encode()).decode()
def report(fields): print('\x1b]7501;' + fields + '\x1b\\', end='', flush=True)
title, receipt = sys.argv[1:]
tty.setraw(sys.stdin.fileno())
report('state=working:app=claude-code:title=' + encoded(title))
line = b''
while True:
    char = os.read(sys.stdin.fileno(), 1)
    if not char: break
    if char == b'\x1b':
        report('state=idle:app=claude-code:title=' + encoded(title))
        continue
    if char not in (b'\r', b'\n'):
        line += char
        continue
    message = line.decode()
    line = b''
    if message == 'request':
        report('state=blocked:app=claude-code:kind=question:title=' + encoded(title) + ':msg=' + encoded('继续吗？'))
    elif message == 'start':
        report('state=working:app=claude-code:title=' + encoded(title))
    elif message:
        with open(receipt, 'a') as file: file.write(message + '\n')
        report('state=done:app=claude-code:title=' + encoded(title))
";

fn find_hc_binary() -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("SIGO_TEST_HC")
        && !explicit.is_empty()
    {
        return Some(PathBuf::from(explicit));
    }
    let out = Command::new("which").arg("hc").output().ok()?;
    if !out.status.success() {
        return None;
    }
    let path = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    (!path.is_empty()).then(|| PathBuf::from(path))
}

#[test]
fn real_hc_agent_lifecycle_status_overview_and_cjk_completion() {
    let Some(hc_bin) = find_hc_binary() else {
        eprintln!("skipping real_hc test: hc binary not found");
        return;
    };

    let root = temp_root("sigo-realhc");
    let core_dir = root.join("core");
    fs::create_dir_all(&core_dir).unwrap();
    let hc_socket = core_dir.join("hc.sock");
    let state_dir = root.join("state");
    let receipt = root.join("receipt.txt");

    let run_hc = |args: &[&str]| -> String {
        let out = Command::new(&hc_bin)
            .args(args)
            .env("HOME", &core_dir)
            .env("HC_SOCKET", &hc_socket)
            .env("XDG_RUNTIME_DIR", &core_dir)
            .env("XDG_CONFIG_HOME", &core_dir)
            .env("XDG_STATE_HOME", &core_dir)
            .env("XDG_DATA_HOME", &core_dir)
            .env("XDG_CACHE_HOME", &core_dir)
            .output()
            .expect("run hc");
        assert!(
            out.status.success(),
            "hc {:?} failed: stdout={}, stderr={}",
            args,
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).into_owned()
    };

    run_hc(&["server", "start"]);

    let title = "审阅; $(false) / Codex.v2";
    let launched: Value = serde_json::from_str(&run_hc(&[
        "run",
        "--bg",
        "--no-parent",
        "--no-notify",
        "python3",
        "-u",
        "-c",
        REAL_HC_AGENT_PROBE,
        title,
        receipt.to_str().unwrap(),
    ]))
    .expect("parse hc run JSON");
    let address = launched["address"].as_str().unwrap().to_owned();

    let daemon = RunningCliDaemon::start(&state_dir, &hc_socket);

    // Wait for `working` state to project.
    let deadline = Instant::now() + Duration::from_secs(8);
    let selector = loop {
        let (code, stdout, _) = run_sigo(&state_dir, &hc_socket, &["agent", "list", "--json"], &[]);
        if code == 0
            && let Ok(v) = serde_json::from_str::<Value>(&stdout)
            && let Some(arr) = v["agents"].as_array()
            && arr.first().and_then(|a| a["state"].as_str()) == Some("In progress")
        {
            break arr[0]["selector"].as_str().unwrap().to_owned();
        }
        assert!(
            Instant::now() < deadline,
            "timed out waiting for working agent: {stdout}"
        );
        std::thread::sleep(Duration::from_millis(80));
    };

    // Transition to `blocked` (`Needs you`).
    run_hc(&["send", &address, "request"]);
    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        let (code, stdout, _) = run_sigo(&state_dir, &hc_socket, &["inbox", "--json"], &[]);
        if code == 0 && stdout.contains("Needs you") && stdout.contains(title) {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "timed out waiting for Needs you inbox: {stdout}"
        );
        std::thread::sleep(Duration::from_millis(80));
    }

    // Verify `sigo status` shows Needs you agent.
    let (code, status_text, _) =
        run_sigo(&state_dir, &hc_socket, &["status"], &[("NO_COLOR", "1")]);
    assert_eq!(code, 0);
    assert!(
        status_text.contains("Needs you (1)"),
        "status={status_text}"
    );
    assert!(status_text.contains(title), "status={status_text}");

    // Wait for coalesced local-agents.json cache & verify CJK completion + online overview.
    let deadline = Instant::now() + Duration::from_secs(5);
    let online_overview: Value = loop {
        let (code, out, _) = run_sigo(&state_dir, &hc_socket, &["--json"], &[]);
        if code == 0
            && let Ok(v) = serde_json::from_str::<Value>(&out)
            && v["needsYou"] == json!([title])
        {
            break v;
        }
        assert!(
            Instant::now() < deadline,
            "overview did not populate needsYou: {out}"
        );
        std::thread::sleep(Duration::from_millis(80));
    };
    let (comp_code, comp_out, _) = run_sigo(
        &state_dir,
        &hc_socket,
        &["__complete", "bash", "agent", "view", "审"],
        &[],
    );
    assert_eq!(comp_code, 0);
    assert_eq!(comp_out, "审阅; $(false) %2F Codex%2Ev2\n");

    // Reply + wait until done!
    let (code, reply_out, reply_err) = run_sigo(
        &state_dir,
        &hc_socket,
        &["agent", "reply", &selector, "approved", "--json"],
        &[],
    );
    assert_eq!(code, 0, "reply err={reply_err}, out={reply_out}");
    let (code, wait_out, wait_err) = run_sigo(
        &state_dir,
        &hc_socket,
        &[
            "agent",
            "wait",
            &selector,
            "--until",
            "done",
            "--timeout",
            "5",
            "--json",
        ],
        &[],
    );
    assert_eq!(code, 0, "wait err={wait_err}, out={wait_out}");
    assert!(wait_out.contains("\"type\":\"agent_wait\""));
    assert_eq!(fs::read_to_string(&receipt).unwrap(), "approved\n");

    // Restart turn and verify `sigo agent stop --yes`.
    run_hc(&["send", &address, "start"]);
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let (_, out, _) = run_sigo(
            &state_dir,
            &hc_socket,
            &["agent", "view", &selector, "--json"],
            &[],
        );
        if out.contains("In progress") {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "did not re-enter In progress: {out}"
        );
        std::thread::sleep(Duration::from_millis(60));
    }
    let (code, stop_out, stop_err) = run_sigo(
        &state_dir,
        &hc_socket,
        &["agent", "stop", &selector, "--yes", "--json"],
        &[],
    );
    assert_eq!(code, 0, "stop err={stop_err}, out={stop_out}");
    assert!(stop_out.contains("\"type\":\"agent_stop\""));

    // Stop daemon and verify offline bare `sigo` overview retains cached timestamp.
    daemon.stop();
    let (code, offline_json, _) = run_sigo(&state_dir, &hc_socket, &["--json"], &[]);
    assert_eq!(code, 0);
    let offline_val: Value = serde_json::from_str(&offline_json).unwrap();
    assert!(offline_val["cacheUpdatedAt"].is_string());
    assert!(offline_val["cacheAgeMs"].is_u64());
    assert!(online_overview["cacheUpdatedAt"].is_string());

    let _ = Command::new(&hc_bin)
        .args(["server", "stop"])
        .env("HOME", &core_dir)
        .env("HC_SOCKET", &hc_socket)
        .output();
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn herdr_pinned_and_seen_labels_reflect_in_agent_list_and_inbox_bidirectionally_against_real_hc() {
    let Some(hc_bin) = find_hc_binary() else {
        eprintln!("skipping real-hc label CLI blackbox test: hc not found");
        return;
    };

    let root = temp_root("sigo-cli-labels");
    let state_dir = root.join("state");
    let core_dir = root.join("core");
    fs::create_dir_all(&core_dir).unwrap();
    let hc_socket = core_dir.join("hc.sock");
    let receipt_a = root.join("receipt-a.txt");
    let receipt_b = root.join("receipt-b.txt");

    let run_hc = |args: &[&str]| -> String {
        let out = Command::new(&hc_bin)
            .args(args)
            .env("HOME", &core_dir)
            .env("HC_SOCKET", &hc_socket)
            .env("XDG_RUNTIME_DIR", &core_dir)
            .env("XDG_CONFIG_HOME", &core_dir)
            .env("XDG_STATE_HOME", &core_dir)
            .env("XDG_DATA_HOME", &core_dir)
            .env("XDG_CACHE_HOME", &core_dir)
            .output()
            .expect("spawn hc");
        assert!(
            out.status.success(),
            "hc {:?} failed: stdout={}, stderr={}",
            args,
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).into_owned()
    };

    let run_sigo_stdin = |args: &[&str], stdin_body: &str| -> (i32, String, String) {
        let mut child = Command::new(env!("CARGO_BIN_EXE_sigo"))
            .args(args)
            .env("SIGO_STATE_DIR", &state_dir)
            .env("HC_SOCKET", &hc_socket)
            .env("SIGO_SERVICE_ORIGIN", "http://127.0.0.1:1")
            .env("NO_COLOR", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("spawn sigo with stdin");
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(stdin_body.as_bytes()).unwrap();
        }
        let out = child.wait_with_output().expect("wait sigo");
        (
            out.status.code().unwrap_or(-1),
            String::from_utf8_lossy(&out.stdout).into_owned(),
            String::from_utf8_lossy(&out.stderr).into_owned(),
        )
    };

    run_hc(&["server", "start"]);

    let launch = |title: &str, receipt: &Path| -> String {
        let out = run_hc(&[
            "run",
            "--bg",
            "--no-parent",
            "--no-notify",
            "python3",
            "-u",
            "-c",
            REAL_HC_AGENT_PROBE,
            title,
            receipt.to_str().unwrap(),
        ]);
        serde_json::from_str::<Value>(&out).unwrap()["address"]
            .as_str()
            .unwrap()
            .to_owned()
    };

    let alpha = launch("alpha-done", &receipt_a);
    let beta = launch("beta-ask", &receipt_b);

    let daemon = RunningCliDaemon::start(&state_dir, &hc_socket);

    // Move alpha to Done (turn >= 1) and beta to Needs you.
    run_hc(&["send", &alpha, "finish"]);
    run_hc(&["send", &beta, "request"]);

    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let (code, out, _) = run_sigo(&state_dir, &hc_socket, &["agent", "list", "--json"], &[]);
        if code == 0
            && let Ok(v) = serde_json::from_str::<Value>(&out)
            && let Some(arr) = v["agents"].as_array()
            && arr
                .iter()
                .any(|a| a["name"] == "alpha-done" && a["state"] == "Done")
            && arr
                .iter()
                .any(|a| a["name"] == "beta-ask" && a["state"] == "Needs you")
        {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "timed out waiting for alpha=Done & beta=Needs you: {out}"
        );
        std::thread::sleep(Duration::from_millis(60));
    }

    // 1. External `hc label` sets `herdr.pinned=1` and `herdr.seen=<turn>` on alpha.
    //    Both `sigo agent list` and `sigo inbox` must immediately reflect pinned=true (sorted first)
    //    and Done -> Idle!
    let alpha_turn =
        serde_json::from_str::<Value>(&run_hc(&["get", &alpha, "--json"])).unwrap()["turn"]
            .as_u64()
            .unwrap();
    assert!(alpha_turn >= 1);
    run_hc(&[
        "label",
        &alpha,
        "herdr.pinned=1",
        &format!("herdr.seen={alpha_turn}"),
    ]);

    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        let (code, list_out, _) =
            run_sigo(&state_dir, &hc_socket, &["agent", "list", "--json"], &[]);
        let (inbox_code, inbox_out, _) =
            run_sigo(&state_dir, &hc_socket, &["inbox", "--json"], &[]);
        if code == 0
            && inbox_code == 0
            && let (Ok(lv), Ok(iv)) = (
                serde_json::from_str::<Value>(&list_out),
                serde_json::from_str::<Value>(&inbox_out),
            )
            && lv["agents"][0]["name"] == "alpha-done"
            && lv["agents"][0]["state"] == "Idle"
            && lv["agents"][0]["pinned"] == true
            && iv["agents"][0]["name"] == "alpha-done"
            && iv["agents"][0]["state"] == "Idle"
            && iv["agents"][0]["pinned"] == true
        {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "sigo agent list / inbox did not reflect hc herdr.pinned+herdr.seen: list={list_out} inbox={inbox_out}"
        );
        std::thread::sleep(Duration::from_millis(60));
    }

    let (code, human_list, _) = run_sigo(
        &state_dir,
        &hc_socket,
        &["agent", "list"],
        &[("NO_COLOR", "1")],
    );
    assert_eq!(code, 0);
    assert!(human_list.contains("pinned"), "human list={human_list}");
    assert!(human_list.contains("Idle"), "human list={human_list}");

    // 2. Sigo writes `MarkInbox(UNREAD)` and `MarkInbox(UNPIN)` via `sigo api` -> visible to `hc get`
    //    and reflected in `sigo agent list` (Idle -> Done, pinned -> false) & `sigo inbox` (unpinned
    //    Done leaves inbox, only beta-ask remains).
    let (get_code, get_inbox_out, get_inbox_err) = run_sigo_stdin(
        &["api", "sigo.terminals.v1.InboxService/GetInbox", "--json"],
        "{}",
    );
    assert_eq!(get_code, 0, "err={get_inbox_err} out={get_inbox_out}");
    let inbox_payload = serde_json::from_str::<Value>(&get_inbox_out).unwrap();
    let alpha_entry = inbox_payload["result"]["inbox"]["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["reference"]["terminalId"] == alpha)
        .expect("alpha entry in GetInbox")
        .clone();

    let mark_body = |action: &str| {
        json!({
            "action": action,
            "entry": {
                "reference": alpha_entry["reference"],
                "hasCreatedAt": alpha_entry["hasCreatedAt"],
                "createdAt": alpha_entry["createdAt"],
                "turn": alpha_entry["turn"],
                "state": alpha_entry["state"],
                "hasSince": alpha_entry["hasSince"],
                "since": alpha_entry["since"],
            }
        })
        .to_string()
    };

    let (unread_code, unread_out, unread_err) = run_sigo_stdin(
        &[
            "api",
            "sigo.terminals.v1.InboxService/MarkInbox",
            "--yes",
            "--json",
        ],
        &mark_body("INBOX_MARK_ACTION_UNREAD"),
    );
    assert_eq!(unread_code, 0, "err={unread_err} out={unread_out}");
    let (unpin_code, unpin_out, unpin_err) = run_sigo_stdin(
        &[
            "api",
            "sigo.terminals.v1.InboxService/MarkInbox",
            "--yes",
            "--json",
        ],
        &mark_body("INBOX_MARK_ACTION_UNPIN"),
    );
    assert_eq!(unpin_code, 0, "err={unpin_err} out={unpin_out}");

    // Verify `hc get` observes both Sigo writes!
    let hc_after = serde_json::from_str::<Value>(&run_hc(&["get", &alpha, "--json"])).unwrap();
    assert_eq!(
        hc_after["labels"]["herdr.seen"].as_str(),
        Some((alpha_turn - 1).to_string().as_str())
    );
    assert!(hc_after["labels"].get("herdr.pinned").is_none());

    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        let (code, list_out, _) =
            run_sigo(&state_dir, &hc_socket, &["agent", "list", "--json"], &[]);
        let (inbox_code, inbox_out, _) =
            run_sigo(&state_dir, &hc_socket, &["inbox", "--json"], &[]);
        if code == 0
            && inbox_code == 0
            && let (Ok(lv), Ok(iv)) = (
                serde_json::from_str::<Value>(&list_out),
                serde_json::from_str::<Value>(&inbox_out),
            )
            && lv["agents"].as_array().is_some_and(|arr| {
                arr.iter().any(|a| {
                    a["name"] == "alpha-done" && a["state"] == "Done" && a["pinned"] == false
                })
            })
            && iv["agents"]
                .as_array()
                .is_some_and(|arr| arr.len() == 1 && arr[0]["name"] == "beta-ask")
        {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "sigo CLI did not reflect Sigo UNREAD+UNPIN writes: list={list_out} inbox={inbox_out}"
        );
        std::thread::sleep(Duration::from_millis(60));
    }

    // 3. Sigo writes `PIN` + `READ` -> `hc get` sees `herdr.pinned=1` and `herdr.seen=<turn>`.
    let (pin_code, pin_out, pin_err) = run_sigo_stdin(
        &[
            "api",
            "sigo.terminals.v1.InboxService/MarkInbox",
            "--yes",
            "--json",
        ],
        &mark_body("INBOX_MARK_ACTION_PIN"),
    );
    assert_eq!(pin_code, 0, "err={pin_err} out={pin_out}");
    let (read_code, read_out, read_err) = run_sigo_stdin(
        &[
            "api",
            "sigo.terminals.v1.InboxService/MarkInbox",
            "--yes",
            "--json",
        ],
        &mark_body("INBOX_MARK_ACTION_READ"),
    );
    assert_eq!(read_code, 0, "err={read_err} out={read_out}");
    let hc_repinned = serde_json::from_str::<Value>(&run_hc(&["get", &alpha, "--json"])).unwrap();
    assert_eq!(hc_repinned["labels"]["herdr.pinned"].as_str(), Some("1"));
    assert_eq!(
        hc_repinned["labels"]["herdr.seen"].as_str(),
        Some(alpha_turn.to_string().as_str())
    );

    // 4. Killing the pinned terminal excludes it from `sigo agent list` and `sigo inbox`
    //    (finished terminals ignore `herdr.pinned`).
    run_hc(&["kill", &alpha]);
    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        let (code, list_out, _) =
            run_sigo(&state_dir, &hc_socket, &["agent", "list", "--json"], &[]);
        let (inbox_code, inbox_out, _) =
            run_sigo(&state_dir, &hc_socket, &["inbox", "--json"], &[]);
        if code == 0
            && inbox_code == 0
            && !list_out.contains("alpha-done")
            && !inbox_out.contains("alpha-done")
        {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "finished pinned terminal still appeared: list={list_out} inbox={inbox_out}"
        );
        std::thread::sleep(Duration::from_millis(60));
    }

    daemon.stop();
    let _ = Command::new(&hc_bin)
        .args(["server", "stop"])
        .env("HOME", &core_dir)
        .env("HC_SOCKET", &hc_socket)
        .output();
    let _ = fs::remove_dir_all(&root);
}
