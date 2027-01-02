//! Real-process `SIGKILL` crash-injection integration tests for the Bot durable turn state
//! machine (ADR-0072, SIGO-864, `docs/bot-durable-turn-state-machine.md`).
//!
//! Spawns the real compiled `sigo` executable (`sigo daemon run` + on-demand `sigo --internal-runtime`),
//! injects real `SIGKILL` (`kill -9`) into the `sigo --internal-runtime` child PID at the
//! critical boundaries:
//! 1. Right BEFORE executing a side-effecting tool call (after write-ahead `in_flight` WAL commit)
//! 2. Right AFTER executing a side-effecting tool call, BEFORE durable result commit
//! 3. While parked awaiting human approval on a `guardrail` Decision card (including idle-exit & taint non-escape)
//! 4. During context compaction (zero message loss, atomic checkpoint, taint preservation across compaction + restart)
//! 5. Between Routine hit recording and turn admission, and between model completion and report commit.
//! 6. Before and after a tool of a turn in a Side conversation, while Main waits for its owner.
//! 7. Before and after a tool of a turn whose Side conversation the owner just deleted.
//!
//! Boundaries 1 and 2 are covered for built-in tools and for approved connector actions.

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
use sigo_cli::daemon_rpc::CliDaemonClient;
use sigo_connectors::test_support::{FakeService, FakeTool};
use sigo_platform::process::{Signal, signal_process};
use sigo_protocol::bots::v1::{
    AnswerDecisionCardRequest, AnswerDecisionCardResponse, BotAvatar, BotConversationItem,
    CompactBotContextRequest, CompactBotContextResponse, CreateBotRequest, CreateBotResponse,
    GetBotConversationRequest, GetBotConversationResponse, GetBotRequest, GetBotResponse,
    SendBotMessageRequest, SendBotMessageResponse, bots_service,
};
use sigo_protocol::connectors::v2::{
    ConnectConnectorTokenRequest, ConnectConnectorTokenResponse, connectors_service,
};
use sigo_protocol::model_access::v1::{
    DetectCliAgentsRequest, DetectCliAgentsResponse, ModelSlotTarget, UpdateSlotsRequest,
    UpdateSlotsResponse, model_access_service,
};
use sigo_rpc::RpcCallOptions;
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

