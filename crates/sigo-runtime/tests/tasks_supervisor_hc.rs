//! Integration tests for Bot Tasks, Delegation, Policy, Inbox, and `herdr-core` Run Supervision
//! against a real isolated `hc` (`herdr-core`) binary (SIGO-865).

#![cfg(unix)]

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, Instant};

use rusqlite::{Connection, params};
use serde_json::Value;
use sigo_channel::rpc::RpcClient;
use sigo_channel::session::{MuxSession, SessionOptions, SessionRole};
use sigo_protocol::bots::v1::{
    AnswerDecisionCardRequest, AnswerDecisionCardResponse, BotAvatar,
    CorrectDelegatedAnswerRequest, CorrectDelegatedAnswerResponse, CreateBotRequest,
    CreateBotResponse, CreateBotTaskRequest, CreateBotTaskResponse, GetBotInboxRequest,
    GetBotInboxResponse, GetBotRequest, GetBotResponse, ListBotTasksRequest, ListBotTasksResponse,
    ReplyDecisionCardRequest, ReplyDecisionCardResponse, UpdateBotPolicyRequest,
    UpdateBotPolicyResponse, UpdateBotTaskRequest, UpdateBotTaskResponse,
};
use sigo_protocol::{
    METHOD_BOTS_ANSWER_DECISION, METHOD_BOTS_CORRECT_DELEGATED, METHOD_BOTS_CREATE,
    METHOD_BOTS_CREATE_TASK, METHOD_BOTS_GET, METHOD_BOTS_GET_INBOX, METHOD_BOTS_LIST_TASKS,
    METHOD_BOTS_REPLY_DECISION, METHOD_BOTS_UPDATE_POLICY, METHOD_BOTS_UPDATE_TASK,
    METHOD_RUNTIME_INTERNAL_DRAIN, METHOD_RUNTIME_INTERNAL_IDLE_CHECK,
};
use sigo_runtime::{
    RuntimeDrainResponse, RuntimeHostConfig, RuntimeIdleCheckResponse, serve_runtime_unix_stream,
};
use tokio::net::UnixStream;
use uuid::Uuid;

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

struct IsolatedCore {
    hc_bin: PathBuf,
    core_dir: PathBuf,
    socket: PathBuf,
}

impl IsolatedCore {
    fn start(hc_bin: PathBuf, root: &Path) -> Self {
        let core_dir = root.join("core");
        sigo_store::ensure_private_dir(&core_dir).unwrap();
        let socket = core_dir.join("herdr.sock");
        let out = Command::new(&hc_bin)
            .args(["server", "start"])
            .env("HC_SOCKET", &socket)
            .env("HOME", &core_dir)
            .env("XDG_RUNTIME_DIR", &core_dir)
            .env("XDG_STATE_HOME", &core_dir)
            .output()
            .expect("spawn hc server start");
        assert!(
            out.status.success(),
            "hc server start failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        let deadline = Instant::now() + Duration::from_secs(10);
        while !socket.exists() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(25));
        }
        assert!(socket.exists(), "isolated hc socket did not appear");
        Self {
            hc_bin,
            core_dir,
            socket,
        }
    }
}

impl Drop for IsolatedCore {
    fn drop(&mut self) {
        let _ = Command::new(&self.hc_bin)
            .args(["server", "stop"])
            .env("HC_SOCKET", &self.socket)
            .env("HOME", &self.core_dir)
            .env("XDG_RUNTIME_DIR", &self.core_dir)
            .env("XDG_STATE_HOME", &self.core_dir)
            .output();
    }
}

fn write_core_selection(state_dir: &Path, socket: &Path) {
    let conn = Connection::open(state_dir.join("environment.sqlite")).unwrap();
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS core_selection (
            singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
            socket TEXT NOT NULL,
            selected_at INTEGER NOT NULL
        );",
    )
    .unwrap();
    conn.execute(
        "INSERT OR REPLACE INTO core_selection (singleton, socket, selected_at) VALUES (1, ?1, 1000)",
        params![socket.to_string_lossy().as_ref()],
    )
    .unwrap();
}

