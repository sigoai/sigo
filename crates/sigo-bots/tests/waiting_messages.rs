//! A message that no model can answer now waits, and goes on once when it can (SIGO-1582, ADR-0133).

#![cfg(unix)]

mod common;

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::connector_bot::{CONNECTION, FakeConnectors, READ_TOOL, eventually};
use common::{FakeActivity, SavedSocket, clock};
use serde_json::{Value, json};
use sigo_bots::{
    BOT_CONVERSATION_PROTOCOL_VERSION, BotsServiceState, BotsStore, ChatMessage, ChatTarget,
    Config, ConnectorsPort, DirectReply, ModelAccessPort,
};
use sigo_model_access::{ModelReadiness, ModelReadinessFix, ModelTargetError, ResolvedModelTarget};
use sigo_protocol::bots::v1::change_waiting_messages_request::{
    Cancel, Change, Edit, EndEdit, StartEdit, StillWanted, UndoCancel,
};
use sigo_protocol::bots::v1::{
    BotAvatar, BotConversationItem, BotMessageWait, ChangeWaitingMessagesRequest,
    ChangeWaitingMessagesResponse, CreateBotRequest, GetBotConversationRequest, GetBotRequest,
    ListBotConversationsRequest, SaveBotDocumentRequest, SendBotMessageRequest, UpdateBotRequest,
};
use sigo_types::BoxFuture;
use sigo_types::id::{BotId, CredentialId, ModelId};
use sigo_types::time::{Clock, FakeClock, UnixMs};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;
use uuid::Uuid;

/// Plays Claude Code. Each message takes the next list of steps in `runs`, and answers without one. What
/// it was prompted with is in `prompts`.
const CLAUDE: &str = r#"#!/usr/bin/env python3
import json, os, sys, time, urllib.request, uuid
here = os.path.dirname(os.path.abspath(__file__))
flags = dict(zip(sys.argv, sys.argv[1:]))
session = flags.get("--resume") or str(uuid.uuid4())
tools, servers = [], []
def emit(**event):
    print(json.dumps({**event, "session_id": session}), flush=True)
def post(method, params):
    with open(flags["--mcp-config"]) as file:
        server = json.load(file)["mcpServers"]["sigo"]
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    headers = {"Content-Type": "application/json", "Authorization": server["headers"]["Authorization"]}
    return json.load(urllib.request.urlopen(urllib.request.Request(server["url"], body, headers)))
if "--mcp-config" in flags:
    tools = ["mcp__sigo__" + tool["name"] for tool in post("tools/list", {})["result"]["tools"]]
    servers = [{"name": "sigo", "status": "connected"}]
for line in sys.stdin:
    event = json.loads(line)
    if event["type"] != "user":
        continue
    prompt = "".join(block.get("text", "") for block in event["message"]["content"])
    with open(os.path.join(here, "prompts"), "a") as log:
        log.write(json.dumps(prompt) + "\n")
    emit(type="system", subtype="init", mcp_servers=servers, tools=tools, permissionMode="default")
    steps = [{"say": "Done."}]
    for name in sorted(os.listdir(os.path.join(here, "runs"))):
        try:
            os.rename(os.path.join(here, "runs", name), os.path.join(here, name))
        except FileNotFoundError:
            continue
        with open(os.path.join(here, name)) as file:
            steps = json.load(file)
        break
    said, used = "", {}
    for step in steps:
        if "fill" in step:
            emit(type="assistant", message={"id": "msg_0", "content": [], "usage": {"input_tokens": step["fill"]}})
            used = {"modelUsage": {"claude": {"contextWindow": step.get("window", 4000)}}}
        if "call" in step:
            post("tools/call", {"name": step["call"], "arguments": step["with"]})
        if "say" in step:
            said = step["say"]
            emit(type="stream_event", event={"type": "message_start", "message": {"id": "msg_1"}})
            delta = {"type": "text_delta", "text": said}
            emit(type="stream_event", event={"type": "content_block_delta", "index": 0, "delta": delta})
        if "wait" in step:
            while not os.path.exists(os.path.join(here, step["wait"])):
                time.sleep(0.02)
        if "fail" in step:
            emit(type="result", subtype="error", is_error=True, result=step["fail"], resetsAt=step.get("resetsAt"))
            break
    else:
        emit(type="result", subtype="success", is_error=False, result=said, **used)
"#;

/// The turns of Codex, whose one process holds every conversation. Steps are like those of Claude Code.
const CODEX_TURN: &str = r#"#!/usr/bin/env python3
import json, os, sys, urllib.request
here = os.path.dirname(os.path.abspath(__file__))
def emit(method, **params):
    print(json.dumps({"method": method, "params": params}), flush=True)
with open(os.path.join(here, "prompts"), "a") as log:
    log.write(json.dumps(sys.stdin.read()) + "\n")
steps = [{"say": "Done."}]
for name in sorted(os.listdir(os.path.join(here, "runs"))):
    os.rename(os.path.join(here, "runs", name), os.path.join(here, name))
    with open(os.path.join(here, name)) as file:
        steps = json.load(file)
    break
for step in steps:
    if "call" in step:
        call = {"name": step["call"], "arguments": step["with"]}
        body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": call}).encode()
        headers = {"Content-Type": "application/json", "Authorization": "Bearer " + os.environ["SIGO_MCP_TOKEN"]}
        item = {"type": "mcpToolCall", "server": "sigo", "tool": step["call"]}
        emit("item/started", item=item)
        urllib.request.urlopen(urllib.request.Request(os.environ["SIGO_MCP_URL"], body, headers)).read()
        emit("item/completed", item=item)
    if "write" in step:
        emit("item/started", item={"type": "agentMessage", "id": "cut", "text": ""})
        emit("item/agentMessage/delta", itemId="cut", delta=step["write"])
    if "limits" in step:
        emit("account/rateLimits/updated", rateLimits=step["limits"])
    if "say" in step:
        emit("item/completed", item={"type": "agentMessage", "id": "said", "text": step["say"]})
    if "fail" in step:
        error = {"message": step["fail"], "codexErrorInfo": step["info"]}
        emit("turn/completed", turn={"status": "failed", "error": error})
"#;

/// Knows of the model what the Runtime is told, as Model access does.
struct Access {
    plan: &'static str,
    executable: PathBuf,
    now: Mutex<ModelReadiness>,
    /// The owner chose another model. What a turn still meets with the one before says nothing of it.
    switched: AtomicBool,
    /// The plans that were reported as used up.
    used_up: Mutex<Vec<String>>,
    looks: AtomicUsize,
}

fn ready() -> ModelReadiness {
    ModelReadiness {
        state: "ready".to_owned(),
        coding_plan: "claude-code".to_owned(),
        ..Default::default()
    }
}

fn blocked(state: &str, fix: Option<ModelReadinessFix>) -> ModelReadiness {
    ModelReadiness {
        state: state.to_owned(),
        fix,
        ..ready()
    }
}

fn limit(resets_at: Option<i64>) -> ModelReadiness {
    blocked(
        "limit_reached",
        Some(ModelReadinessFix::WaitForReset { resets_at }),
    )
}

impl Access {
    fn set(&self, readiness: ModelReadiness) {
        *self.now.lock().unwrap() = readiness;
    }
}