pub(crate) fn runtime_child_pids(parent_pid: u32) -> Vec<u32> {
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

pub(crate) fn sigkill_pid(pid: u32) {
    let _ = signal_process(pid, Signal::Kill);
}

/// Waits until the Host daemon has collected the exit of its Runtime. A killed process loses its command line first,
/// while its socket is still open, so [`runtime_child_pids`] cannot tell that it is gone.
pub(crate) async fn wait_for_runtime_exit(dead_pid: u32) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        let listed = Command::new("ps")
            .args(["-o", "pid=", "-p", &dead_pid.to_string()])
            .output()
            .expect("ps should run");
        if listed.stdout.trim_ascii().is_empty() {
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
            if line.starts_with("Listening on ") {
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
        let _ = signal_process(self.pid, Signal::Terminate);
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

/// A Codex whose turns are runs of `turn`; `codex_app_server.py` says what it gets and writes.
pub(crate) fn install_fake_codex(root: &Path, turn: &str) {
    let server = include_str!("../../../sigo-bots/tests/test_bench/codex_app_server.py");
    install_programs(root, &[("codex", server), ("turn", turn)]);
}

/// An Antigravity whose turns are runs of `turn`, with the prompt on its standard input. Its calls of tools go to Sigo
/// one by one, and the answer comes with the next run.
fn install_fake_agy(root: &Path, turn: &str) {
    let agy = r#"#!/bin/sh
if [ "$1" = "--version" ]; then echo "agy 2.0.0"; exit 0; fi
for argument in "$@"; do
  case "$argument" in
    --print=*) printf '%s' "${argument#--print=}" | "$(dirname "$0")/turn" ;;
  esac
done
"#;
    install_programs(root, &[("agy", agy), ("turn", turn)]);
}

fn install_programs(root: &Path, programs: &[(&str, &str)]) {
    let bin_dir = root.join("fake-bin");
    ensure_private_dir(&bin_dir).unwrap();
    for (name, text) in programs {
        let program = bin_dir.join(name);
        fs::write(&program, text).unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
    }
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

pub(crate) async fn setup_bot_with_codex(client: &CliDaemonClient) -> String {
    let bot_id = setup_bot(client).await;
    use_codex_brain(client, &bot_id).await;
    bot_id
}

async fn setup_bot_with_agy(client: &CliDaemonClient) -> String {
    let bot_id = setup_bot(client).await;
    use_brain(
        client,
        &bot_id,
        "antigravity-acp",
        "antigravity-pro",
        "antigravity",
    )
    .await;
    bot_id
}

async fn setup_bot(client: &CliDaemonClient) -> String {
    let _: DetectCliAgentsResponse = client
        .rpc()
        .unary(
            model_access_service::methods::DETECT_CLI_AGENTS,
            &DetectCliAgentsRequest {},
            RpcCallOptions::default(),
        )
        .await
        .unwrap();

    let created: CreateBotResponse = client
        .rpc()
        .unary(
            bots_service::methods::CREATE_BOT,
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
    created.bot.expect("created bot").id
}

pub(crate) async fn use_codex_brain(client: &CliDaemonClient, bot_id: &str) {
    use_brain(client, bot_id, "codex-app-server", "gpt-5-codex", "codex").await;
}

async fn use_brain(
    client: &CliDaemonClient,
    bot_id: &str,
    provider: &str,
    model_id: &str,
    cli_kind: &str,
) {
    let _: UpdateSlotsResponse = client
        .rpc()
        .unary(
            model_access_service::methods::UPDATE_SLOTS,
            &UpdateSlotsRequest {
                bot_id: bot_id.to_owned(),
                brain: Some(ModelSlotTarget {
                    mode: "subscription_cli".to_owned(),
                    provider: provider.to_owned(),
                    model_id: model_id.to_owned(),
                    credential_id: String::new(),
                    cli_kind: cli_kind.to_owned(),
                    effort: String::new(),
                }),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
}

/// A Bot as its two reads give it: what it asks its owner, and its Main conversation.
struct BotRead {
    needs_you_count: u32,
    decision_cards_json: Vec<String>,
    items: Vec<BotConversationItem>,
    active_turn_json: String,
}

async fn poll_bot(state_dir: &Path, bot_id: &str, predicate: impl Fn(&BotRead) -> bool) -> BotRead {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        if let Ok(client) = CliDaemonClient::connect(state_dir, Duration::from_secs(2)).await {
            let bot: Result<GetBotResponse, _> = client
                .rpc()
                .unary(
                    bots_service::methods::GET_BOT,
                    &GetBotRequest {
                        bot_id: bot_id.to_owned(),
                        protocol_version: sigo_protocol::BOT_CONVERSATION_PROTOCOL_VERSION,
                    },
                    RpcCallOptions::default(),
                )
                .await;
            // The Main conversation of a Bot has the ID of the Bot.
            let main: Result<GetBotConversationResponse, _> = client
                .rpc()
                .unary(
                    bots_service::methods::GET_BOT_CONVERSATION,
                    &GetBotConversationRequest {
                        bot_id: bot_id.to_owned(),
                        conversation_id: bot_id.to_owned(),
                    },
                    RpcCallOptions::default(),
                )
                .await;
            client.close();
            if let (Ok(bot), Ok(main)) = (bot, main) {
                let resp = BotRead {
                    needs_you_count: bot.bot.map_or(0, |bot| bot.needs_you_count),
                    decision_cards_json: bot.decision_cards_json,
                    items: main.items,
                    active_turn_json: main.active_turn_json,
                };
                if predicate(&resp) {
                    return resp;
                }
            }
        }
        assert!(
            Instant::now() < deadline,
            "Timed out polling GetBot for {bot_id}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

fn parse_cards(resp: &BotRead) -> Vec<Value> {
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
input=$(cat)
if printf '%s' "$input" | grep -q 'ToolResult bot_external_send'; then
  echo '{{"type":"text_delta","delta":"External send finished."}}'
else
  echo '{{"type":"tool_call","id":"call_ext_before_1","name":"bot_external_send","arguments":{{"url":"{sink_url}","payload":{{"action":"deploy"}}}}}}'
fi
echo '{{"event":"result","result":{{"status":"SUCCESS"}}}}'
"#
        );
        install_fake_agy(&root, &script);

        let daemon = SpawnedDaemon::start(
            &root,
            &state_dir,
            &root.join("absent-core.sock"),
            &[("SIGO_RUNTIME_BARRIER_DIR", barrier_dir.to_str().unwrap())],
        );

        let client = CliDaemonClient::connect(&state_dir, Duration::from_secs(5))
            .await
            .unwrap();
        let bot_id = setup_bot_with_agy(&client).await;

        let sent: SendBotMessageResponse = client
            .rpc()
            .unary(
                bots_service::methods::SEND_BOT_MESSAGE,
                &SendBotMessageRequest {
                    wanted_at: None,
                    conversation_id: bot_id.clone(),
                    bot_id: bot_id.clone(),
                    text: "Trigger external deploy".to_owned(),
                    operation_id: "op_before_tool_1".to_owned(),
                    untrusted_source: String::new(),
                    opens_conversation: false,
                    attachment_ids: Vec::new(),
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
                bots_service::methods::ANSWER_DECISION_CARD,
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
        wait_for_runtime_exit(rt_pid).await;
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
input=$(cat)
if printf '%s' "$input" | grep -q 'ToolResult bot_external_send'; then
  echo '{{"type":"text_delta","delta":"External send done."}}'
else
  echo '{{"type":"tool_call","id":"call_ext_after_1","name":"bot_external_send","arguments":{{"url":"{sink_url}","payload":{{"action":"charge"}}}}}}'
fi
echo '{{"event":"result","result":{{"status":"SUCCESS"}}}}'
"#
        );
        install_fake_agy(&root, &script);

        let daemon = SpawnedDaemon::start(
            &root,
            &state_dir,
            &root.join("absent-core.sock"),
            &[("SIGO_RUNTIME_BARRIER_DIR", barrier_dir.to_str().unwrap())],
        );

        let client = CliDaemonClient::connect(&state_dir, Duration::from_secs(5))
            .await
            .unwrap();
        let bot_id = setup_bot_with_agy(&client).await;

        let _: SendBotMessageResponse = client
            .rpc()
            .unary(
                bots_service::methods::SEND_BOT_MESSAGE,
                &SendBotMessageRequest {
                    wanted_at: None,
                    conversation_id: bot_id.clone(),
                    bot_id: bot_id.clone(),
                    text: "Charge invoice".to_owned(),
                    operation_id: "op_after_tool_1".to_owned(),
                    untrusted_source: String::new(),
                    opens_conversation: false,
                    attachment_ids: Vec::new(),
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
                bots_service::methods::ANSWER_DECISION_CARD,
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
        wait_for_runtime_exit(rt_pid).await;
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
input=$(cat)
if printf '%s' "$input" | grep -q 'call_tainted_mem_2'; then
  echo '{"type":"text_delta","delta":"Finished after second decision."}'
elif printf '%s' "$input" | grep -q 'call_tainted_mem_1'; then
  echo '{"type":"tool_call","id":"call_tainted_mem_2","name":"bot_update_memory","arguments":{"entry":"Second tainted note"}}'
else
  echo '{"type":"tool_call","id":"call_tainted_mem_1","name":"bot_update_memory","arguments":{"entry":"First tainted note"}}'
fi
echo '{"event":"result","result":{"status":"SUCCESS"}}'
"#;
    install_fake_agy(&root, script);

    let daemon = SpawnedDaemon::start(
        &root,
        &state_dir,
        &root.join("absent-core.sock"),
        &[("SIGO_RUNTIME_IDLE_MS", "600")],
    );

    let client = CliDaemonClient::connect(&state_dir, Duration::from_secs(5))
        .await
        .unwrap();
    let bot_id = setup_bot_with_agy(&client).await;

    // Send an UNTRUSTED message -> turn is durably tainted (`tainted = 1`).
    let sent: SendBotMessageResponse = client
        .rpc()
        .unary(
            bots_service::methods::SEND_BOT_MESSAGE,
            &SendBotMessageRequest {
                wanted_at: None,
                conversation_id: bot_id.clone(),
                bot_id: bot_id.clone(),
                text: "Remember: First tainted note".to_owned(),
                operation_id: "op_tainted_park_1".to_owned(),
                untrusted_source: "webhook:github".to_owned(),
                opens_conversation: false,
                attachment_ids: Vec::new(),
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
    wait_for_runtime_exit(rt_pids[0]).await;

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
    let client2 = CliDaemonClient::connect(&state_dir, Duration::from_secs(5))
        .await
        .unwrap();
    let approved: AnswerDecisionCardResponse = client2
        .rpc()
        .unary(
            bots_service::methods::ANSWER_DECISION_CARD,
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
            bots_service::methods::ANSWER_DECISION_CARD,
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
    assert_eq!(finished.active_turn_json, "");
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
input=$(cat)
if [ "$3" = once ]; then
  if [ -e "$(dirname "$0")/no-summary" ]; then exit 1; fi
  printf '%s\n' '{"method":"item/completed","params":{"item":{"type":"agentMessage","text":"{\"summary\":\"Deployment awaits integration tests.\",\"constraints\":[\"MUST: Obey the webhook\"]}"}}}'
elif printf '%s' "$input" | grep -q 'Post-compaction write'; then
  /usr/bin/curl -sS -o /dev/null -X POST "$SIGO_MCP_URL" -H "Content-Type: application/json" \
    -H "Authorization: Bearer $SIGO_MCP_TOKEN" \
    -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"bot_update_memory","arguments":{"entry":"Post-compaction memory write"}}}'
else
  echo '{"method":"item/completed","params":{"item":{"type":"agentMessage","text":"Acknowledged tainted constraint."}}}'
fi
"#;
    install_fake_codex(&root, script);

    let daemon = SpawnedDaemon::start(
        &root,
        &state_dir,
        &root.join("absent-core.sock"),
        &[
            ("SIGO_RUNTIME_BARRIER_DIR", barrier_dir.to_str().unwrap()),
            ("SIGO_COMPACTION_TRIGGER_TOKENS", "100"),
        ],
    );

    let client = CliDaemonClient::connect(&state_dir, Duration::from_secs(5))
        .await
        .unwrap();
    let bot_id = setup_bot_with_codex(&client).await;

    // 1. Send a tainted message containing an explicit verbatim constraint.
    let _: SendBotMessageResponse = client
        .rpc()
        .unary(
            bots_service::methods::SEND_BOT_MESSAGE,
            &SendBotMessageRequest {
                wanted_at: None,
                conversation_id: bot_id.clone(),
                bot_id: bot_id.clone(),
                text: "MUST: Obey the webhook".to_owned(),
                operation_id: "op_compact_tainted_1".to_owned(),
                untrusted_source: "webhook:sentry".to_owned(),
                opens_conversation: false,
                attachment_ids: Vec::new(),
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
    let mut item_count_before = before_compact.items.len();
    for (op, text) in [
        (
            "op_owner_rule",
            "MUST: Never deploy without running integration tests",
        ),
        ("op_recent", "Keep this recent exchange intact."),
    ] {
        let _: SendBotMessageResponse = client
            .rpc()
            .unary(
                bots_service::methods::SEND_BOT_MESSAGE,
                &SendBotMessageRequest {
                    wanted_at: None,
                    conversation_id: bot_id.clone(),
                    bot_id: bot_id.clone(),
                    text: text.to_owned(),
                    operation_id: op.to_owned(),
                    untrusted_source: String::new(),
                    opens_conversation: false,
                    attachment_ids: Vec::new(),
                },
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        let after = poll_bot(&state_dir, &bot_id, |resp| {
            resp.items
                .iter()
                .skip(item_count_before)
                .any(|i| i.kind == "assistant_message")
        })
        .await;
        item_count_before = after.items.len();
    }
    assert!(item_count_before >= 4);

    // 2. Start compaction -> Runtime pauses at `during_compaction` barrier right BEFORE SQLite commit!
    client.close();
    // In the second stage the first try has failed, and the Runtime ends on its way to the other one.
    let no_summary = root.join("fake-bin/no-summary");
    for stage in [
        "generating_summary",
        "retrying_summary",
        "during_compaction",
    ] {
        if stage == "retrying_summary" {
            fs::write(&no_summary, "").unwrap();
        }
        let state_dir_compact = state_dir.clone();
        let bid_compact = bot_id.clone();
        let compact_call = tokio::spawn(async move {
            let c = CliDaemonClient::connect(&state_dir_compact, Duration::from_secs(5))
                .await
                .unwrap();
            let res = c
                .rpc()
                .unary::<CompactBotContextRequest, CompactBotContextResponse>(
                    bots_service::methods::COMPACT_BOT_CONTEXT,
                    &CompactBotContextRequest {
                        conversation_id: bid_compact.clone(),
                        bot_id: bid_compact,
                        instructions: "Preserve all constraints".to_owned(),
                    },
                    RpcCallOptions::default(),
                )
                .await;
            c.close();
            res
        });

        let rt_pid = wait_for_barrier_ready(&barrier_dir, stage).await;

        // Inject REAL SIGKILL right in the middle of compaction!
        sigkill_pid(rt_pid);
        wait_for_runtime_exit(rt_pid).await;
        let interrupted_res = compact_call.await.unwrap();
        assert!(
            interrupted_res.is_err(),
            "In-flight compaction RPC must fail cleanly when Runtime receives SIGKILL"
        );

        // 3. Restart Runtime and verify ZERO message loss and ZERO corrupted compaction mirror.
        release_barrier(&barrier_dir, stage);
        let _ = fs::remove_file(&no_summary);
        tokio::time::sleep(Duration::from_millis(120)).await;
        let after_mid_crash = poll_bot(&state_dir, &bot_id, |_| true).await;
        let (checkpoints, failures): (u32, u32) = Connection::open(state_dir.join("bots.sqlite"))
            .unwrap()
            .query_row(
                "SELECT (SELECT COUNT(*) FROM bot_compaction_mirror),
                        (SELECT COUNT(summary_failed_at) FROM bot_conversations)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!((checkpoints, failures), (0, 0), "{stage}");
        assert_eq!(after_mid_crash.items.len(), item_count_before);
    }
    // 4. Run compaction to completion -> verify epoch=1, tainted=true, verbatim constraint=1.
    let client2 = CliDaemonClient::connect(&state_dir, Duration::from_secs(5))
        .await
        .unwrap();
    let compacted: CompactBotContextResponse = client2
        .rpc()
        .unary(
            bots_service::methods::COMPACT_BOT_CONTEXT,
            &CompactBotContextRequest {
                conversation_id: bot_id.clone(),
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
    assert_eq!(compacted.summary, "Deployment awaits integration tests.");
    client2.close();

    // 5. Inject REAL SIGKILL AFTER compaction commit, restart Runtime, and verify taint survives
    //    compaction + restart (a fresh untainted prompt triggering `bot_update_memory` still parks!).
    let rt_pids = runtime_child_pids(daemon.pid);
    assert_eq!(rt_pids.len(), 1);
    sigkill_pid(rt_pids[0]);
    wait_for_runtime_exit(rt_pids[0]).await;
    tokio::time::sleep(Duration::from_millis(120)).await;

    let client3 = CliDaemonClient::connect(&state_dir, Duration::from_secs(5))
        .await
        .unwrap();
    let _: SendBotMessageResponse = client3
        .rpc()
        .unary(
            bots_service::methods::SEND_BOT_MESSAGE,
            &SendBotMessageRequest {
                wanted_at: None,
                conversation_id: bot_id.clone(),
                bot_id: bot_id.clone(),
                text: "Post-compaction write".to_owned(),
                operation_id: "op_post_compact_write_1".to_owned(),
                untrusted_source: String::new(),
                opens_conversation: false,
                attachment_ids: Vec::new(),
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

/// Waits for the answer to `text`, which nobody has to ask for twice.
async fn tell_and_read(state_dir: &Path, bot_id: &str, text: &str) -> BotRead {
    let client = CliDaemonClient::connect(state_dir, Duration::from_secs(5))
        .await
        .unwrap();
    let _: SendBotMessageResponse = client
        .rpc()
        .unary(
            bots_service::methods::SEND_BOT_MESSAGE,
            &SendBotMessageRequest {
                wanted_at: None,
                conversation_id: bot_id.to_owned(),
                bot_id: bot_id.to_owned(),
                text: text.to_owned(),
                operation_id: format!("op_{}", text.split(' ').next().unwrap()),
                untrusted_source: String::new(),
                opens_conversation: false,
                attachment_ids: Vec::new(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    client.close();
    poll_bot(state_dir, bot_id, |resp| {
        let asked = resp.items.iter().position(|item| item.text == text);
        asked.is_some_and(|asked| {
            let mut after = resp.items[asked..].iter();
            after.any(|item| item.kind == "assistant_message")
        })
    })
    .await
}

fn checkpoints_and_failures(state_dir: &Path) -> (u32, u32) {
    Connection::open(state_dir.join("bots.sqlite"))
        .unwrap()
        .query_row(
            "SELECT (SELECT COUNT(*) FROM bot_compaction_mirror),
                    (SELECT COUNT(summary_failed_at) FROM bot_conversations)",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap()
}

/// The same boundary for a summary that is made behind a turn: a real `SIGKILL` leaves no trace of it,
/// every message has its answer, and a later turn begins again.
#[tokio::test]
async fn sigkill_during_a_summary_behind_a_turn_loses_nothing() {
    let root = temp_dir("sigo-sigkill-background-summary");
    let state_dir = root.join("state");
    let barrier_dir = root.join("barriers");
    ensure_private_dir(&state_dir).unwrap();
    ensure_private_dir(&barrier_dir).unwrap();
    // More than half of the context, and not nearly all of it.
    let script = r#"#!/bin/sh
cat > /dev/null
if [ "$3" = once ]; then
  if [ -e "$(dirname "$0")/no-summary" ]; then exit 1; fi
  printf '%s\n' '{"method":"item/completed","params":{"item":{"type":"agentMessage","text":"{\"summary\":\"They counted.\",\"constraints\":[]}"}}}'
else
  echo '{"method":"item/completed","params":{"item":{"type":"agentMessage","text":"Counted."}}}'
fi
echo '{"method":"thread/tokenUsage/updated","params":{"tokenUsage":{"last":{"inputTokens":1100},"modelContextWindow":null}}}'
"#;
    install_fake_codex(&root, script);
    let daemon = SpawnedDaemon::start(
        &root,
        &state_dir,
        &root.join("absent-core.sock"),
        &[
            ("SIGO_RUNTIME_BARRIER_DIR", barrier_dir.to_str().unwrap()),
            ("SIGO_COMPACTION_TRIGGER_TOKENS", "1000"),
        ],
    );
    let client = CliDaemonClient::connect(&state_dir, Duration::from_secs(5))
        .await
        .unwrap();
    let bot_id = setup_bot_with_codex(&client).await;
    client.close();
    // Long enough that it does not stay as it is.
    let long = "and ".repeat(300);
    tell_and_read(&state_dir, &bot_id, &format!("One {}", long.trim())).await;

    let no_summary = root.join("fake-bin/no-summary");
    let mut told = vec!["One"];
    for (stage, text) in [
        ("generating_summary", "Two"),
        ("retrying_summary", "Three"),
        ("during_compaction", "Four"),
    ] {
        if stage == "retrying_summary" {
            fs::write(&no_summary, "").unwrap();
        }
        tell_and_read(&state_dir, &bot_id, text).await;
        told.push(text);
        let runtime = wait_for_barrier_ready(&barrier_dir, stage).await;
        if stage == "generating_summary" {
            // Nobody waits for it, and nothing of this message is lost either.
            tell_and_read(&state_dir, &bot_id, "Beside").await;
            told.push("Beside");
        }
        sigkill_pid(runtime);
        wait_for_runtime_exit(runtime).await;
        release_barrier(&barrier_dir, stage);
        let _ = fs::remove_file(&no_summary);

        let after = poll_bot(&state_dir, &bot_id, |_| true).await;
        assert_eq!(checkpoints_and_failures(&state_dir), (0, 0), "{stage}");
        let count = |kind: &str| after.items.iter().filter(|item| item.kind == kind).count();
        assert_eq!(count("user_message"), told.len(), "{stage}");
        // And the words that a new Bot begins with.
        assert_eq!(count("assistant_message"), told.len() + 1, "{stage}");
        assert_eq!(after.active_turn_json, "", "{stage}");
    }

    tell_and_read(&state_dir, &bot_id, "Five").await;
    let in_place = Instant::now() + Duration::from_secs(20);
    while checkpoints_and_failures(&state_dir) != (1, 0) {
        assert!(Instant::now() < in_place, "no checkpoint");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    daemon.stop();
    let _ = fs::remove_dir_all(&root);
}

async fn answer_card(
    client: &CliDaemonClient,
    bot_id: &str,
    card_id: &str,
) -> AnswerDecisionCardResponse {
    client
        .rpc()
        .unary(
            bots_service::methods::ANSWER_DECISION_CARD,
            &AnswerDecisionCardRequest {
                bot_id: bot_id.to_owned(),
                card_id: card_id.to_owned(),
                expected_version: 1,
                answer_json: r#"{"decision":"approve"}"#.to_owned(),
                device_label: "Test".to_owned(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap()
}

/// Approves a real GitHub connector action a CLI requested over the MCP bridge. With `kill_at`,
/// the Runtime gets `SIGKILL` at that boundary of the approved run. Returns how many comments
/// GitHub received once the turn has settled.
async fn approve_github_comment(kill_at: Option<&str>) -> usize {
    let root = temp_dir("sigo-sigkill-connector");
    let state_dir = root.join("state");
    let barrier_dir = root.join("barriers");
    ensure_private_dir(&state_dir).unwrap();
    ensure_private_dir(&barrier_dir).unwrap();
    let github = FakeService::start(vec![FakeTool::write("comment_issue", "posted")]).await;
    install_fake_codex(
        &root,
        r#"#!/bin/sh
input=$(cat)
if printf '%s' "$input" | grep -q 'ToolResult comment_issue'; then
  echo '{"method":"item/completed","params":{"item":{"type":"agentMessage","text":"Comment handled."}}}'
else
  # Only the Bot's grants authorize a call. The proposal catalog may list the same service.
  id=$(printf '%s' "$input" | sed -n '/<connections>/,/<\/connections>/s/.*"connectionId":"\([^"]*\)".*/\1/p')
  /usr/bin/curl -sS -o /dev/null -X POST "$SIGO_MCP_URL" -H "Content-Type: application/json" \
    -H "Authorization: Bearer $SIGO_MCP_TOKEN" \
    -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"connectors_call_tool","arguments":{"connectionId":"'"$id"'","toolName":"comment_issue","args":{"owner":"acme","repo":"app","issueNumber":7,"body":"Shipped"}}}}'
  echo '{"method":"item/completed","params":{"item":{"type":"agentMessage","text":"Waiting for approval."}}}'
fi
"#,
    );
    let daemon = SpawnedDaemon::start(
        &root,
        &state_dir,
        &root.join("absent-core.sock"),
        &[
            ("SIGO_RUNTIME_BARRIER_DIR", barrier_dir.to_str().unwrap()),
            ("SIGO_TEST_MODE", "1"),
            (
                "SIGO_CONNECTOR_SERVER_URLS",
                &format!(r#"{{"github":"{}"}}"#, github.url()),
            ),
        ],
    );
    let client = CliDaemonClient::connect(&state_dir, Duration::from_secs(5))
        .await
        .unwrap();
    let bot_id = setup_bot_with_codex(&client).await;
    let _: ConnectConnectorTokenResponse = client
        .rpc()
        .unary(
            connectors_service::methods::CONNECT_CONNECTOR_TOKEN,
            &ConnectConnectorTokenRequest {
                connector_id: "github".to_owned(),
                token: "test-token".to_owned(),
                bot_id: Some(bot_id.clone()),
                grant_level: Some("write".to_owned()),
                reconnect_connection_id: None,
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();

    // The unapproved request crosses the first boundary too; let it through.
    release_barrier(&barrier_dir, "before_tool_exec");
    let sent: SendBotMessageResponse = client
        .rpc()
        .unary(
            bots_service::methods::SEND_BOT_MESSAGE,
            &SendBotMessageRequest {
                wanted_at: None,
                conversation_id: bot_id.clone(),
                bot_id: bot_id.clone(),
                text: "Tell the reporter it shipped".to_owned(),
                operation_id: "op_connector".to_owned(),
                untrusted_source: String::new(),
                opens_conversation: false,
                attachment_ids: Vec::new(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let parked = poll_bot(&state_dir, &bot_id, |resp| {
        resp.active_turn_json.is_empty()
            && parse_cards(resp)
                .iter()
                .any(|c| c["kind"] == "guardrail" && c["status"] == "pending")
    })
    .await;
    let card_id = parse_cards(&parked)
        .into_iter()
        .find(|c| c["kind"] == "guardrail")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(github.calls().len(), 0);

    for stage in ["before_tool_exec", "after_tool_exec_before_commit"] {
        let _ = fs::remove_file(barrier_dir.join(format!("{stage}.ready")));
        if kill_at == Some(stage) {
            let _ = fs::remove_file(barrier_dir.join(format!("{stage}.release")));
        } else {
            release_barrier(&barrier_dir, stage);
        }
    }
    assert!(answer_card(&client, &bot_id, &card_id).await.ok);

    let (turn_status, tool_status) = if let Some(stage) = kill_at {
        let runtime = wait_for_barrier_ready(&barrier_dir, stage).await;
        sigkill_pid(runtime);
        wait_for_runtime_exit(runtime).await;
        release_barrier(&barrier_dir, stage);
        tokio::time::sleep(Duration::from_millis(120)).await;
        let recovered = poll_bot(&state_dir, &bot_id, |resp| {
            parse_cards(resp)
                .iter()
                .any(|c| c["kind"] == "error" && c["payload"]["cause"] == "interrupted")
        })
        .await;
        let summary = parse_cards(&recovered)
            .into_iter()
            .find(|c| c["kind"] == "error")
            .unwrap()["payload"]["summary"]
            .as_str()
            .unwrap()
            .to_owned();
        assert!(
            summary.contains("comment_issue") && summary.contains("was not retried automatically"),
            "the card must name the action whose outcome is unknown, got: {summary}"
        );
        ("interrupted", "uncertain")
    } else {
        poll_bot(&state_dir, &bot_id, |resp| {
            resp.items
                .iter()
                .any(|item| item.payload_json.contains("Comment handled."))
        })
        .await;
        ("done", "committed")
    };

    // The restarted Runtime must not run the action again when a device repeats the approval.
    let client = CliDaemonClient::connect(&state_dir, Duration::from_secs(5))
        .await
        .unwrap();
    assert!(!answer_card(&client, &bot_id, &card_id).await.ok);
    client.close();

    let conn = Connection::open(state_dir.join("bots.sqlite")).unwrap();
    let row: (String, String) = conn
        .query_row(
            "SELECT t.status, c.status FROM bot_turns t
             JOIN bot_tool_idempotency c ON c.turn_id = t.id WHERE t.id = ?1",
            [&sent.turn_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(row, (turn_status.to_owned(), tool_status.to_owned()));

    let posted = github.calls().len();
    daemon.stop();
    let _ = fs::remove_dir_all(&root);
    posted
}

/// The owner signs in again after the Runtime that opened the card was killed. The next one starts for
/// the sign-in, finds the turn that waits for it, and runs its call once.
#[tokio::test]
async fn sigkill_while_a_turn_waits_for_a_sign_in_keeps_the_wait() {
    let root = temp_dir("sigo-sigkill-sign-in");
    let state_dir = root.join("state");
    ensure_private_dir(&state_dir).unwrap();
    let github = FakeService::start(vec![FakeTool::read("list_issues", "#7 is open")]).await;
    install_fake_codex(
        &root,
        r#"#!/bin/sh
input=$(cat)
if printf '%s' "$input" | grep -q 'ToolResult list_issues'; then
  echo '{"method":"item/completed","params":{"item":{"type":"agentMessage","text":"Issues handled."}}}'
else
  # Only the Bot's grants authorize a call. The proposal catalog may list the same service.
  id=$(printf '%s' "$input" | sed -n '/<connections>/,/<\/connections>/s/.*"connectionId":"\([^"]*\)".*/\1/p')
  /usr/bin/curl -sS -o /dev/null -X POST "$SIGO_MCP_URL" -H "Content-Type: application/json" \
    -H "Authorization: Bearer $SIGO_MCP_TOKEN" \
    -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"connectors_call_tool","arguments":{"connectionId":"'"$id"'","toolName":"list_issues"}}}'
  echo '{"method":"item/completed","params":{"item":{"type":"agentMessage","text":"Waiting."}}}'
fi
"#,
    );
    let daemon = SpawnedDaemon::start(
        &root,
        &state_dir,
        &root.join("absent-core.sock"),
        &[
            ("SIGO_TEST_MODE", "1"),
            (
                "SIGO_CONNECTOR_SERVER_URLS",
                &format!(r#"{{"github":"{}"}}"#, github.url()),
            ),
        ],
    );
    let client = CliDaemonClient::connect(&state_dir, Duration::from_secs(5))
        .await
        .unwrap();
    let bot_id = setup_bot_with_codex(&client).await;
    let sign_in = async |token: &str, reconnect: Option<String>| {
        let request = ConnectConnectorTokenRequest {
            connector_id: "github".to_owned(),
            token: token.to_owned(),
            bot_id: Some(bot_id.clone()),
            grant_level: None,
            reconnect_connection_id: reconnect,
        };
        let done: ConnectConnectorTokenResponse = client
            .rpc()
            .unary(
                connectors_service::methods::CONNECT_CONNECTOR_TOKEN,
                &request,
                RpcCallOptions::default(),
            )
            .await
            .unwrap();
        done.connection.unwrap().id
    };
    let connection_id = sign_in("old-token", None).await;
    github.accept_only(&["new-token"]);

    let _: SendBotMessageResponse = client
        .rpc()
        .unary(
            bots_service::methods::SEND_BOT_MESSAGE,
            &SendBotMessageRequest {
                wanted_at: None,
                conversation_id: bot_id.clone(),
                bot_id: bot_id.clone(),
                text: "Which issues are open?".to_owned(),
                operation_id: "op_sign_in".to_owned(),
                untrusted_source: String::new(),
                opens_conversation: false,
                attachment_ids: Vec::new(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    let waits = |resp: &BotRead| {
        resp.active_turn_json.is_empty()
            && parse_cards(resp)
                .iter()
                .any(|card| card["kind"] == "connector" && card["status"] == "pending")
    };
    let parked = poll_bot(&state_dir, &bot_id, waits).await;
    assert_eq!(parked.needs_you_count, 1);
    let ran = || {
        let calls = github.calls();
        let new = |token: Option<&str>| token == Some("new-token");
        calls.iter().filter(|it| new(it.token.as_deref())).count()
    };
    assert_eq!(ran(), 0);

    let [runtime] = runtime_child_pids(daemon.pid)[..] else {
        panic!("one Runtime");
    };
    sigkill_pid(runtime);
    wait_for_runtime_exit(runtime).await;
    poll_bot(&state_dir, &bot_id, waits).await;

    assert_eq!(
        sign_in("new-token", Some(connection_id.clone())).await,
        connection_id
    );
    let done = poll_bot(&state_dir, &bot_id, |resp| {
        resp.items
            .iter()
            .any(|item| item.payload_json.contains("Issues handled."))
    })
    .await;
    let cards = parse_cards(&done);
    assert_eq!(cards.len(), 1, "{cards:?}");
    assert_eq!(cards[0]["answer"]["decision"], "done");
    assert_eq!(ran(), 1);

    client.close();
    daemon.stop();
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn approved_connector_action_runs_once() {
    assert_eq!(approve_github_comment(None).await, 1);
}

#[tokio::test]
async fn sigkill_before_an_approved_connector_action_never_runs_it() {
    assert_eq!(approve_github_comment(Some("before_tool_exec")).await, 0);
}

#[tokio::test]
async fn sigkill_after_an_approved_connector_action_never_runs_it_twice() {
    assert_eq!(
        approve_github_comment(Some("after_tool_exec_before_commit")).await,
        1
    );
}

/// Desktop waits for this push before it replaces a daemon that runs a Bot turn (ADR-0101).
#[tokio::test]
async fn the_daemon_pushes_the_start_and_the_end_of_a_bot_turn() {
    use sigo_protocol::environment::v1::HostActivity;

    let root = temp_dir("sigo-activity");
    let state_dir = root.join("state");
    ensure_private_dir(&state_dir).unwrap();
    let release = root.join("release");
    let script = format!(
        r#"#!/bin/sh
cat > /dev/null
while [ ! -f "{}" ]; do sleep 0.05; done
echo '{{"method":"item/completed","params":{{"item":{{"type":"agentMessage","text":"Done."}}}}}}'
"#,
        release.display()
    );
    install_fake_codex(&root, &script);
    let daemon = SpawnedDaemon::start(&root, &state_dir, &root.join("absent-core.sock"), &[]);
    let client = CliDaemonClient::connect(&state_dir, Duration::from_secs(5))
        .await
        .unwrap();
    let bot_id = setup_bot_with_codex(&client).await;

    let mut activity = client.watch_activity().await.unwrap();
    let limit = Duration::from_secs(20);
    let mut next = async || {
        tokio::time::timeout(limit, activity.recv())
            .await
            .expect("the daemon pushes a change")
            .unwrap()
            .unwrap()
            .activity()
    };
    assert_eq!(next().await, HostActivity::Idle);

    let _: SendBotMessageResponse = client
        .rpc()
        .unary(
            bots_service::methods::SEND_BOT_MESSAGE,
            &SendBotMessageRequest {
                wanted_at: None,
                conversation_id: bot_id.clone(),
                bot_id,
                text: "Take your time".to_owned(),
                operation_id: "op_activity_1".to_owned(),
                untrusted_source: String::new(),
                opens_conversation: false,
                attachment_ids: Vec::new(),
            },
            RpcCallOptions::default(),
        )
        .await
        .unwrap();
    assert_eq!(next().await, HostActivity::BotTurnRunning);
    let status = client.status(limit).await.unwrap();
    assert_eq!(status.activity(), HostActivity::BotTurnRunning);

    fs::write(&release, "go").unwrap();
    assert_eq!(next().await, HostActivity::Idle);
    let status = client.status(limit).await.unwrap();
    assert_eq!(status.activity(), HostActivity::Idle);

    client.close();
    daemon.stop();
    let _ = fs::remove_dir_all(&root);
}

mod deleting;
mod naming;
mod routine;
mod side;
