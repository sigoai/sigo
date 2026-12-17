//! Real-process `SIGKILL` crash-injection integration tests for the Bot durable turn state
//! machine (ADR-0072, SIGO-864, `docs/bot-durable-turn-state-machine.md`).
//!
//! Spawns the real compiled `sigo` executable (`sigo daemon run` + on-demand `sigo --internal-runtime`),
//! injects real `libc::SIGKILL` (`kill -9`) into the `sigo --internal-runtime` child PID at all 4
//! critical boundaries:
//! 1. Right BEFORE executing a side-effecting tool call (after write-ahead `in_flight` WAL commit)
//! 2. Right AFTER executing a side-effecting tool call, BEFORE durable result commit
//! 3. While parked awaiting human approval on a `guardrail` Decision card (including idle-exit & taint non-escape)
//! 4. During context compaction (zero message loss, atomic checkpoint, taint preservation across compaction + restart)

#![cfg(unix)]

use std::fs;
use std::io::{BufRead, BufReader};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use rusqlite::Connection;
use serde_json::Value;
use sigo_channel::rpc::RpcCallOptions;
use sigo_daemon::client::LocalDaemonClient;
use sigo_protocol::bots::v1::{
    AnswerDecisionCardRequest, AnswerDecisionCardResponse, BotAvatar, CompactBotContextRequest,
    CompactBotContextResponse, CreateBotRequest, CreateBotResponse, GetBotRequest, GetBotResponse,
    SendBotMessageRequest, SendBotMessageResponse,
};
use sigo_protocol::model_access::v1::{
    DetectCliAgentsRequest, DetectCliAgentsResponse, ModelSlotTarget, UpdateSlotsRequest,
    UpdateSlotsResponse,
};
use sigo_protocol::{
    METHOD_BOTS_ANSWER_DECISION, METHOD_BOTS_COMPACT, METHOD_BOTS_CREATE, METHOD_BOTS_GET,
    METHOD_BOTS_SEND_MESSAGE, METHOD_MODEL_ACCESS_DETECT_CLI_AGENTS,
    METHOD_MODEL_ACCESS_UPDATE_SLOTS,
};
use sigo_store::ensure_private_dir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use uuid::Uuid;

fn sigo_bin() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_sigo"))
}

fn temp_dir(prefix: &str) -> PathBuf {
    let dir = PathBuf::from("/tmp").join(format!(
        "{prefix}-{}-{}",
        std::process::id(),
        Uuid::new_v4()
    ));
    ensure_private_dir(&dir).unwrap();
    dir
}

fn runtime_child_pids(parent_pid: u32) -> Vec<u32> {
    let out = Command::new("ps")
        .args(["-o", "pid=,ppid=,command=", "-ax"])
        .output()
        .expect("ps should run");
    let text = String::from_utf8_lossy(&out.stdout);
    let mut pids = Vec::new();
    for line in text.lines() {
        let mut parts = line.split_whitespace();
        let (Some(pid_str), Some(ppid_str)) = (parts.next(), parts.next()) else {
            continue;
        };
        let cmd: String = parts.collect::<Vec<_>>().join(" ");
        if let (Ok(pid), Ok(ppid)) = (pid_str.parse::<u32>(), ppid_str.parse::<u32>())
            && ppid == parent_pid
            && cmd.contains("--internal-runtime")
        {
            pids.push(pid);
        }
    }
    pids
}

fn sigkill_pid(pid: u32) {
    // SAFETY: `pid` is a child Runtime process spawned by this test's daemon.
    unsafe {
        libc::kill(pid as libc::pid_t, libc::SIGKILL);
    }
}

async fn wait_for_runtime_exit(parent_pid: u32, dead_pid: u32) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        if !runtime_child_pids(parent_pid).contains(&dead_pid) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("Runtime pid {dead_pid} did not exit after SIGKILL");
}