impl ModelAccessPort for Access {
    fn auto_assign_ready_coding_plan<'a>(&'a self, _: &'a BotId) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }
    fn model_readiness<'a>(&'a self, _: &'a BotId) -> BoxFuture<'a, ModelReadiness> {
        Box::pin(async { self.now.lock().unwrap().clone() })
    }
    fn resolve_model_target<'a>(
        &'a self,
        _: &'a BotId,
    ) -> BoxFuture<'a, Result<ResolvedModelTarget, ModelTargetError>> {
        Box::pin(async {
            let (model, plan) = if self.switched.load(Ordering::SeqCst) {
                ("other", "other-plan")
            } else {
                ("default", self.plan)
            };
            let adapter = match self.plan {
                "codex" => "codex-app-server",
                _ => "claude-agent-sdk",
            };
            Ok(ResolvedModelTarget::SubscriptionCli {
                adapter: adapter.to_owned(),
                cli_kind: plan.to_owned(),
                executable_path: self.executable.to_string_lossy().into_owned(),
                model_id: model.parse().unwrap(),
                effort: None,
                sees_images: false,
            })
        })
    }
    fn report_cli_quota_exhausted<'a>(
        &'a self,
        plan: &'a str,
        _: Option<&'a ModelId>,
        _: &'a str,
        resets_at: Option<UnixMs>,
        _: Vec<BotId>,
    ) -> BoxFuture<'a, ()> {
        self.used_up.lock().unwrap().push(plan.to_owned());
        if !self.switched.load(Ordering::SeqCst) {
            self.set(limit(resets_at.map(|at| at.0)));
        }
        Box::pin(async {})
    }
    fn report_credential_runtime_failure<'a>(
        &'a self,
        _: &'a CredentialId,
        _: &'a str,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }
    fn report_credential_limit<'a>(
        &'a self,
        _: &'a CredentialId,
        _: &'a str,
        _: Option<UnixMs>,
        _: Vec<BotId>,
    ) -> BoxFuture<'a, ()> {
        Box::pin(async {})
    }
    fn report_cli_signed_out<'a>(&'a self, _: &'a str) -> BoxFuture<'a, ()> {
        self.set(blocked("sign_in_required", None));
        Box::pin(async {})
    }
    fn refresh_host_runtimes(&self, _: bool) -> BoxFuture<'_, ()> {
        self.looks.fetch_add(1, Ordering::SeqCst);
        Box::pin(async {})
    }
}

struct Talk {
    root: PathBuf,
    state: Arc<BotsServiceState>,
    access: Arc<Access>,
    connectors: Arc<FakeConnectors>,
    clock: Arc<FakeClock>,
    bot: String,
    runs: AtomicUsize,
}

impl Drop for Talk {
    fn drop(&mut self) {
        self.state.shutdown();
        let _ = fs::remove_dir_all(&self.root);
    }
}

async fn open(
    root: &std::path::Path,
    access: &Arc<Access>,
    connectors: &Arc<FakeConnectors>,
    clock: &Arc<FakeClock>,
) -> Arc<BotsServiceState> {
    let state_dir = root.join("state");
    let connectors: Arc<dyn ConnectorsPort> = Arc::<FakeConnectors>::clone(connectors);
    let config = Config::new(
        &state_dir,
        "env-waits".parse().unwrap(),
        Some("Waiting Mac".to_owned()),
        BotsStore::open_in_state_dir(&state_dir).await.unwrap(),
        Arc::new(FakeActivity::new()),
        CancellationToken::new(),
        CancellationToken::new(),
        TaskTracker::new(),
        Arc::new(SavedSocket(None)),
    )
    .with_clock(Arc::<FakeClock>::clone(clock))
    .with_model_access(Arc::<Access>::clone(access))
    .with_connectors(connectors);
    Arc::new(BotsServiceState::open(config).await.unwrap())
}

impl Talk {
    async fn new() -> Self {
        Self::on("claude-code").await
    }

    async fn on(plan: &'static str) -> Self {
        let root = std::env::temp_dir().join(format!("sigo-bots-waits-{}", Uuid::new_v4()));
        sigo_store::ensure_private_dir(&root.join("state")).unwrap();
        fs::create_dir(root.join("runs")).unwrap();
        let executable = if plan == "codex" {
            common::install_codex(&root, CODEX_TURN)
        } else {
            let executable = root.join("claude");
            fs::write(&executable, CLAUDE).unwrap();
            fs::set_permissions(&executable, fs::Permissions::from_mode(0o755)).unwrap();
            executable
        };
        let access = Arc::new(Access {
            plan,
            executable,
            now: Mutex::new(ready()),
            switched: AtomicBool::new(false),
            used_up: Mutex::default(),
            looks: AtomicUsize::new(0),
        });
        let (connectors, clock) = (Arc::new(FakeConnectors::default()), clock());
        let state = open(&root, &access, &connectors, &clock).await;
        let created = state.create_bot(CreateBotRequest {
            name: "Iris".to_owned(),
            preset: "blank".to_owned(),
            avatar: Some(BotAvatar { seed: 1, tone: 1 }),
            runtime: "local".to_owned(),
            agent_driver: plan.to_owned(),
            ..Default::default()
        });
        let bot = created.await.unwrap().bot.unwrap().id;
        Self {
            root,
            state,
            access,
            connectors,
            clock,
            bot,
            runs: AtomicUsize::new(0),
        }
    }

    /// The Runtime ends and another one starts.
    async fn restart(&mut self) {
        self.state.shutdown();
        self.state = open(&self.root, &self.access, &self.connectors, &self.clock).await;
    }

    /// What the program does with the next message that has no steps yet.
    fn next_run(&self, steps: &Value) {
        let number = self.runs.fetch_add(1, Ordering::SeqCst);
        let path = self.root.join("runs").join(format!("run-{number:03}"));
        let draft = self.root.join("draft");
        fs::write(&draft, steps.to_string()).unwrap();
        fs::rename(draft, path).unwrap();
    }

    fn prompts(&self) -> Vec<String> {
        let log = fs::read_to_string(self.root.join("prompts")).unwrap_or_default();
        log.lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }

    async fn prompted(&self, times: usize) -> String {
        eventually(&format!("prompt {times}"), async || {
            self.prompts().get(times - 1).cloned()
        })
        .await
    }

    async fn say(&self, text: &str) -> BotConversationItem {
        self.say_again(text, None).await
    }

    /// Sends what waited on a device of the owner, who wants it since `wanted_at`.
    async fn say_again(&self, text: &str, wanted_at: Option<i64>) -> BotConversationItem {
        let sent = self.state.turns.send_message(SendBotMessageRequest {
            wanted_at,
            conversation_id: self.bot.clone(),
            bot_id: self.bot.clone(),
            text: text.to_owned(),
            operation_id: format!("op {text}"),
            ..Default::default()
        });
        sent.await.unwrap().user_item.unwrap()
    }

    async fn read(&self) -> (Vec<BotConversationItem>, Vec<BotMessageWait>) {
        let request = GetBotConversationRequest {
            bot_id: self.bot.clone(),
            conversation_id: self.bot.clone(),
        };
        let read = self.state.get_bot_conversation(&request).await.unwrap();
        (read.items, read.waits)
    }

    async fn waits(&self) -> Vec<BotMessageWait> {
        self.read().await.1
    }

    async fn wait_is(&self, what: &str, fits: impl Fn(&BotMessageWait) -> bool) -> BotMessageWait {
        eventually(what, async || self.waits().await.into_iter().find(&fits)).await
    }

    /// What the owner reads after the greeting: messages with `>`, answers, and the code of a notice.
    async fn reads(&self) -> Vec<String> {
        let (items, _) = self.read().await;
        let lines = items
            .into_iter()
            .filter_map(|item| match item.kind.as_str() {
                "user_message" => Some(format!("> {}", item.text)),
                "assistant_message" => Some(item.parts[0].text.clone()),
                "canceled_message" => Some(format!("x {}", item.text)),
                "system_notice" => Some(format!("[{}]", item.code)),
                _ => None,
            });
        lines.skip(2).collect()
    }

    async fn reads_at_last(&self, lines: &[&str]) {
        eventually(&format!("{lines:?}"), async || {
            (self.reads().await == lines && self.waits().await.is_empty()).then_some(())
        })
        .await;
    }

    /// The cards about a failure.
    async fn cards(&self) -> Vec<Value> {
        let request = GetBotRequest {
            bot_id: self.bot.clone(),
            protocol_version: BOT_CONVERSATION_PROTOCOL_VERSION,
        };
        let cards = self
            .state
            .get_bot(&request)
            .await
            .unwrap()
            .decision_cards_json;
        let cards = cards.iter().map(|raw| serde_json::from_str(raw).unwrap());
        cards
            .filter(|card: &Value| card["kind"] == "error")
            .collect()
    }

    async fn is_ready(&self) {
        self.access.set(ready());
        self.state.model_access_changed().await;
    }

    async fn change(
        &self,
        items: &[&BotConversationItem],
        change: Change,
    ) -> ChangeWaitingMessagesResponse {
        self.state
            .turns
            .change_waiting(ChangeWaitingMessagesRequest {
                bot_id: self.bot.clone(),
                conversation_id: self.bot.clone(),
                item_ids: items.iter().map(|item| item.id.clone()).collect(),
                change: Some(change),
            })
            .await
            .unwrap()
    }

    async fn update(&self, action: &str) {
        let request = UpdateBotRequest {
            bot_id: self.bot.clone(),
            action: action.to_owned(),
            ..Default::default()
        };
        self.state.update_bot(&request).await.unwrap();
    }