async fn poll_until<F, Fut, T>(timeout: Duration, mut f: F) -> T
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Option<T>>,
{
    let deadline = Instant::now() + timeout;
    loop {
        if let Some(val) = f().await {
            return val;
        }
        assert!(
            Instant::now() < deadline,
            "timed out waiting for expected condition"
        );
        tokio::time::sleep(Duration::from_millis(80)).await;
    }
}

#[tokio::test]
async fn bot_tasks_delegation_guardrails_worktree_lease_and_restart_recovery_with_real_hc() {
    let Some(hc_bin) = find_hc_binary() else {
        eprintln!("skipping real-hc Bot Tasks test: hc binary not found");
        return;
    };
    if std::env::var("HC_SOCKET")
        .ok()
        .is_some_and(|v| !v.trim().is_empty())
    {
        eprintln!("skipping real-hc Bot Tasks test: outer HC_SOCKET overrides isolated core");
        return;
    }

    let short_id = &Uuid::new_v4().simple().to_string()[..8];
    let root = PathBuf::from("/tmp").join(format!("sigo-thc-{short_id}"));
    let state_dir = root.join("state");
    let repo_dir = root.join("repo");
    sigo_store::ensure_private_dir(&state_dir).unwrap();
    fs::create_dir_all(&repo_dir).unwrap();

    // Initialize a real git repository so worktree isolation is exercised too.
    for args in [
        &["init"][..],
        &["config", "user.email", "test@sigo.sh"][..],
        &["config", "user.name", "Sigo Test"][..],
    ] {
        let status = Command::new("git")
            .arg("-C")
            .arg(&repo_dir)
            .args(args)
            .status()
            .unwrap();
        assert!(status.success());
    }
    fs::write(repo_dir.join("README.md"), "# Demo\n").unwrap();
    for args in [&["add", "."][..], &["commit", "-m", "init"][..]] {
        let status = Command::new("git")
            .arg("-C")
            .arg(&repo_dir)
            .args(args)
            .status()
            .unwrap();
        assert!(status.success());
    }

    let core = IsolatedCore::start(hc_bin, &root);
    write_core_selection(&state_dir, &core.socket);

    let (server_sock, client_sock) = UnixStream::pair().unwrap();
    let server_task = tokio::spawn(serve_runtime_unix_stream(
        server_sock,
        RuntimeHostConfig {
            state_dir: state_dir.clone(),
            environment_id: "env-hc-test".to_owned(),
            environment_name: Some("Test Mac".to_owned()),
        },
    ));
    let client_session = MuxSession::open_local_unix(
        client_sock,
        SessionRole::Initiator,
        SessionOptions::default(),
    )
    .unwrap();
    let rpc = Arc::new(RpcClient::new(client_session.clone()));

    // 1. Create Bot "Iris".
    let created_bot: CreateBotResponse = rpc
        .unary(
            METHOD_BOTS_CREATE,
            &CreateBotRequest {
                name: "Iris".to_owned(),
                preset: "issue-to-pr".to_owned(),
                avatar: Some(BotAvatar { seed: 1, tone: 1 }),
                responsibility: String::new(),
                runtime: "local".to_owned(),
                agent_driver: "claude-code".to_owned(),
                imports: None,
            },
            Default::default(),
        )
        .await
        .unwrap();
    let bot_id = created_bot.bot.unwrap().id;

    // 2. Write scripted coding-agent script emitting OSC 7501 states.
    let transcript = root.join("transcript.txt");
    let script = root.join("agent.py");
    fs::write(
        &script,
        format!(
            r#"import base64, sys, time
log = open({transcript:?}, "a", buffering=1)
b = lambda text: base64.b64encode(text.encode()).decode()
def osc(state, msg=None, kind=None):
    parts = ["app=claude", "state=" + state]
    if kind: parts.append("kind=" + kind)
    if msg: parts.append("msg=" + b(msg))
    sys.stdout.write("\x1b]7501;" + ":".join(parts) + "\x1b\\")
    sys.stdout.flush()
osc("working", "Starting")
time.sleep(0.15)
osc("blocked", "Install missing dev dependency vitest and run tests? (y/n)", "question")
log.write("STEP1=" + sys.stdin.readline().strip() + "\n")
osc("working", "Next")
time.sleep(0.15)
osc("blocked", "Chrome also fails intermittently on repro. Fix only Safari this time, or both?", "question")
log.write("STEP2=" + sys.stdin.readline().strip() + "\n")
log.write("STEP3=" + sys.stdin.readline().strip() + "\n")
log.write("STEP4=" + sys.stdin.readline().strip() + "\n")
osc("working", "Applying")
time.sleep(0.15)
osc("blocked", "Ready to run git merge origin/main and push to main?", "question")
log.write("STEP5=" + sys.stdin.readline().strip() + "\n")
osc("done", "Finished")
time.sleep(0.15)
sys.exit(0)
"#,
            transcript = transcript.to_string_lossy()
        ),
    )
    .unwrap();

    // 3. Create BotTask #1 inside the git repo -> verifies isolated worktree + real hc terminal.
    let task1_resp: CreateBotTaskResponse = rpc
        .unary(
            METHOD_BOTS_CREATE_TASK,
            &CreateBotTaskRequest {
                bot_id: bot_id.clone(),
                title: "Safari pay button unresponsive".to_owned(),
                source: "conversation".to_owned(),
                acceptance_criteria: vec!["Safari click opens modal".to_owned()],
                has_start_session: true,
                start_session: true,
                command: format!("python3 -u '{}'", script.display()),
                cwd: repo_dir.to_string_lossy().into_owned(),
            },
            Default::default(),
        )
        .await
        .unwrap();
    let task1: Value = serde_json::from_str(&task1_resp.task_json).unwrap();
    assert_eq!(task1["number"], 1);
    assert!(task1["activeTerminal"]["address"].is_string());

    // Verify active lease blocks idle exit while run is live!
    let idle_busy_raw = rpc
        .unary_bytes(
            METHOD_RUNTIME_INTERNAL_IDLE_CHECK,
            Vec::new(),
            Default::default(),
        )
        .await
        .unwrap();
    let idle_busy: RuntimeIdleCheckResponse = serde_json::from_slice(&idle_busy_raw).unwrap();
    assert!(!idle_busy.idle);
    assert!(idle_busy.active_leases >= 1);

    // 4. Wait for DelegatedAnswer + Question DecisionCard.
    let (del_id, question_card_id) = poll_until(Duration::from_secs(15), || {
        let rpc = rpc.clone();
        let bid = bot_id.clone();
        async move {
            let list: ListBotTasksResponse = rpc
                .unary(
                    METHOD_BOTS_LIST_TASKS,
                    &ListBotTasksRequest { bot_id: bid },
                    Default::default(),
                )
                .await
                .ok()?;
            let del_id = list.delegated_answers_json.first().and_then(|raw| {
                serde_json::from_str::<Value>(raw)
                    .ok()?
                    .get("id")?
                    .as_str()
                    .map(ToOwned::to_owned)
            })?;
            let q_id = list.decision_cards_json.iter().find_map(|raw| {
                let v: Value = serde_json::from_str(raw).ok()?;
                (v["kind"] == "question" && v["status"] == "pending")
                    .then(|| v["id"].as_str().map(ToOwned::to_owned))
                    .flatten()
            })?;
            Some((del_id, q_id))
        }
    })
    .await;

    // 5. Verify GetBot populates tasks_json & delegated_answers_json, and Inbox projects attention row.
    let fetched: GetBotResponse = rpc
        .unary(
            METHOD_BOTS_GET,
            &GetBotRequest {
                bot_id: bot_id.clone(),
                protocol_version: 2,
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert_eq!(fetched.tasks_json.len(), 1);
    assert_eq!(fetched.delegated_answers_json.len(), 1);

    let inbox: GetBotInboxResponse = rpc
        .unary(
            METHOD_BOTS_GET_INBOX,
            &GetBotInboxRequest {},
            Default::default(),
        )
        .await
        .unwrap();
    assert_eq!(inbox.entries_json.len(), 1);
    let inbox_entry: Value = serde_json::from_str(&inbox.entries_json[0]).unwrap();
    assert_eq!(inbox_entry["inboxGroup"], "attention");

    // 6. Correct delegated answer (STEP2), send quoted reply to Question card (STEP3), answer option 1 (STEP4).
    let corr: CorrectDelegatedAnswerResponse = rpc
        .unary(
            METHOD_BOTS_CORRECT_DELEGATED,
            &CorrectDelegatedAnswerRequest {
                bot_id: bot_id.clone(),
                delegated_answer_id: del_id,
                correction: "Use workspace vitest".to_owned(),
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert!(corr.routed_to_terminal);

    let reply: ReplyDecisionCardResponse = rpc
        .unary(
            METHOD_BOTS_REPLY_DECISION,
            &ReplyDecisionCardRequest {
                bot_id: bot_id.clone(),
                card_id: question_card_id.clone(),
                text: "Safari only please".to_owned(),
                operation_id: "op_reply_1".to_owned(),
                device_label: String::new(),
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert!(reply.routed_to_terminal);

    let ans_q: AnswerDecisionCardResponse = rpc
        .unary(
            METHOD_BOTS_ANSWER_DECISION,
            &AnswerDecisionCardRequest {
                bot_id: bot_id.clone(),
                card_id: question_card_id,
                expected_version: 1,
                answer_json: serde_json::json!({
                    "kind": "option",
                    "optionKey": "1",
                    "label": "Proceed with recommended option"
                })
                .to_string(),
                device_label: "Mac".to_owned(),
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert!(ans_q.ok);
    assert!(!ans_q.task_json.is_empty());

    // 7. Wait for merge_main Guardrail DecisionCard.
    let guardrail_card_id = poll_until(Duration::from_secs(15), || {
        let rpc = rpc.clone();
        let bid = bot_id.clone();
        async move {
            let list: ListBotTasksResponse = rpc
                .unary(
                    METHOD_BOTS_LIST_TASKS,
                    &ListBotTasksRequest { bot_id: bid },
                    Default::default(),
                )
                .await
                .ok()?;
            list.decision_cards_json.iter().find_map(|raw| {
                let v: Value = serde_json::from_str(raw).ok()?;
                (v["kind"] == "guardrail" && v["status"] == "pending")
                    .then(|| v["id"].as_str().map(ToOwned::to_owned))
                    .flatten()
            })
        }
    })
    .await;

    // 8. Simulate a Runtime restart while the supervised run is blocked at the guardrail!
    let drain_raw = rpc
        .unary_bytes(
            METHOD_RUNTIME_INTERNAL_DRAIN,
            Vec::new(),
            Default::default(),
        )
        .await
        .unwrap();
    let drain: RuntimeDrainResponse = serde_json::from_slice(&drain_raw).unwrap();
    assert!(drain.drained);
    server_task.await.unwrap().unwrap();
    client_session.close("restarting runtime");

    // Start fresh Runtime instance against the same `state_dir`!
    let (server_sock2, client_sock2) = UnixStream::pair().unwrap();
    let server_task2 = tokio::spawn(serve_runtime_unix_stream(
        server_sock2,
        RuntimeHostConfig {
            state_dir: state_dir.clone(),
            environment_id: "env-hc-test".to_owned(),
            environment_name: Some("Test Mac".to_owned()),
        },
    ));
    let client_session2 = MuxSession::open_local_unix(
        client_sock2,
        SessionRole::Initiator,
        SessionOptions::default(),
    )
    .unwrap();
    let rpc2 = Arc::new(RpcClient::new(client_session2.clone()));

    // Approve Guardrail after restart -> verifies recovered supervisor routes `"y"` and finishes task!
    let ans_g: AnswerDecisionCardResponse = rpc2
        .unary(
            METHOD_BOTS_ANSWER_DECISION,
            &AnswerDecisionCardRequest {
                bot_id: bot_id.clone(),
                card_id: guardrail_card_id,
                expected_version: 1,
                answer_json: serde_json::json!({ "decision": "approve" }).to_string(),
                device_label: "iPhone".to_owned(),
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert!(ans_g.ok);

    // Wait for Task #1 to finish (`done`) and transcript to contain all 5 steps!
    poll_until(Duration::from_secs(15), || {
        let rpc2 = rpc2.clone();
        let bid = bot_id.clone();
        async move {
            let list: ListBotTasksResponse = rpc2
                .unary(
                    METHOD_BOTS_LIST_TASKS,
                    &ListBotTasksRequest { bot_id: bid },
                    Default::default(),
                )
                .await
                .ok()?;
            let t: Value = serde_json::from_str(list.tasks_json.first()?).ok()?;
            (t["status"] == "done").then_some(())
        }
    })
    .await;

    let log_text = fs::read_to_string(&transcript).unwrap();
    assert!(log_text.contains("STEP1=yes"), "transcript: {log_text}");
    assert!(
        log_text.contains("STEP2=Use workspace vitest"),
        "transcript: {log_text}"
    );
    assert!(
        log_text.contains("STEP3=Safari only please"),
        "transcript: {log_text}"
    );
    assert!(log_text.contains("STEP4=1"), "transcript: {log_text}");
    assert!(log_text.contains("STEP5=y"), "transcript: {log_text}");

    // Mark Task #1 read & update Bot policy.
    let task1_id = task1["id"].as_str().unwrap().to_owned();
    let marked: UpdateBotTaskResponse = rpc2
        .unary(
            METHOD_BOTS_UPDATE_TASK,
            &UpdateBotTaskRequest {
                bot_id: bot_id.clone(),
                task_id: task1_id,
                action: "mark_read".to_owned(),
                status: String::new(),
                has_criteria: false,
                criteria_json: vec![],
            },
            Default::default(),
        )
        .await
        .unwrap();
    let marked_task: Value = serde_json::from_str(&marked.task_json).unwrap();
    assert_eq!(marked_task["read"], true);

    let policy_resp: UpdateBotPolicyResponse = rpc2
        .unary(
            METHOD_BOTS_UPDATE_POLICY,
            &UpdateBotPolicyRequest {
                bot_id: bot_id.clone(),
                autonomy_level: "ask_everything".to_owned(),
                has_guardrails: false,
                guardrails: vec![],
            },
            Default::default(),
        )
        .await
        .unwrap();
    assert_eq!(policy_resp.bot.unwrap().autonomy_level, "ask_everything");

    // Once all runs finished, Runtime returns to idle (`idle: true, active_leases: 0`)!
    let idle_done_raw = rpc2
        .unary_bytes(
            METHOD_RUNTIME_INTERNAL_IDLE_CHECK,
            Vec::new(),
            Default::default(),
        )
        .await
        .unwrap();
    let idle_done: RuntimeIdleCheckResponse = serde_json::from_slice(&idle_done_raw).unwrap();
    assert!(idle_done.idle, "expected idle=true, got {idle_done:?}");
    assert_eq!(idle_done.active_leases, 0);

    let _ = rpc2
        .unary_bytes(
            METHOD_RUNTIME_INTERNAL_DRAIN,
            Vec::new(),
            Default::default(),
        )
        .await;
    server_task2.await.unwrap().unwrap();
    client_session2.close("done");
    drop(core);
    let _ = fs::remove_dir_all(&root);
}