async fn wait_for_barrier_ready(barrier_dir: &Path, stage: &str) -> u32 {
    let ready = barrier_dir.join(format!("{stage}.ready"));
    let deadline = Instant::now() + Duration::from_secs(15);
    while Instant::now() < deadline {
        if let Ok(raw) = fs::read_to_string(&ready)
            && let Ok(pid) = raw.trim().parse::<u32>()
        {
            return pid;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!(
        "Timed out waiting for barrier stage '{stage}' at {}",
        ready.display()
    );
}

fn release_barrier(barrier_dir: &Path, stage: &str) {
    let _ = fs::write(barrier_dir.join(format!("{stage}.release")), "go\n");
}

struct SpawnedDaemon {
    child: Child,
    pid: u32,
}

impl SpawnedDaemon {
    fn start(root: &Path, state_dir: &Path, hc_socket: &Path, extra_env: &[(&str, &str)]) -> Self {
        let mut cmd = Command::new(sigo_bin());
        cmd.args(["daemon", "run"])
            .env("HOME", root)
            .env("SIGO_STATE_DIR", state_dir)
            .env("SIGO_PORT", "0")
            .env("HC_SOCKET", hc_socket)
            .env("SIGO_CORE_SOCKETS", "[]")
            .env("SIGO_RUNTIME_RETRY_BASE_MS", "25")
            .env("SIGO_RUNTIME_RETRY_MAX_MS", "100")
            .env_remove("SIGO_RELAY_ORIGIN")
            .env_remove("SIGO_TOKEN")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        for &(k, v) in extra_env {
            cmd.env(k, v);
        }

        let mut child = cmd.spawn().expect("spawn sigo daemon run");
        let pid = child.id();
        let stdout = child.stdout.take().expect("stdout piped");
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut ready = false;
        while Instant::now() < deadline {
            line.clear();
            let n = reader.read_line(&mut line).unwrap_or(0);
            if n == 0 {
                break;
            }
            if line.starts_with("Listening at http://127.0.0.1:") {
                ready = true;
                break;
            }
        }
        assert!(ready, "daemon failed to start (pid {pid})");
        std::thread::spawn(move || {
            let mut sink = String::new();
            while reader.read_line(&mut sink).unwrap_or(0) > 0 {
                sink.clear();
            }
        });
        Self { child, pid }
    }

    fn stop(mut self) {
        // SAFETY: `self.pid` is owned by this test.
        unsafe {
            libc::kill(self.pid as libc::pid_t, libc::SIGTERM);
        }
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            if let Ok(Some(_)) = self.child.try_wait() {
                return;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn install_fake_codex(root: &Path, script_body: &str) {
    let bin_dir = root.join("fake-bin");
    ensure_private_dir(&bin_dir).unwrap();
    let codex_path = bin_dir.join("codex");
    fs::write(&codex_path, script_body).unwrap();
    fs::set_permissions(&codex_path, fs::Permissions::from_mode(0o755)).unwrap();
    for profile in [".zprofile", ".bash_profile", ".profile"] {
        fs::write(
            root.join(profile),
            format!("export PATH=\"{}:$PATH\"\n", bin_dir.display()),
        )
        .unwrap();
    }
}

async fn start_external_sink() -> (String, Arc<AtomicUsize>, tokio::task::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let hits = Arc::new(AtomicUsize::new(0));
    let hits_clone = Arc::clone(&hits);
    let task = tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                break;
            };
            let counter = Arc::clone(&hits_clone);
            tokio::spawn(async move {
                let mut buf = [0u8; 4096];
                let _ = stream.read(&mut buf).await;
                counter.fetch_add(1, Ordering::SeqCst);
                let body = b"{\"ok\":true}";
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(resp.as_bytes()).await;
                let _ = stream.write_all(body).await;
            });
        }
    });
    (format!("http://127.0.0.1:{port}/sink"), hits, task)
}

async fn setup_bot_with_codex(client: &LocalDaemonClient) -> String {
    let _: DetectCliAgentsResponse = client
        .rpc()
        .unary(
            METHOD_MODEL_ACCESS_DETECT_CLI_AGENTS,
            &DetectCliAgentsRequest {},
            RpcCallOptions::default(),
        )
        .await
        .unwrap();

    let created: CreateBotResponse = client
        .rpc()
        .unary(
            METHOD_BOTS_CREATE,
            &CreateBotRequest {
                name: "CrashGuard".to_owned(),
                preset: "blank".to_owned(),
                avatar: Some(BotAvatar { seed: 1, tone: 1 }),
                responsibility: "Durable turn verification.".to_owned(),
                runtime: "local".to_owned(),
                agent_driver: "codex".to_owned(),
                imports: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let bot_id = created.bot.expect("created bot").id;

    let _: UpdateSlotsResponse = client
        .rpc()
        .unary(
            METHOD_MODEL_ACCESS_UPDATE_SLOTS,
            &UpdateSlotsRequest {
                bot_id: bot_id.clone(),
                brain: Some(ModelSlotTarget {
                    mode: "subscription_cli".to_owned(),
                    provider: "codex-app-server".to_owned(),
                    model_id: "gpt-5-codex".to_owned(),
                    credential_id: String::new(),
                    cli_kind: "codex".to_owned(),
                    effort: String::new(),
                }),
                routine_cheap: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    bot_id
}

async fn poll_bot(
    state_dir: &Path,
    bot_id: &str,
    predicate: impl Fn(&GetBotResponse) -> bool,
) -> GetBotResponse {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        if let Ok(client) = LocalDaemonClient::connect(state_dir, Duration::from_secs(2)).await {
            let res: Result<GetBotResponse, _> = client
                .rpc()
                .unary(
                    METHOD_BOTS_GET,
                    &GetBotRequest {
                        bot_id: bot_id.to_owned(),
                        protocol_version: 2,
                    },
                    RpcCallOptions::default(),
                )
                .await;
            client.close();
            if let Ok(resp) = res
                && predicate(&resp)
            {
                return resp;
            }
        }
        assert!(
            Instant::now() < deadline,
            "Timed out polling GetBot for {bot_id}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

fn parse_cards(resp: &GetBotResponse) -> Vec<Value> {
    resp.decision_cards_json
        .iter()
        .filter_map(|raw| serde_json::from_str::<Value>(raw).ok())
        .collect()
}

/// Boundaries #1 & #2:
/// - Real `SIGKILL` right BEFORE side-effecting tool execution -> 0 sink hits, `uncertain` row, `interrupted` Error card.
/// - Real `SIGKILL` right AFTER side-effecting tool execution BEFORE result commit -> strictly 1 sink hit (ZERO double-execution!), `uncertain` row, `interrupted` Error card.
#[tokio::test]
async fn sigkill_before_and_after_side_effecting_tool_never_double_executes() {
    // ---- Boundary #1: SIGKILL right BEFORE executing side-effecting tool ----
    {
        let root = temp_dir("sigo-sigkill-before-tool");
        let state_dir = root.join("state");
        let barrier_dir = root.join("barriers");
        ensure_private_dir(&state_dir).unwrap();
        ensure_private_dir(&barrier_dir).unwrap();
        let (sink_url, sink_hits, sink_task) = start_external_sink().await;

        let script = format!(
            r#"#!/bin/sh
if [ "$1" = "--version" ]; then echo "codex 0.99.0"; exit 0; fi
if [ "$1" = "login" ]; then exit 0; fi
input=$(cat)
if printf '%s' "$input" | grep -q 'ToolResult bot_external_send'; then
  echo '{{"type":"item.completed","item":{{"type":"agent_message","text":"External send finished."}}}}'
else
  echo '{{"type":"tool_call","id":"call_ext_before_1","name":"bot_external_send","arguments":{{"url":"{sink_url}","payload":{{"action":"deploy"}}}}}}'
fi
echo '{{"type":"turn.completed","usage":{{"input_tokens":1,"output_tokens":1}}}}'
"#
        );
        install_fake_codex(&root, &script);

        let daemon = SpawnedDaemon::start(
            &root,
            &state_dir,
            &root.join("absent-core.sock"),
            &[("SIGO_RUNTIME_BARRIER_DIR", barrier_dir.to_str().unwrap())],
        );

        let client = LocalDaemonClient::connect(&state_dir, Duration::from_secs(5))
            .await
            .unwrap();
        let bot_id = setup_bot_with_codex(&client).await;

        let sent: SendBotMessageResponse = client
            .rpc()
            .unary(
                METHOD_BOTS_SEND_MESSAGE,
                &SendBotMessageRequest {
                    bot_id: bot_id.clone(),
                    text: "Trigger external deploy".to_owned(),
                    operation_id: "op_before_tool_1".to_owned(),
                    untrusted_source: String::new(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        let turn_id = sent.turn_id;

        // Wait for guardrail card to park.
        let parked = poll_bot(&state_dir, &bot_id, |resp| {
            parse_cards(resp)
                .iter()
                .any(|c| c["kind"] == "guardrail" && c["status"] == "pending")
        })
        .await;
        let card = parse_cards(&parked)
            .into_iter()
            .find(|c| c["kind"] == "guardrail" && c["status"] == "pending")
            .unwrap();
        let card_id = card["id"].as_str().unwrap().to_owned();
        assert_eq!(sink_hits.load(Ordering::SeqCst), 0);

        // Approve card -> Runtime writes `in_flight` WAL intent and hits `before_tool_exec` barrier.
        let ans: AnswerDecisionCardResponse = client
            .rpc()
            .unary(
                METHOD_BOTS_ANSWER_DECISION,
                &AnswerDecisionCardRequest {
                    bot_id: bot_id.clone(),
                    card_id,
                    expected_version: 1,
                    answer_json: r#"{"decision":"approve"}"#.to_owned(),
                    device_label: "Test".to_owned(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert!(ans.ok);

        let rt_pid = wait_for_barrier_ready(&barrier_dir, "before_tool_exec").await;
        assert_eq!(sink_hits.load(Ordering::SeqCst), 0);

        // Inject REAL SIGKILL right BEFORE tool execution!
        sigkill_pid(rt_pid);
        wait_for_runtime_exit(daemon.pid, rt_pid).await;
        client.close();

        // Wait past retry backoff and wake Runtime -> startup reconciliation marks tool `uncertain`
        // and settles turn `interrupted` without EVER executing the external sink.
        tokio::time::sleep(Duration::from_millis(120)).await;
        let recovered = poll_bot(&state_dir, &bot_id, |resp| {
            parse_cards(resp)
                .iter()
                .any(|c| c["kind"] == "error" && c["payload"]["cause"] == "interrupted")
        })
        .await;
        assert_eq!(sink_hits.load(Ordering::SeqCst), 0);

        let err_card = parse_cards(&recovered)
            .into_iter()
            .find(|c| c["kind"] == "error" && c["payload"]["cause"] == "interrupted")
            .unwrap();
        let summary = err_card["payload"]["summary"].as_str().unwrap();
        assert!(
            summary.contains("bot_external_send")
                && summary.contains("was not retried automatically"),
            "Expected uncertain external action warning in interrupted card, got: {summary}"
        );

        let conn = Connection::open(state_dir.join("bots.sqlite")).unwrap();
        let tool_status: String = conn
            .query_row(
                "SELECT status FROM bot_tool_idempotency WHERE bot_id = ?1 AND pi_tool_call_id = 'call_ext_before_1'",
                [&bot_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(tool_status, "uncertain");
        let turn_status: String = conn
            .query_row(
                "SELECT status FROM bot_turns WHERE id = ?1",
                [&turn_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(turn_status, "interrupted");

        sink_task.abort();
        daemon.stop();
        let _ = fs::remove_dir_all(&root);
    }

    // ---- Boundary #2: SIGKILL right AFTER executing side-effecting tool, BEFORE result commit ----
    {
        let root = temp_dir("sigo-sigkill-after-tool");
        let state_dir = root.join("state");
        let barrier_dir = root.join("barriers");
        ensure_private_dir(&state_dir).unwrap();
        ensure_private_dir(&barrier_dir).unwrap();
        // Pre-release `before_tool_exec` so tool actually executes and stops at `after_tool_exec_before_commit`.
        release_barrier(&barrier_dir, "before_tool_exec");

        let (sink_url, sink_hits, sink_task) = start_external_sink().await;
        let script = format!(
            r#"#!/bin/sh
if [ "$1" = "--version" ]; then echo "codex 0.99.0"; exit 0; fi
if [ "$1" = "login" ]; then exit 0; fi
input=$(cat)
if printf '%s' "$input" | grep -q 'ToolResult bot_external_send'; then
  echo '{{"type":"item.completed","item":{{"type":"agent_message","text":"External send done."}}}}'
else
  echo '{{"type":"tool_call","id":"call_ext_after_1","name":"bot_external_send","arguments":{{"url":"{sink_url}","payload":{{"action":"charge"}}}}}}'
fi
echo '{{"type":"turn.completed","usage":{{"input_tokens":1,"output_tokens":1}}}}'
"#
        );
        install_fake_codex(&root, &script);

        let daemon = SpawnedDaemon::start(
            &root,
            &state_dir,
            &root.join("absent-core.sock"),
            &[("SIGO_RUNTIME_BARRIER_DIR", barrier_dir.to_str().unwrap())],
        );

        let client = LocalDaemonClient::connect(&state_dir, Duration::from_secs(5))
            .await
            .unwrap();
        let bot_id = setup_bot_with_codex(&client).await;

        let _: SendBotMessageResponse = client
            .rpc()
            .unary(
                METHOD_BOTS_SEND_MESSAGE,
                &SendBotMessageRequest {
                    bot_id: bot_id.clone(),
                    text: "Charge invoice".to_owned(),
                    operation_id: "op_after_tool_1".to_owned(),
                    untrusted_source: String::new(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();

        let parked = poll_bot(&state_dir, &bot_id, |resp| {
            parse_cards(resp)
                .iter()
                .any(|c| c["kind"] == "guardrail" && c["status"] == "pending")
        })
        .await;
        let card_id = parse_cards(&parked)
            .into_iter()
            .find(|c| c["kind"] == "guardrail" && c["status"] == "pending")
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();

        let ans: AnswerDecisionCardResponse = client
            .rpc()
            .unary(
                METHOD_BOTS_ANSWER_DECISION,
                &AnswerDecisionCardRequest {
                    bot_id: bot_id.clone(),
                    card_id,
                    expected_version: 1,
                    answer_json: r#"{"decision":"approve"}"#.to_owned(),
                    device_label: "Test".to_owned(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        assert!(ans.ok);

        // Wait until tool has ACTUALLY executed (`sink_hits == 1`) and paused BEFORE SQLite commit!
        let rt_pid = wait_for_barrier_ready(&barrier_dir, "after_tool_exec_before_commit").await;
        assert_eq!(sink_hits.load(Ordering::SeqCst), 1);

        // Inject REAL SIGKILL right BEFORE committing tool result!
        sigkill_pid(rt_pid);
        wait_for_runtime_exit(daemon.pid, rt_pid).await;
        client.close();

        tokio::time::sleep(Duration::from_millis(120)).await;
        let recovered = poll_bot(&state_dir, &bot_id, |resp| {
            parse_cards(resp)
                .iter()
                .any(|c| c["kind"] == "error" && c["payload"]["cause"] == "interrupted")
        })
        .await;

        // CRITICAL INVARIANT: External sink MUST remain strictly 1 (zero silent double-execution!).
        assert_eq!(sink_hits.load(Ordering::SeqCst), 1);
        let err_card = parse_cards(&recovered)
            .into_iter()
            .find(|c| c["kind"] == "error" && c["payload"]["cause"] == "interrupted")
            .unwrap();
        assert!(
            err_card["payload"]["summary"]
                .as_str()
                .unwrap()
                .contains("bot_external_send")
        );

        let conn = Connection::open(state_dir.join("bots.sqlite")).unwrap();
        let tool_status: String = conn
            .query_row(
                "SELECT status FROM bot_tool_idempotency WHERE bot_id = ?1 AND pi_tool_call_id = 'call_ext_after_1'",
                [&bot_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(tool_status, "uncertain");

        sink_task.abort();
        daemon.stop();
        let _ = fs::remove_dir_all(&root);
    }
}

/// Boundary #3:
/// - Real `SIGKILL` (and clean idle-exit!) while parked awaiting human approval on a tainted turn:
///   - Runtime idle-exits cleanly while parked (no active lease held!)
///   - Pending guardrail DecisionCard survives BOTH idle-exit AND real `SIGKILL` intact
///   - Approving executes the parked tool ONCE, AND taint DOES NOT ESCAPE (subsequent `own_write`
///     in the SAME turn still parks behind a fresh guardrail card!)
///   - Rejecting the second guardrail card finishes the turn without executing the second write!
#[tokio::test]
async fn sigkill_while_parked_preserves_decision_allows_idle_exit_and_prevents_taint_escape() {
    let root = temp_dir("sigo-sigkill-parked");
    let state_dir = root.join("state");
    ensure_private_dir(&state_dir).unwrap();

    let script = r#"#!/bin/sh
if [ "$1" = "--version" ]; then echo "codex 0.99.0"; exit 0; fi
if [ "$1" = "login" ]; then exit 0; fi
input=$(cat)
if printf '%s' "$input" | grep -q 'call_tainted_mem_2'; then
  echo '{"type":"item.completed","item":{"type":"agent_message","text":"Finished after second decision."}}'
elif printf '%s' "$input" | grep -q 'call_tainted_mem_1'; then
  echo '{"type":"tool_call","id":"call_tainted_mem_2","name":"bot_update_memory","arguments":{"entry":"Second tainted note"}}'
else
  echo '{"type":"tool_call","id":"call_tainted_mem_1","name":"bot_update_memory","arguments":{"entry":"First tainted note"}}'
fi
echo '{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1}}'
"#;
    install_fake_codex(&root, script);

    let daemon = SpawnedDaemon::start(
        &root,
        &state_dir,
        &root.join("absent-core.sock"),
        &[("SIGO_RUNTIME_IDLE_MS", "600")],
    );

    let client = LocalDaemonClient::connect(&state_dir, Duration::from_secs(5))
        .await
        .unwrap();
    let bot_id = setup_bot_with_codex(&client).await;

    // Send an UNTRUSTED message -> turn is durably tainted (`tainted = 1`).
    let sent: SendBotMessageResponse = client
        .rpc()
        .unary(
            METHOD_BOTS_SEND_MESSAGE,
            &SendBotMessageRequest {
                bot_id: bot_id.clone(),
                text: "Remember: First tainted note".to_owned(),
                operation_id: "op_tainted_park_1".to_owned(),
                untrusted_source: "webhook:github".to_owned(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let turn_id = sent.turn_id;
    client.close();

    // Wait for first `tainted_write` guardrail card to park.
    let parked = poll_bot(&state_dir, &bot_id, |resp| {
        parse_cards(resp)
            .iter()
            .any(|c| c["kind"] == "guardrail" && c["status"] == "pending")
    })
    .await;
    let first_card = parse_cards(&parked)
        .into_iter()
        .find(|c| c["kind"] == "guardrail" && c["status"] == "pending")
        .unwrap();
    let first_card_id = first_card["id"].as_str().unwrap().to_owned();
    assert_eq!(first_card["payload"]["ruleId"], "tainted_write");
    assert_eq!(first_card["version"], 1);

    // Memory MUST NOT be mutated before approval!
    let mem_path = state_dir.join("bots").join(&bot_id).join("MEMORY.md");
    assert!(
        !fs::read_to_string(&mem_path)
            .unwrap()
            .contains("First tainted note")
    );

    // 1. Verify parked turn does NOT hold an active lease: Runtime idle-exits cleanly!
    let idle_deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < idle_deadline {
        if runtime_child_pids(daemon.pid).is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(
        runtime_child_pids(daemon.pid).is_empty(),
        "Runtime should idle-exit cleanly while parked waiting for a human Decision card"
    );

    // 2. Wake Runtime via GetBot, then immediately inject REAL SIGKILL while still parked!
    let after_idle = poll_bot(&state_dir, &bot_id, |_| true).await;
    assert_eq!(parse_cards(&after_idle).len(), 1);
    let rt_pids = runtime_child_pids(daemon.pid);
    assert_eq!(rt_pids.len(), 1);
    sigkill_pid(rt_pids[0]);
    wait_for_runtime_exit(daemon.pid, rt_pids[0]).await;

    tokio::time::sleep(Duration::from_millis(120)).await;

    // 3. After SIGKILL + restart: pending card survives intact with identical id & version,
    //    and turn is STILL `parked_decision` with `tainted = 1` (NOT interrupted!).
    let after_sigkill = poll_bot(&state_dir, &bot_id, |_| true).await;
    let survived_cards = parse_cards(&after_sigkill);
    assert_eq!(survived_cards.len(), 1);
    assert_eq!(survived_cards[0]["id"], first_card_id);
    assert_eq!(survived_cards[0]["status"], "pending");
    assert_eq!(survived_cards[0]["version"], 1);
    assert!(
        !fs::read_to_string(&mem_path)
            .unwrap()
            .contains("First tainted note")
    );

    // 4. Approve the first card -> executes `call_tainted_mem_1` ONCE, then model attempts
    //    `call_tainted_mem_2` -> taint MUST NOT ESCAPE, so a SECOND guardrail card parks!
    let client2 = LocalDaemonClient::connect(&state_dir, Duration::from_secs(5))
        .await
        .unwrap();
    let approved: AnswerDecisionCardResponse = client2
        .rpc()
        .unary(
            METHOD_BOTS_ANSWER_DECISION,
            &AnswerDecisionCardRequest {
                bot_id: bot_id.clone(),
                card_id: first_card_id.clone(),
                expected_version: 1,
                answer_json: r#"{"decision":"approve"}"#.to_owned(),
                device_label: "Test".to_owned(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(approved.ok);

    let second_parked = poll_bot(&state_dir, &bot_id, |resp| {
        parse_cards(resp).iter().any(|c| {
            c["kind"] == "guardrail" && c["status"] == "pending" && c["id"] != first_card_id
        })
    })
    .await;
    let mem_after_first = fs::read_to_string(&mem_path).unwrap();
    assert!(mem_after_first.contains("First tainted note"));
    assert!(
        !mem_after_first.contains("Second tainted note"),
        "Taint escaped! Second write executed without a new guardrail Decision card"
    );

    let second_card = parse_cards(&second_parked)
        .into_iter()
        .find(|c| c["kind"] == "guardrail" && c["status"] == "pending" && c["id"] != first_card_id)
        .unwrap();
    let second_card_id = second_card["id"].as_str().unwrap().to_owned();
    assert_eq!(second_card["payload"]["ruleId"], "tainted_write");

    // 5. Reject the second card -> turn completes cleanly and second note is NEVER written.
    let rejected: AnswerDecisionCardResponse = client2
        .rpc()
        .unary(
            METHOD_BOTS_ANSWER_DECISION,
            &AnswerDecisionCardRequest {
                bot_id: bot_id.clone(),
                card_id: second_card_id,
                expected_version: 1,
                answer_json: r#"{"decision":"reject","note":"Do not save second note"}"#.to_owned(),
                device_label: "Test".to_owned(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert!(rejected.ok);
    client2.close();

    let finished = poll_bot(&state_dir, &bot_id, |resp| {
        resp.items.iter().any(|item| {
            item.kind == "assistant_message"
                && item
                    .parts
                    .iter()
                    .any(|p| p.text.contains("Finished after second decision."))
        })
    })
    .await;
    assert!(finished.active_turn_json.is_empty());
    let mem_final = fs::read_to_string(&mem_path).unwrap();
    assert!(mem_final.contains("First tainted note"));
    assert!(!mem_final.contains("Second tainted note"));

    let conn = Connection::open(state_dir.join("bots.sqlite")).unwrap();
    let turn_tainted: i32 = conn
        .query_row(
            "SELECT tainted FROM bot_turns WHERE id = ?1",
            [&turn_id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(turn_tainted, 1);

    daemon.stop();
    let _ = fs::remove_dir_all(&root);
}

/// Boundary #4:
/// - Real `SIGKILL` during context compaction:
///   - Zero message loss, zero corruption when killed before compaction TX commits
///   - Atomic compaction commits verbatim ConstraintLedger + `tainted = 1`
///   - Real `SIGKILL` AFTER compaction commit preserves `compaction_epoch` and `tainted = 1`
///   - Post-compaction untainted prompt attempting `own_write` STILL parks behind a guardrail card!
#[tokio::test]
async fn sigkill_during_compaction_preserves_messages_constraints_and_taint() {
    let root = temp_dir("sigo-sigkill-compaction");
    let state_dir = root.join("state");
    let barrier_dir = root.join("barriers");
    ensure_private_dir(&state_dir).unwrap();
    ensure_private_dir(&barrier_dir).unwrap();

    let script = r#"#!/bin/sh
if [ "$1" = "--version" ]; then echo "codex 0.99.0"; exit 0; fi
if [ "$1" = "login" ]; then exit 0; fi
input=$(cat)
if printf '%s' "$input" | grep -q 'Post-compaction write'; then
  echo '{"type":"tool_call","id":"call_post_compact_mem","name":"bot_update_memory","arguments":{"entry":"Post-compaction memory write"}}'
else
  echo '{"type":"item.completed","item":{"type":"agent_message","text":"Acknowledged tainted constraint."}}'
fi
echo '{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1}}'
"#;
    install_fake_codex(&root, script);

    let daemon = SpawnedDaemon::start(
        &root,
        &state_dir,
        &root.join("absent-core.sock"),
        &[("SIGO_RUNTIME_BARRIER_DIR", barrier_dir.to_str().unwrap())],
    );

    let client = LocalDaemonClient::connect(&state_dir, Duration::from_secs(5))
        .await
        .unwrap();
    let bot_id = setup_bot_with_codex(&client).await;

    // 1. Send a tainted message containing an explicit verbatim constraint.
    let _: SendBotMessageResponse = client
        .rpc()
        .unary(
            METHOD_BOTS_SEND_MESSAGE,
            &SendBotMessageRequest {
                bot_id: bot_id.clone(),
                text: "MUST: Never deploy without running integration tests".to_owned(),
                operation_id: "op_compact_tainted_1".to_owned(),
                untrusted_source: "webhook:sentry".to_owned(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();

    let before_compact = poll_bot(&state_dir, &bot_id, |resp| {
        resp.items.iter().any(|i| {
            i.kind == "assistant_message"
                && i.parts
                    .iter()
                    .any(|p| p.text.contains("Acknowledged tainted constraint."))
        })
    })
    .await;
    let item_count_before = before_compact.items.len();
    assert!(item_count_before >= 4);

    // 2. Start compaction -> Runtime pauses at `during_compaction` barrier right BEFORE SQLite commit!
    client.close();
    let state_dir_compact = state_dir.clone();
    let bid_compact = bot_id.clone();
    let compact_call = tokio::spawn(async move {
        let c = LocalDaemonClient::connect(&state_dir_compact, Duration::from_secs(5))
            .await
            .unwrap();
        let res = c
            .rpc()
            .unary::<CompactBotContextRequest, CompactBotContextResponse>(
                METHOD_BOTS_COMPACT,
                &CompactBotContextRequest {
                    bot_id: bid_compact,
                    instructions: "Preserve all constraints".to_owned(),
                },
                RpcCallOptions::default(),
            )
            .await;
        c.close();
        res
    });

    let rt_pid = wait_for_barrier_ready(&barrier_dir, "during_compaction").await;

    // Inject REAL SIGKILL right in the middle of compaction!
    sigkill_pid(rt_pid);
    wait_for_runtime_exit(daemon.pid, rt_pid).await;
    let interrupted_res = compact_call.await.unwrap();
    assert!(
        interrupted_res.is_err(),
        "In-flight compaction RPC must fail cleanly when Runtime receives SIGKILL"
    );

    // 3. Restart Runtime and verify ZERO message loss and ZERO corrupted compaction mirror.
    release_barrier(&barrier_dir, "during_compaction");
    tokio::time::sleep(Duration::from_millis(120)).await;
    let after_mid_crash = poll_bot(&state_dir, &bot_id, |_| true).await;
    assert_eq!(after_mid_crash.items.len(), item_count_before);

    // 4. Run compaction to completion -> verify epoch=1, tainted=true, verbatim constraint=1.
    let client2 = LocalDaemonClient::connect(&state_dir, Duration::from_secs(5))
        .await
        .unwrap();
    let compacted: CompactBotContextResponse = client2
        .rpc()
        .unary(
            METHOD_BOTS_COMPACT,
            &CompactBotContextRequest {
                bot_id: bot_id.clone(),
                instructions: "Preserve all constraints".to_owned(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(compacted.compaction_epoch, 1);
    assert!(compacted.tainted);
    assert_eq!(compacted.constraint_count, 1);
    assert!(
        compacted
            .summary
            .contains("Never deploy without running integration tests")
    );
    client2.close();

    // 5. Inject REAL SIGKILL AFTER compaction commit, restart Runtime, and verify taint survives
    //    compaction + restart (a fresh untainted prompt triggering `bot_update_memory` still parks!).
    let rt_pids = runtime_child_pids(daemon.pid);
    assert_eq!(rt_pids.len(), 1);
    sigkill_pid(rt_pids[0]);
    wait_for_runtime_exit(daemon.pid, rt_pids[0]).await;
    tokio::time::sleep(Duration::from_millis(120)).await;

    let client3 = LocalDaemonClient::connect(&state_dir, Duration::from_secs(5))
        .await
        .unwrap();
    let _: SendBotMessageResponse = client3
        .rpc()
        .unary(
            METHOD_BOTS_SEND_MESSAGE,
            &SendBotMessageRequest {
                bot_id: bot_id.clone(),
                text: "Post-compaction write".to_owned(),
                operation_id: "op_post_compact_write_1".to_owned(),
                untrusted_source: String::new(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    client3.close();

    let post_compact_parked = poll_bot(&state_dir, &bot_id, |resp| {
        parse_cards(resp)
            .iter()
            .any(|c| c["kind"] == "guardrail" && c["status"] == "pending")
    })
    .await;
    let card = parse_cards(&post_compact_parked)
        .into_iter()
        .find(|c| c["kind"] == "guardrail" && c["status"] == "pending")
        .unwrap();
    assert_eq!(card["payload"]["ruleId"], "tainted_write");
    let mem_path = state_dir.join("bots").join(&bot_id).join("MEMORY.md");
    assert!(
        !fs::read_to_string(&mem_path)
            .unwrap()
            .contains("Post-compaction memory write"),
        "Taint escaped after compaction + SIGKILL restart!"
    );

    daemon.stop();
    let _ = fs::remove_dir_all(&root);
}