    fn hours_pass(&self, hours: u64) {
        self.clock.advance(Duration::from_secs(hours * 3600));
    }
}

fn edit(text: &str) -> Change {
    Change::Edit(Edit {
        text: text.to_owned(),
    })
}

/// Time for something that must not happen.
async fn a_moment() {
    tokio::time::sleep(Duration::from_millis(300)).await;
}

#[tokio::test]
async fn a_message_waits_for_each_reason_and_is_answered_when_it_is_over() {
    let talk = Talk::new().await;
    let fix = |kind: &str| match kind {
        "sign_in_required" => Some(ModelReadinessFix::SignIn {
            coding_plan: "claude-code".to_owned(),
            command: String::new(),
        }),
        _ => None,
    };
    let no_credit = Some(ModelReadinessFix::AddCredit {
        credential_id: None,
        provider_name: "DeepSeek".to_owned(),
        billing_url: String::new(),
    });
    let mut lines = Vec::new();
    for (number, (readiness, reason)) in [
        (limit(Some(7)), "limit"),
        (
            blocked("sign_in_required", fix("sign_in_required")),
            "sign_in",
        ),
        (blocked("not_found", None), "not_installed"),
        (blocked("no_model", None), "no_model"),
        (blocked("credential_rejected", None), "key_rejected"),
        (blocked("limit_reached", no_credit), "no_credit"),
    ]
    .into_iter()
    .enumerate()
    {
        talk.access.set(readiness);
        let sent = talk.say(reason).await;
        let [wait] = &talk.waits().await[..] else {
            panic!("{reason} waits once");
        };
        assert_eq!(wait.reason, reason);
        assert!(!wait.asks);
        assert_eq!(wait.messages.len(), 1);
        assert_eq!(wait.messages[0].item_id, sent.id);
        assert!(wait.messages[0].can_edit);
        assert_eq!(wait.resets_at, (reason == "limit").then_some(7));
        assert_eq!(wait.since, talk.clock.now().0);
        assert_eq!(talk.prompts().len(), number, "no model was asked");

        talk.is_ready().await;
        lines.extend([format!("> {reason}"), "Done.".to_owned()]);
        let expected: Vec<&str> = lines.iter().map(String::as_str).collect();
        talk.reads_at_last(&expected).await;
        assert_eq!(talk.prompts().len(), number + 1);
    }

    talk.update("pause").await;
    talk.say("paused").await;
    assert_eq!(talk.waits().await[0].reason, "paused");
    talk.update("resume").await;
    talk.prompted(7).await;
}

#[tokio::test]
async fn the_reason_follows_what_holds_the_bot_back_now() {
    let talk = Talk::new().await;
    talk.access.set(limit(None));
    talk.say("Hello").await;
    talk.access.set(blocked("no_model", None));
    talk.state.model_access_changed().await;
    assert_eq!(talk.waits().await[0].reason, "no_model");
    talk.update("pause").await;
    assert_eq!(talk.waits().await[0].reason, "paused");
    talk.is_ready().await;
    assert_eq!(talk.waits().await[0].reason, "paused");
    talk.update("resume").await;
    talk.reads_at_last(&["> Hello", "Done."]).await;
}

fn list_issues() -> Value {
    json!({
        "call": "connectors_call_tool",
        "with": { "connectionId": CONNECTION, "toolName": READ_TOOL, "args": {} },
    })
}

/// The tool ran, so it does not run again. The owner read the text while it was written, so it stays, and
/// the model is told to go on after it.
#[tokio::test]
async fn a_turn_that_meets_the_limit_halfway_goes_on_from_there() {
    let talk = Talk::new().await;
    let resets_at = talk.clock.now().0 + 3_600_000;
    let meets = json!({ "fail": "You've hit your usage limit", "resetsAt": resets_at });
    let steps = json!([list_issues(), { "say": "I found three issues." }, meets]);
    goes_on_after_the_limit(talk, &steps, resets_at).await;
}

/// The same in the middle of a message, which Codex never completes.
#[tokio::test]
async fn codex_goes_on_from_the_text_at_which_it_met_the_limit() {
    let talk = Talk::on("codex").await;
    let resets_at = talk.clock.now().0 / 1000 + 3600;
    let used =
        json!({ "limitId": "codex", "primary": { "usedPercent": 100, "resetsAt": resets_at } });
    let steps = json!([
        list_issues(),
        { "write": "I found three issues." },
        { "limits": used },
        { "fail": "You are out.", "info": "usageLimitExceeded" },
    ]);
    goes_on_after_the_limit(talk, &steps, resets_at * 1000).await;
}

async fn goes_on_after_the_limit(talk: Talk, steps: &Value, resets_at: i64) {
    talk.next_run(steps);
    let first = talk.say("Look at the issues").await;
    let wait = talk
        .wait_is("the limit", |wait| wait.reason == "limit")
        .await;
    assert_eq!(wait.resets_at, Some(resets_at));
    assert!(!wait.messages[0].can_edit, "the Bot acted on these words");
    assert!(!talk.change(&[&first], edit("Something else")).await.applied);
    let shown = ["> Look at the issues", "I found three issues."];
    assert_eq!(talk.reads().await, shown);
    // What is written now joins the wait, and can change.
    let later = talk.say("And the pull requests").await;
    let wait = &talk.waits().await[0];
    assert_eq!(wait.messages[1].item_id, later.id);
    assert!(wait.messages[1].can_edit);

    talk.is_ready().await;
    let prompt = talk.prompted(2).await;
    for words in [
        "Look at the issues",
        "linear_list_issues finished",
        "I found three issues.",
        "Do not repeat any of it.",
        "And the pull requests",
    ] {
        assert_eq!(prompt.matches(words).count(), 1, "{words}: {prompt}");
    }
    talk.reads_at_last(&[shown[0], shown[1], "> And the pull requests", "Done."])
        .await;
    assert_eq!(talk.connectors.executed().len(), 1);
}

/// The line about now ends with the turn that meets its limit, and comes back when it goes on.
#[tokio::test]
async fn nothing_is_said_about_now_while_a_turn_waits() {
    let talk = Talk::new().await;
    let mut events = talk.state.subscribe_events();
    talk.next_run(&json!([list_issues(), { "fail": "usage limit" }]));
    let asked = talk.say("Look at the issues").await;
    talk.wait_is("the limit", |wait| wait.reason == "limit")
        .await;
    assert_eq!(
        common::said_steps(&mut events),
        ["Reading Linear", "Thinking"]
    );
    let at_work = async || {
        let request = GetBotConversationRequest {
            bot_id: talk.bot.clone(),
            conversation_id: talk.bot.clone(),
        };
        let read = talk.state.get_bot_conversation(&request).await.unwrap();
        !read.active_turn_json.is_empty()
    };
    assert!(!at_work().await);
    assert_eq!(talk.state.unread_replies(0).await.unwrap(), []);

    talk.is_ready().await;
    talk.reads_at_last(&["> Look at the issues", "Done."]).await;
    let replies = talk.state.unread_replies(0).await.unwrap();
    assert_eq!(replies.len(), 1);
    assert_eq!(replies[0].turn_id.as_str(), asked.turn_id);
}

#[tokio::test]
async fn a_memory_that_changes_while_a_message_waits_is_learned_once() {
    let talk = Talk::new().await;
    let remembers = async |note: &str| {
        let saved = talk.state.save_document(SaveBotDocumentRequest {
            bot_id: talk.bot.clone(),
            kind: "memory".to_owned(),
            content: format!("# Memory\n\n- {note}\n"),
        });
        saved.await.unwrap();
    };
    remembers("Ken is away").await;
    talk.say("First").await;
    assert!(talk.prompted(1).await.contains("- Ken is away"));
    talk.reads_at_last(&["> First", "Done."]).await;

    // The message waits before any model saw it, and the session goes on.
    talk.access.set(limit(None));
    talk.say("Second").await;
    talk.wait_is("a wait", |_| true).await;
    remembers("Ada reviews").await;
    talk.is_ready().await;
    let second = talk.prompted(2).await;
    assert!(!second.contains("<system>"), "{second}");
    let (gone, new) = second.split_once("new or corrected").unwrap();
    assert!(gone.contains("- Ken is away\n") && new.contains("- Ada reviews\n"));
    talk.reads_at_last(&["> First", "Done.", "> Second", "Done."])
        .await;

    // The model meets the limit with the message, so the session is not used again.
    talk.next_run(&json!([{"fail": "You've hit your usage limit"}]));
    talk.say("Third").await;
    assert!(!talk.prompted(3).await.contains("memory_update"));
    talk.wait_is("a wait", |_| true).await;
    remembers("Bo reviews").await;
    talk.is_ready().await;
    let again = talk.prompted(4).await;
    assert!(again.contains("<memory>\n# Memory\n\n- Bo reviews\n</memory>"));
    assert!(!again.contains("memory_update") && !again.contains("Ada"));
    eventually("the answer", async || {
        talk.waits().await.is_empty().then_some(())
    })
    .await;
    talk.say("Fourth").await;
    let fourth = talk.prompted(5).await;
    assert!(!fourth.contains("<system>") && !fourth.contains("memory_update"));
}

/// A recap keeps the words of a note that was taken out since. Nothing else tells the new session.
#[tokio::test]
async fn a_note_that_left_the_memory_does_not_come_back_with_a_recap() {
    let talk = Talk::new().await;
    let remembers = async |notes: &str| {
        let saved = talk.state.save_document(SaveBotDocumentRequest {
            bot_id: talk.bot.clone(),
            kind: "memory".to_owned(),
            content: format!("# Memory\n\n{notes}"),
        });
        saved.await.unwrap();
    };
    remembers("- Ken is away until January 12\n- Ada reviews\n").await;
    talk.say("First").await;
    talk.reads_at_last(&["> First", "Done."]).await;

    let db = rusqlite::Connection::open(talk.root.join("state/bots.sqlite")).unwrap();
    db.execute(
        "INSERT OR REPLACE INTO bot_compaction_mirror (bot_id, conversation_id, compaction_epoch,
            summary, constraints_json, compacted_through_seq, tainted, updated_at)
         SELECT bot_id, conversation_id, 1,
            'They talked about the team. Ken is away until January 12. Ada reviews.', '[]', MAX(seq), 0, 5
         FROM bot_conversation_items WHERE conversation_id = ?1",
        [&talk.bot],
    )
    .unwrap();
    remembers("- Ada reviews\n").await;
    talk.say("Second").await;
    let second = talk.prompted(2).await;
    assert!(second.contains("<system>") && second.contains("They talked about the team."));
    let (_, told) = second.split_once("no longer hold").unwrap();
    assert!(told.contains("- Ken is away until January 12\n"), "{told}");
    assert!(!told.contains("- Ada reviews"), "{told}");
    talk.reads_at_last(&["> First", "Done.", "> Second", "Done."])
        .await;

    // The session has read it.
    talk.say("Third").await;
    let third = talk.prompted(3).await;
    assert!(!third.contains("<system>") && !third.contains("no longer hold"));
}

#[tokio::test]
async fn stopping_half_done_work_keeps_it_and_the_message_after_it() {
    let talk = Talk::new().await;
    talk.next_run(&json!([list_issues(), { "fail": "usage limit" }]));
    let first = talk.say("First").await;
    talk.wait_is("the limit", |wait| wait.reason == "limit")
        .await;
    talk.say("Second").await;
    assert!(
        talk.change(&[&first], Change::Cancel(Cancel {}))
            .await
            .applied
    );
    let wait = &talk.waits().await[0];
    assert_eq!(wait.reason, "limit");
    assert_eq!(wait.messages.len(), 1);

    talk.is_ready().await;
    talk.reads_at_last(&["> First", "[stopped]", "> Second", "Done."])
        .await;
}

#[tokio::test]
async fn a_cli_that_is_signed_out_is_told_to_model_access() {
    let talk = Talk::new().await;
    talk.next_run(&json!([{ "fail": "Not logged in. Please run /login" }]));
    talk.say("Hello").await;
    let wait = talk
        .wait_is("the sign-in", |wait| wait.reason == "sign_in")
        .await;
    assert!(wait.messages[0].can_edit, "nothing was done for it");
    // Somebody signs in outside of Sigo, and Sigo looks by itself.
    talk.access.set(ready());
    talk.clock.advance(Duration::from_secs(61));
    talk.say("Are you there?").await;
    talk.prompted(2).await;
}

#[tokio::test]
async fn a_sign_in_a_timer_and_a_restart_together_start_it_once() {
    let mut talk = Talk::new().await;
    talk.access.set(limit(None));
    talk.say("Once").await;
    talk.restart().await;
    assert_eq!(talk.waits().await[0].reason, "limit");

    talk.access.set(ready());
    let state = Arc::clone(&talk.state);
    let told = (0..16).map(|_| {
        let state = Arc::clone(&state);
        tokio::spawn(async move { state.model_access_changed().await })
    });
    let told: Vec<_> = told.collect();
    talk.update("resume").await;
    for one in told {
        one.await.unwrap();
    }
    talk.reads_at_last(&["> Once", "Done."]).await;
    a_moment().await;
    assert_eq!(talk.prompts().len(), 1);

    talk.restart().await;
    a_moment().await;
    assert_eq!(talk.prompts().len(), 1);
    assert_eq!(talk.reads().await, ["> Once", "Done."]);
}

#[tokio::test]
async fn several_messages_wait_together_and_each_can_change() {
    let talk = Talk::new().await;
    talk.access.set(limit(None));
    let first = talk.say("First").await;
    let second = talk.say("Second").await;
    let third = talk.say("Third").await;
    let changed = talk.change(&[&second], edit("Second, better")).await;
    assert!(changed.applied);
    assert_eq!(changed.items[0].id, second.id);
    assert_eq!(changed.items[0].seq, second.seq, "it keeps its place");
    assert!(
        talk.change(&[&first], Change::Cancel(Cancel {}))
            .await
            .applied
    );
    assert_eq!(talk.waits().await[0].messages.len(), 2);
    assert!(
        talk.change(&[&first], Change::UndoCancel(UndoCancel {}))
            .await
            .applied
    );
    assert_eq!(talk.waits().await[0].messages.len(), 3);
    assert!(
        talk.change(&[&third], Change::Cancel(Cancel {}))
            .await
            .applied
    );

    talk.is_ready().await;
    let prompt = talk.prompted(1).await;
    assert!(prompt.contains("First") && prompt.contains("Second, better"));
    assert!(!prompt.contains("Third"), "{prompt}");
    talk.reads_at_last(&["> First", "> Second, better", "x Third", "Done."])
        .await;
    // The Bot has them by now.
    assert!(!talk.change(&[&second], edit("Too late")).await.applied);
    assert!(
        !talk
            .change(&[&second], Change::Cancel(Cancel {}))
            .await
            .applied
    );
}

#[tokio::test]
async fn the_last_canceled_message_ends_the_turn_and_comes_back() {
    let talk = Talk::new().await;
    talk.access.set(limit(None));
    let only = talk.say("Only").await;
    talk.change(&[&only], Change::Cancel(Cancel {})).await;
    assert_eq!(talk.waits().await, []);
    talk.is_ready().await;
    a_moment().await;
    assert_eq!(talk.prompts().len(), 0);
    // The reason is over by now, so it goes at once.
    talk.change(&[&only], Change::UndoCancel(UndoCancel {}))
        .await;
    talk.reads_at_last(&["> Only", "Done."]).await;
    assert!(
        !talk
            .change(&[&only], Change::UndoCancel(UndoCancel {}))
            .await
            .applied
    );
}

#[tokio::test]
async fn a_message_does_not_go_while_its_words_change() {
    let talk = Talk::new().await;
    talk.access.set(limit(None));
    let only = talk.say("Draft").await;
    let held = talk.change(&[&only], Change::StartEdit(StartEdit {})).await;
    assert!(held.applied);
    talk.is_ready().await;
    a_moment().await;
    assert_eq!(talk.prompts().len(), 0);
    assert!(talk.change(&[&only], edit("Final")).await.applied);
    talk.reads_at_last(&["> Final", "Done."]).await;

    // Leaving the words as they are lets it go too, and so does a device that is gone.
    talk.access.set(limit(None));
    let next = talk.say("Next").await;
    talk.change(&[&next], Change::StartEdit(StartEdit {})).await;
    talk.is_ready().await;
    talk.change(&[&next], Change::EndEdit(EndEdit {})).await;
    talk.prompted(2).await;
    talk.reads_at_last(&["> Final", "Done.", "> Next", "Done."])
        .await;
    talk.access.set(limit(None));
    let last = talk.say("Last").await;
    talk.change(&[&last], Change::StartEdit(StartEdit {})).await;
    talk.clock.advance(Duration::from_secs(121));
    talk.is_ready().await;
    talk.prompted(3).await;
}

#[tokio::test]
async fn an_old_message_asks_first_when_it_could_go_on() {
    let mut talk = Talk::new().await;
    talk.access.set(limit(None));
    let old = talk.say("Is the build green?").await;
    talk.hours_pass(7);
    talk.state.model_access_changed().await;
    assert!(
        !talk.waits().await[0].asks,
        "there is nothing to decide yet"
    );

    talk.is_ready().await;
    let wait = &talk.waits().await[0];
    assert!(wait.asks);
    assert_eq!(wait.reason, "limit", "the card says what it waited for");
    talk.restart().await;
    a_moment().await;
    assert!(talk.waits().await[0].asks);
    assert_eq!(talk.prompts().len(), 0);

    // Something new is answered by itself, and the model does not see the old message.
    talk.say("Good morning").await;
    let prompt = talk.prompted(1).await;
    assert!(!prompt.contains("build"), "{prompt}");
    eventually("the answer", async || {
        talk.reads()
            .await
            .contains(&"Done.".to_owned())
            .then_some(())
    })
    .await;
    assert!(talk.waits().await[0].asks);

    let wanted = Change::StillWanted(StillWanted {});
    assert!(talk.change(&[&old], wanted).await.applied);
    let prompt = talk.prompted(2).await;
    assert!(prompt.contains("Is the build green?"), "{prompt}");
    talk.reads_at_last(&["> Good morning", "Done.", "> Is the build green?", "Done."])
        .await;
}

/// Six hours are as long behind another answer as without a model.
#[tokio::test]
async fn an_old_message_asks_first_when_its_turn_comes() {
    let talk = Talk::new().await;
    talk.next_run(&json!([{ "say": "Long" }, { "wait": "go" }]));
    talk.say("First").await;
    talk.prompted(1).await;
    let old = talk.say("Second").await;
    talk.hours_pass(7);
    fs::write(talk.root.join("go"), "").unwrap();
    let wait = talk.wait_is("the question", |wait| wait.asks).await;
    assert_eq!((&*wait.reason, wait.messages.len()), ("its_turn", 1));
    a_moment().await;
    assert_eq!(talk.prompts().len(), 1);
    let wanted = Change::StillWanted(StillWanted {});
    assert!(talk.change(&[&old], wanted).await.applied);
    talk.reads_at_last(&["> First", "Long", "> Second", "Done."])
        .await;
}

/// A conversation that was full gets room by itself, and then an old message asks first. To send it again by
/// its card is an answer already.
#[tokio::test]
async fn an_old_message_asks_first_when_there_is_room_for_it() {
    for presses in [false, true] {
        let talk = Talk::new().await;
        let breaks = || talk.next_run(&json!([{ "fail": "The model broke" }]));
        // The summary behind the turn, and the one that the message waits for, try twice each.
        talk.summary_does(3_999, &json!([{ "fail": "The model broke" }]))
            .await;
        breaks();
        let listed = ListBotConversationsRequest {
            bot_id: talk.bot.clone(),
        };
        eventually("the failed summary", async || {
            let listed = talk.state.list_bot_conversations(&listed).await.unwrap();
            listed.conversations[0].summary_failed.then_some(())
        })
        .await;
        breaks();
        breaks();
        let old = talk.say("Third").await;
        let card = eventually("the card", async || talk.cards().await.pop()).await;
        assert_eq!(card["payload"]["cause"], "context_full");
        talk.hours_pass(7);
        if presses {
            talk.next_run(
                &json!([{ "say": "{\"summary\":\"They said First.\",\"constraints\":[]}" }]),
            );
            let answer = sigo_protocol::bots::v1::AnswerDecisionCardRequest {
                bot_id: talk.bot.clone(),
                card_id: card["id"].as_str().unwrap().to_owned(),
                expected_version: 1,
                answer_json: r#"{"decision":"retry"}"#.to_owned(),
                device_label: "Test".to_owned(),
            };
            talk.state.turns.answer_decision(answer).await.unwrap();
        } else {
            let request = sigo_protocol::bots::v1::StartCleanBotContextRequest {
                bot_id: talk.bot.clone(),
                conversation_id: talk.bot.clone(),
            };
            talk.state.turns.start_clean_context(request).await.unwrap();
            let wait = talk.wait_is("the question", |wait| wait.asks).await;
            assert_eq!(
                (&*wait.reason, &wait.messages[0].item_id),
                ("room", &old.id)
            );
            a_moment().await;
            assert_eq!(talk.reads().await.last().unwrap(), "> Third");
            let wanted = Change::StillWanted(StillWanted {});
            assert!(talk.change(&[&old], wanted).await.applied);
        }
        eventually("the answer", async || {
            let is_answered = talk.reads().await.last().map(String::as_str) == Some("Done.");
            (is_answered && talk.waits().await.is_empty()).then_some(())
        })
        .await;
    }
}

#[tokio::test]
async fn new_words_answer_the_question_and_several_are_one_question() {
    let talk = Talk::new().await;
    talk.access.set(limit(None));
    let first = talk.say("One").await;
    talk.hours_pass(5);
    let second = talk.say("Two").await;
    talk.hours_pass(2);
    talk.is_ready().await;
    let wait = &talk.waits().await[0];
    assert!(wait.asks);
    assert_eq!(wait.messages.len(), 2);
    talk.change(&[&second], Change::Cancel(Cancel {})).await;
    assert!(talk.waits().await[0].asks);
    // An undone cancel asks again, because nobody said that it is wanted.
    talk.change(&[&second], Change::UndoCancel(UndoCancel {}))
        .await;
    assert_eq!(talk.waits().await[0].messages.len(), 2);
    talk.change(&[&second], Change::Cancel(Cancel {})).await;
    talk.change(&[&first], edit("One, now")).await;
    talk.reads_at_last(&["> One, now", "x Two", "Done."]).await;
}

#[tokio::test]
async fn a_cancel_and_the_end_of_the_wait_race_safely() {
    let talk = Talk::new().await;
    let mut answered = 0;
    for number in 0..12 {
        talk.access.set(limit(None));
        let text = format!("Message {number}");
        let item = talk.say(&text).await;
        let change = if number % 2 == 0 {
            Change::Cancel(Cancel {})
        } else {
            edit(&format!("Other {number}"))
        };
        let is_edit = matches!(change, Change::Edit(_));
        talk.access.set(ready());
        let state = Arc::clone(&talk.state);
        let told = tokio::spawn(async move { state.model_access_changed().await });
        if number % 3 == 0 {
            tokio::task::yield_now().await;
        }
        let applied = talk.change(&[&item], change).await.applied;
        told.await.unwrap();
        let runs = is_edit || !applied;
        answered += usize::from(runs);
        if runs {
            let prompt = talk.prompted(answered).await;
            let (new, old) = (format!("Other {number}"), format!("Message {number}"));
            let sent = if applied { &new } else { &old };
            assert!(prompt.contains(sent.as_str()), "{sent}: {prompt}");
        }
        eventually("an end", async || {
            let (items, waits) = talk.read().await;
            let answers = items
                .iter()
                .filter(|item| item.kind == "assistant_message")
                .count();
            (waits.is_empty() && answers == answered + 1).then_some(())
        })
        .await;
    }
    assert_eq!(talk.prompts().len(), answered);
}

/// A chat app tells its sender at once, as before.
#[tokio::test]
async fn a_message_of_a_chat_app_is_refused_and_not_kept() {
    let talk = Talk::new().await;
    talk.access.set(limit(None));
    let port = talk.state.turns.owner_messages();
    let sent = port.send(
        talk.bot.parse().unwrap(),
        "op".parse().unwrap(),
        ChatMessage::new("Telegram", "Hello"),
        ChatTarget::Main,
    );
    assert_eq!(sent.await.unwrap_err().code, "model_not_ready");
    assert_eq!(talk.waits().await, []);
}

/// One that was taken, and meets the limit then, waits like any other. The chat app asks for the turn.
#[tokio::test]
async fn a_message_of_a_chat_app_that_meets_the_limit_is_answered_there_later() {
    let talk = Talk::new().await;
    talk.next_run(&json!([{ "fail": "usage limit" }]));
    let port = talk.state.turns.owner_messages();
    let bot: BotId = talk.bot.parse().unwrap();
    let sent = port.send(
        bot.clone(),
        "op".parse().unwrap(),
        ChatMessage::new("Telegram", "Hello"),
        ChatTarget::Main,
    );
    let turn = sent.await.unwrap();
    let wait = talk
        .wait_is("the limit", |wait| wait.reason == "limit")
        .await;
    assert!(!wait.messages[0].can_edit, "it was not written in Sigo");
    assert_eq!(
        port.direct_reply(&bot, &turn).await.unwrap(),
        Some(DirectReply::Working {
            step: "Waiting until the model is back"
        })
    );
    talk.is_ready().await;
    eventually("the answer", async || {
        let reply = port.direct_reply(&bot, &turn).await.unwrap();
        (reply == Some(DirectReply::Replied("Done.".to_owned()))).then_some(())
    })
    .await;
}

#[tokio::test]
async fn the_age_of_a_message_comes_with_it_from_the_device() {
    let talk = Talk::new().await;
    let now = talk.clock.now().0;
    let hour = 3_600_000;
    talk.next_run(&json!([{ "fail": "usage limit" }]));
    talk.say_again("Five hours old", Some(now - 5 * hour)).await;
    let wait = talk
        .wait_is("the limit", |wait| wait.reason == "limit")
        .await;
    assert_eq!(wait.since, now - 5 * hour);
    talk.hours_pass(1);
    talk.is_ready().await;
    assert!(talk.waits().await[0].asks);
    let [old] = &talk.waits().await[0].messages[..] else {
        panic!("one message waits");
    };
    let old = BotConversationItem {
        id: old.item_id.clone(),
        ..Default::default()
    };
    talk.change(&[&old], Change::Cancel(Cancel {})).await;

    // A clock that is ahead does not make a message younger than now.
    talk.access.set(limit(None));
    talk.say_again("From tomorrow", Some(now + 30 * hour)).await;
    assert_eq!(talk.waits().await[0].since, talk.clock.now().0);
}

/// The summary failed, so the message has no room. Its card stays until there is some.
#[tokio::test]
async fn a_message_without_room_can_change_and_be_taken_back() {
    let talk = Talk::new().await;
    talk.next_run(&json!([{ "fail": "The model broke" }]));
    let item = talk.say("Too much").await;
    eventually("the card", async || {
        (!talk.cards().await.is_empty()).then_some(())
    })
    .await;
    // Any other failure is no wait.
    assert!(!talk.change(&[&item], edit("Less")).await.applied);
    rusqlite::Connection::open(talk.root.join("state/bots.sqlite"))
        .unwrap()
        .execute(
            "UPDATE bot_decision_cards SET payload_json = json_set(payload_json, '$.cause', 'context_full')
             WHERE kind = 'error'",
            [],
        )
        .unwrap();
    assert!(
        talk.change(&[&item], Change::StartEdit(StartEdit {}))
            .await
            .applied
    );
    assert!(talk.change(&[&item], edit("Less")).await.applied);
    assert_eq!(talk.reads().await, ["> Less"]);
    assert!(
        talk.change(&[&item], Change::Cancel(Cancel {}))
            .await
            .applied
    );
    assert_eq!(talk.reads().await, ["x Less"]);
    assert_eq!(talk.cards().await[0]["status"], "superseded");
    assert!(
        talk.change(&[&item], Change::UndoCancel(UndoCancel {}))
            .await
            .applied
    );
    talk.reads_at_last(&["> Less", "Done."]).await;
    assert!(talk.prompted(2).await.contains("Less"));
}

/// While an answer is written, the message that comes next is the owner's to change. When the answer meets a
/// limit, both wait as one and go on once.
#[tokio::test]
async fn a_message_behind_an_answer_can_change_and_waits_with_it() {
    let talk = Talk::new().await;
    let limited = json!([{ "say": "Half" }, { "wait": "go" }, { "fail": "usage limit" }]);
    talk.next_run(&limited);
    talk.say("First").await;
    talk.prompted(1).await;
    let second = talk.say("Second").await;
    let third = talk.say("Third").await;
    assert!(second.waits && third.waits);
    assert!(
        talk.waits().await.is_empty(),
        "they wait for the answer only"
    );
    assert!(
        talk.change(&[&second], edit("Second, but shorter"))
            .await
            .applied
    );
    assert!(
        talk.change(&[&third], Change::Cancel(Cancel {}))
            .await
            .applied
    );
    a_moment().await;
    assert_eq!(talk.prompts().len(), 1, "nothing of it went anywhere");

    fs::write(talk.root.join("go"), "").unwrap();
    let wait = talk
        .wait_is("the limit", |wait| wait.reason == "limit")
        .await;
    assert_eq!(wait.messages.len(), 2);
    assert!(wait.messages[1].can_edit && wait.messages[1].can_cancel);
    talk.is_ready().await;
    // What was written stays above the message that it does not answer.
    let half = [
        "> First",
        "x Third",
        "Half",
        "> Second, but shorter",
        "Done.",
    ];
    talk.reads_at_last(&half).await;
    let prompt = talk.prompted(2).await;
    assert_eq!(prompt.matches("Second, but shorter").count(), 1, "{prompt}");
    assert!(!prompt.contains("Third"));
    a_moment().await;
    assert_eq!(talk.prompts().len(), 2);
}

/// A turn ends with the model that it began with. When that one meets its limit, the new one goes on.
#[tokio::test]
async fn another_model_goes_on_with_a_turn_that_met_the_limit_of_the_one_before() {
    let talk = Talk::new().await;
    talk.next_run(&json!([{ "say": "Half" }, { "wait": "go" }, { "fail": "usage limit" }]));
    talk.say("First").await;
    talk.prompted(1).await;
    talk.say("Second").await;
    talk.access.switched.store(true, Ordering::SeqCst);
    fs::write(talk.root.join("go"), "").unwrap();
    talk.reads_at_last(&["> First", "Half", "> Second", "Done."])
        .await;
    assert_eq!(talk.cards().await, Vec::<Value>::new());
    let prompt = talk.prompted(2).await;
    assert!(
        prompt.contains("Go on from there") && prompt.contains("Second"),
        "{prompt}"
    );
    a_moment().await;
    assert_eq!(talk.prompts().len(), 2);
}

/// `Try again` on the card of a failed answer, and the answer to a message that gets its room, come while
/// the Bot is paused. Neither loses the message.
#[tokio::test]
async fn a_message_that_is_sent_again_waits_for_a_paused_bot() {
    let talk = Talk::new().await;
    talk.next_run(&json!([{ "fail": "The model broke" }]));
    talk.say("Hello").await;
    let card = eventually("the card", async || talk.cards().await.pop()).await;
    talk.update("pause").await;
    let answer = sigo_protocol::bots::v1::AnswerDecisionCardRequest {
        bot_id: talk.bot.clone(),
        card_id: card["id"].as_str().unwrap().to_owned(),
        expected_version: 1,
        answer_json: r#"{"decision":"retry"}"#.to_owned(),
        device_label: "Test".to_owned(),
    };
    talk.state.turns.answer_decision(answer).await.unwrap();
    talk.wait_is("the pause", |wait| {
        wait.reason == "paused" && wait.messages.len() == 1
    })
    .await;
    assert_eq!(talk.prompts().len(), 1);
    talk.update("resume").await;
    talk.reads_at_last(&["> Hello", "Done."]).await;
    assert_eq!(talk.prompts().len(), 2);
}

/// The disk is full for a moment. What could not be saved is not shown, because nobody could keep it when the
/// turn fails, and it comes with the next words.
#[tokio::test]
async fn words_are_shown_once_they_are_saved() {
    let talk = Talk::new().await;
    let db = rusqlite::Connection::open(talk.root.join("state/bots.sqlite")).unwrap();
    let full = |condition: &str| {
        db.execute_batch(&format!(
            "DROP TRIGGER IF EXISTS full;
             CREATE TRIGGER full BEFORE UPDATE OF shown_text ON bot_turns WHEN {condition}
             BEGIN SELECT RAISE(ABORT, 'the disk is full'); END;"
        ))
        .unwrap();
    };
    full("NEW.shown_text = 'One.'");
    for (number, ends) in [
        json!({ "fail": "The model broke" }),
        json!({ "fail": "usage limit" }),
    ]
    .into_iter()
    .enumerate()
    {
        let mut events = talk.state.subscribe_events();
        let go = format!("go{number}");
        talk.next_run(&json!([{ "say": "One." }, { "wait": go }, { "say": " Two." }, { "wait": format!("{go}!") }, ends]));
        talk.say(&format!("Count {number}")).await;
        talk.prompted(number + 1).await;
        a_moment().await;
        let mut shown = async |words: &str| {
            let mut text = String::new();
            while let Ok(event) = events.try_recv() {
                let event: Value = serde_json::from_str(&event.event_json).unwrap();
                text.push_str(event["delta"].as_str().unwrap_or_default());
            }
            assert_eq!(text, words);
        };
        shown("").await;
        fs::write(talk.root.join(&go), "").unwrap();
        a_moment().await;
        shown("One. Two.").await;
        fs::write(talk.root.join(format!("{go}!")), "").unwrap();
        eventually("the words in the conversation", async || {
            (talk
                .reads()
                .await
                .iter()
                .filter(|line| *line == "One. Two.")
                .count()
                == number + 1)
                .then_some(())
        })
        .await;
    }
}

const SIDE: &str = "side_codex_waits";

impl Talk {
    /// Writes in a conversation beside Main, which the first message opens.
    async fn say_beside(&self, text: &str, opens_conversation: bool) {
        let sent = self.state.turns.send_message(SendBotMessageRequest {
            conversation_id: SIDE.to_owned(),
            bot_id: self.bot.clone(),
            text: text.to_owned(),
            operation_id: format!("op {text}"),
            opens_conversation,
            ..Default::default()
        });
        sent.await.unwrap();
    }

    async fn beside(&self) -> (Vec<String>, usize) {
        let request = GetBotConversationRequest {
            bot_id: self.bot.clone(),
            conversation_id: SIDE.to_owned(),
        };
        let read = self.state.get_bot_conversation(&request).await.unwrap();
        let answers = read
            .items
            .iter()
            .filter(|item| item.kind == "assistant_message");
        let answers = answers.map(|item| item.parts[0].text.clone()).collect();
        (answers, read.waits.len())
    }
}

/// The answer to the first message was lost and another device deleted the conversation meanwhile. The
/// message that is sent again makes no second one.
#[tokio::test]
async fn a_deleted_conversation_is_not_opened_again() {
    let talk = Talk::new().await;
    let opens = |operation: &str| SendBotMessageRequest {
        conversation_id: SIDE.to_owned(),
        bot_id: talk.bot.clone(),
        text: "Hello".to_owned(),
        operation_id: operation.to_owned(),
        opens_conversation: true,
        ..Default::default()
    };
    talk.state.turns.send_message(opens("op")).await.unwrap();
    talk.prompted(1).await;
    eventually("the answer", async || {
        (!talk.beside().await.0.is_empty()).then_some(())
    })
    .await;
    let request = sigo_protocol::bots::v1::DeleteBotConversationRequest {
        bot_id: talk.bot.clone(),
        conversation_id: SIDE.to_owned(),
    };
    let deleted = talk.state.turns.delete_conversation(&request).await;
    assert!(deleted.unwrap().deleted);
    for operation in ["op", "another op"] {
        let refused = talk.state.turns.send_message(opens(operation)).await;
        assert_eq!(
            refused.unwrap_err().domain_code,
            "bot_conversation_not_found"
        );
    }
    a_moment().await;
    assert_eq!(talk.prompts().len(), 1);
}

/// One process of Codex has every conversation. What only one of them meets holds no other one back,
/// whatever its words are.
#[tokio::test]
async fn an_error_in_one_codex_conversation_holds_no_other_one_back() {
    let talk = Talk::on("codex").await;
    for (times, info) in [json!("serverOverloaded"), json!("rateLimitExceeded")]
        .into_iter()
        .enumerate()
    {
        talk.next_run(&json!([{ "fail": "usage limit, unauthorized", "info": info }]));
        talk.say(&format!("Hello {times}")).await;
        eventually("a card", async || {
            (talk.cards().await.len() == times + 1).then_some(())
        })
        .await;
        assert_eq!(talk.waits().await, []);
        assert_eq!(talk.access.now.lock().unwrap().state, "ready");
        talk.say_beside(&format!("Beside {times}"), times == 0)
            .await;
        eventually("the answer beside", async || {
            (talk.beside().await == (vec!["Done.".to_owned(); times + 1], 0)).then_some(())
        })
        .await;
    }
}

/// A used up plan and a sign-out hold for the account, so each conversation waits, and each goes on
/// once, with a process that knows the new sign-in.
#[tokio::test]
async fn what_holds_for_the_codex_account_holds_each_conversation_back() {
    let talk = Talk::on("codex").await;
    let resets_at = talk.clock.now().0 / 1000 + 3600;
    let used =
        json!({ "limitId": "codex", "primary": { "usedPercent": 100, "resetsAt": resets_at } });
    for (times, (reason, steps)) in [
        (
            "limit",
            json!([{ "limits": used }, { "fail": "You are out.", "info": "usageLimitExceeded" }]),
        ),
        (
            "sign_in",
            json!([{ "fail": "No.", "info": "unauthorized" }]),
        ),
    ]
    .into_iter()
    .enumerate()
    {
        talk.next_run(&steps);
        if reason == "sign_in" {
            // The process can be older than a new sign-in, so another one is asked before it waits.
            talk.next_run(&steps);
        }
        talk.say(&format!("Main {reason}")).await;
        let wait = talk.wait_is(reason, |wait| wait.reason == reason).await;
        assert_eq!(
            wait.resets_at,
            (reason == "limit").then_some(resets_at * 1000)
        );
        talk.say_beside(&format!("Beside {reason}"), times == 0)
            .await;
        eventually("the wait beside", async || {
            (talk.beside().await.1 == 1).then_some(())
        })
        .await;

        talk.is_ready().await;
        eventually("both answers", async || {
            let main = talk
                .reads()
                .await
                .iter()
                .filter(|line| *line == "Done.")
                .count();
            let beside = talk.beside().await;
            (main == times + 1 && beside == (vec!["Done.".to_owned(); times + 1], 0)).then_some(())
        })
        .await;
        let asked = talk
            .prompts()
            .iter()
            .filter(|prompt| prompt.contains(&format!("Beside {reason}")))
            .count();
        assert_eq!(asked, 1, "a message that waited went to the model once");
        assert_eq!(talk.cards().await, Vec::<Value>::new());
    }
}

impl Talk {
    /// Two turns. After the second one the last request had `tokens` of 4,000, so a summary follows, which
    /// ends with `fail`.
    async fn summary_ends(&self, tokens: u32, fail: &str) {
        self.summary_does(tokens, &json!([{ "fail": fail }])).await;
        a_moment().await;
    }

    async fn summary_does(&self, tokens: u32, steps: &Value) {
        let long = |text: &str| format!("{text}{}", " and".repeat(600));
        self.say_long("First", &long("First")).await;
        eventually("the first answer", async || {
            (self.reads().await.last().map(String::as_str) == Some("Done.")).then_some(())
        })
        .await;
        self.next_run(&json!([{ "fill": tokens }, { "say": "Noted." }]));
        self.next_run(steps);
        self.say_long("Second", &long("Second")).await;
        let asked = self.prompted(3).await;
        assert!(asked.contains("Summarize conversation history"), "{asked}");
    }

    async fn say_long(&self, operation: &str, text: &str) {
        let sent = self.state.turns.send_message(SendBotMessageRequest {
            conversation_id: self.bot.clone(),
            bot_id: self.bot.clone(),
            text: text.to_owned(),
            operation_id: operation.to_owned(),
            ..Default::default()
        });
        sent.await.unwrap();
    }
}

/// Nobody waits for it, so there is nothing to tell. A message that meets the same waits by itself.
#[tokio::test]
async fn a_summary_that_meets_a_limit_or_a_sign_out_says_nothing() {
    for fail in [
        "You've hit your usage limit",
        "Not logged in. Please run /login",
    ] {
        let talk = Talk::new().await;
        talk.summary_ends(2_500, fail).await;
        assert_eq!(talk.waits().await, [], "{fail}");
        assert_eq!(talk.cards().await, Vec::<Value>::new(), "{fail}");
        let request = ListBotConversationsRequest {
            bot_id: talk.bot.clone(),
        };
        let listed = talk.state.list_bot_conversations(&request).await.unwrap();
        assert!(!listed.conversations[0].summary_failed, "{fail}");
        // It was not asked twice, and the next message is not held back.
        assert_eq!(talk.prompts().len(), 3, "{fail}");
        talk.say("Third").await;
        eventually("the answer", async || {
            (talk.reads().await[4..] == ["> Third", "Done."]).then_some(())
        })
        .await;
    }
}

#[tokio::test]
async fn a_message_without_room_waits_for_what_its_summary_met() {
    let talk = Talk::new().await;
    talk.summary_ends(3_999, "You've hit your usage limit")
        .await;
    assert_eq!(talk.waits().await, []);
    talk.next_run(&json!([{ "fail": "You've hit your usage limit" }]));
    talk.say("Third").await;
    talk.wait_is("the limit", |wait| wait.reason == "limit")
        .await;
    assert_eq!(talk.cards().await, Vec::<Value>::new());

    talk.next_run(&json!([{ "say": "{\"summary\":\"They said First.\",\"constraints\":[]}" }]));
    talk.is_ready().await;
    eventually("the answer", async || {
        (talk.reads().await[4..] == ["> Third", "Done."]).then_some(())
    })
    .await;
    assert!(talk.prompted(6).await.contains("They said First."));
}

/// A message that nobody answered yet is no part of what was said, wherever it stands.
#[tokio::test]
async fn a_question_about_an_old_message_holds_up_no_summary() {
    let talk = Talk::new().await;
    talk.access.set(limit(None));
    let old = talk.say("Is the build green?").await;
    talk.hours_pass(7);
    talk.is_ready().await;
    assert!(talk.waits().await[0].asks);
    let summary = json!([{ "say": "{\"summary\":\"They said First.\",\"constraints\":[]}" }]);
    talk.summary_does(2_500, &summary).await;
    assert!(!talk.prompted(3).await.contains("the build"));
    let request = GetBotConversationRequest {
        bot_id: talk.bot.clone(),
        conversation_id: talk.bot.clone(),
    };
    eventually("the checkpoint", async || {
        let read = talk.state.get_bot_conversation(&request).await.unwrap();
        (read.compacted_through_seq > 0).then_some(())
    })
    .await;
    talk.say("Third").await;
    let prompt = talk.prompted(4).await;
    assert!(prompt.contains("They said First.") && !prompt.contains("the build"));

    let wanted = Change::StillWanted(StillWanted {});
    assert!(talk.change(&[&old], wanted).await.applied);
    let prompt = talk.prompted(5).await;
    assert_eq!(prompt.matches("Is the build green?").count(), 1, "{prompt}");
    eventually("the answer", async || {
        talk.reads()
            .await
            .ends_with(&["> Is the build green?".to_owned(), "Done.".to_owned()])
            .then_some(())
    })
    .await;
}

/// The owner chooses another model while a summary is made, and the one before meets its limit. The new one
/// makes the summary, and a message that had no room without it is answered.
#[tokio::test]
async fn another_model_makes_the_summary_when_the_one_before_cannot() {
    let talk = Talk::new().await;
    let steps = json!([{ "wait": "go" }, { "fail": "You've hit your usage limit" }]);
    talk.summary_does(2_500, &steps).await;
    talk.access.switched.store(true, Ordering::SeqCst);
    talk.next_run(&json!([{ "fail": "Prompt is too long" }]));
    talk.say("Third").await;
    let card = eventually("the card", async || talk.cards().await.pop()).await;
    assert_eq!(card["payload"]["cause"], "context_full");
    talk.next_run(&json!([{ "say": "{\"summary\":\"They said First.\",\"constraints\":[]}" }]));
    fs::write(talk.root.join("go"), "").unwrap();
    eventually("the answer of the new model", async || {
        (talk.reads().await[4..] == ["> Third", "Done."]).then_some(())
    })
    .await;
    assert!(
        talk.access.used_up.lock().unwrap().is_empty(),
        "the new plan is not used up"
    );
}

/// The next model has a smaller context than the one before, which only its refusal tells. The older
/// messages are summed up then, and the message is answered without another word of its owner.
#[tokio::test]
async fn a_conversation_that_is_too_long_for_another_model_is_summed_up() {
    let talk = Talk::new().await;
    let long = |text: &str| format!("{text}{}", " and".repeat(600));
    talk.say_long("First", &long("First")).await;
    talk.prompted(1).await;
    talk.next_run(&json!([{ "fill": 3_000, "window": 100_000 }, { "say": "Noted." }]));
    talk.say_long("Second", &long("Second")).await;
    eventually("the second answer", async || {
        (talk.reads().await.last().map(String::as_str) == Some("Noted.")).then_some(())
    })
    .await;
    a_moment().await;
    assert_eq!(talk.prompts().len(), 2, "there is much room");

    talk.access.switched.store(true, Ordering::SeqCst);
    talk.next_run(&json!([{ "fail": "Prompt is too long" }]));
    talk.next_run(&json!([{ "say": "{\"summary\":\"They said First.\",\"constraints\":[]}" }]));
    talk.say("Third").await;
    let prompt = talk.prompted(5).await;
    assert!(
        prompt.contains("They said First.") && !prompt.contains("First and"),
        "{prompt}"
    );
    eventually("the answer", async || {
        (talk.reads().await[4..] == ["> Third", "Done."]).then_some(())
    })
    .await;
}

/// A refusal that no summary can help with stays what it is.
#[tokio::test]
async fn a_message_that_is_too_long_by_itself_fails_with_the_words_of_the_model() {
    let talk = Talk::new().await;
    talk.next_run(&json!([{ "fail": "Prompt is too long" }]));
    talk.say("Much").await;
    let card = eventually("the card", async || talk.cards().await.pop()).await;
    assert_eq!(card["payload"]["cause"], "model");
    a_moment().await;
    assert_eq!(talk.prompts().len(), 1);
}

/// A program may have read what joined its turn, so nobody sends that again by itself. The owner reads in one
/// card which messages have no answer, and one press has all of them answered.
#[tokio::test]
async fn a_crash_leaves_one_question_for_all_that_was_said_in_the_turn() {
    let mut talk = Talk::new().await;
    talk.next_run(&json!([{ "wait": "never" }]));
    let first = talk.say("Look at the build").await;
    talk.prompted(1).await;
    let second = talk.say("And at the tests").await;
    talk.state.shutdown();
    talk.state.close().await;
    let db = rusqlite::Connection::open(talk.root.join("state/bots.sqlite")).unwrap();
    // As a crash leaves it after the program took the second message.
    db.execute(
        "UPDATE bot_conversation_items
         SET turn_id = ?1, payload_json = json_set(payload_json, '$.turnId', ?1) WHERE id = ?2",
        [&first.turn_id, &second.id],
    )
    .unwrap();
    db.execute(
        "UPDATE bot_turn_messages SET turn_id = ?1, seq = 2 WHERE turn_id = ?2",
        [&first.turn_id, &second.turn_id],
    )
    .unwrap();
    db.execute("DELETE FROM bot_turns WHERE id = ?1", [&second.turn_id])
        .unwrap();
    db.execute(
        "UPDATE bot_turns SET status = 'running', finished_at = NULL WHERE id = ?1",
        [&first.turn_id],
    )
    .unwrap();
    talk.restart().await;

    let cards = talk.cards().await;
    assert_eq!(cards.len(), 1, "{cards:?}");
    let payload = &cards[0]["payload"];
    assert_eq!(payload["cause"], "interrupted");
    assert_eq!(payload["quote"], "Look at the build\n\nAnd at the tests");
    a_moment().await;
    assert_eq!(talk.prompts().len(), 1, "nothing is sent by itself");

    let answer = sigo_protocol::bots::v1::AnswerDecisionCardRequest {
        bot_id: talk.bot.clone(),
        card_id: cards[0]["id"].as_str().unwrap().to_owned(),
        expected_version: 1,
        answer_json: r#"{"decision":"retry"}"#.to_owned(),
        device_label: "Test".to_owned(),
    };
    talk.state.turns.answer_decision(answer).await.unwrap();
    let prompt = talk.prompted(2).await;
    let asked = prompt.trim_end();
    assert!(
        asked.contains("Look at the build\n\nAnd at the tests"),
        "{prompt}"
    );
    talk.reads_at_last(&["> Look at the build", "> And at the tests", "Done."])
        .await;
}
