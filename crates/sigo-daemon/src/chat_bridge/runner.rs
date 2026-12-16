//! Chat bridge runner (`sigo chat <agent>`): drives an ACP agent subprocess, renders the
//! terminal view with OSC 7501 status updates, and serves the conversation over a local Unix
//! socket to Host daemon (ADR-0012, SIGO-498, SIGO-512, SIGO-860).

use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use serde_json::{Value, json};
use sigo_protocol::conversations::v1::{
    CommandEntry, ConfigOption, ConversationCommand, ConversationEntry, MessageEntry, MessageKind,
    NoticeEntry, NoticeTone, PermissionEntry, PermissionOption, PlanEntry, ThinkingEntry,
    ToolResultStatus, conversation_entry,
};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixListener;
use tokio::process::Command;
use tokio::sync::{mpsc, oneshot};

use crate::chat_bridge::acp::{
    AcpConnection, AcpError, AcpIncoming, AcpToolCall, acp_plan_tasks, build_acp_tool_call_entry,
    build_acp_tool_result_entry, merge_tool_call, parse_acp_commands, parse_acp_config_options,
    parse_tool_call, tool_call_change,
};
use crate::chat_bridge::protocol::{
    BridgeAgent, BridgeMessage, BridgeRequest, BridgeUnavailable, PERMISSION_KEYS,
    parse_bridge_request, serialize_bridge_message,
};
use crate::chat_bridge::store::{
    ConfigChoices, claim_conversation, record_session, recorded_session, release_conversation,
};
use crate::chat_bridge::tty::{CTRL_C, ESC, LineEditor, TtyController};
use crate::conversations::claude::{now_iso_utc, version_within};

const VERSION_TIMEOUT: Duration = Duration::from_secs(5);
const STOP_WAIT_TIMEOUT: Duration = Duration::from_secs(5);
const KEPT_IMAGES: usize = 16;

/// Output sink for the Chat bridge (stdout in normal CLI mode, JSON record emitter in `--json` mode,
/// or in-memory buffer in tests).
pub type BridgeOutputFn = Arc<dyn Fn(&str) + Send + Sync>;

/// Options for running the Chat bridge.
pub struct ChatBridgeOptions {
    pub agent: BridgeAgent,
    pub socket_path: PathBuf,
    pub cwd: PathBuf,
    pub conversation_file: Option<PathBuf>,
    pub output: BridgeOutputFn,
    /// Optional injected stdin byte stream (for tests). When `None`, reads real stdin + OS signals.
    pub stdin_rx: Option<mpsc::UnboundedReceiver<Vec<u8>>>,
    /// Whether to install OS signal listeners (`SIGINT`/`SIGTERM`/`SIGHUP`). True for CLI, false for in-process tests.
    pub handle_signals: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum StreamKind {
    User,
    Assistant,
    Thinking,
}

struct QueuedPrompt {
    text: String,
    images: Vec<(String, String)>,
}

struct ActiveTurn {
    session_id: String,
    done_waiters: Vec<oneshot::Sender<()>>,
}

struct PendingPermission {
    req_id: Value,
    options: Vec<(String, String, String)>, // (key, name, option_id)
}

enum BridgeEvent {
    SubscriberConnected {
        sub_id: u64,
        tx: mpsc::UnboundedSender<String>,
    },
    SubscriberDisconnected {
        sub_id: u64,
    },
    SubscriberRequest {
        sub_id: u64,
        request: BridgeRequest,
    },
    TurnFinished {
        result: Result<Value, AcpError>,
    },
    ConfigSetFinished {
        sub_id: u64,
        seq: u64,
        session_id: String,
        config_id: String,
        value: String,
        result: Result<Value, AcpError>,
    },
    RetrySignInFinished {
        result: Result<Option<String>, AcpError>,
        loaded_config: Option<Vec<ConfigOption>>,
        reapply_choices: Option<ConfigChoices>,
        clear_entries: bool,
    },
}

fn format_status(app: &str, state: &str, question: Option<&str>) -> String {
    match question {
        Some(q) => {
            let encoded = BASE64_STANDARD.encode(q.as_bytes());
            format!("\x1b]7501;state={state}:kind=permission:msg={encoded}:app={app}\x1b\\")
        }
        None => format!("\x1b]7501;state={state}:app={app}\x1b\\"),
    }
}

async fn check_unsupported_version(agent: &BridgeAgent) -> Option<String> {
    let range = agent.versions.as_ref()?;
    let program = range.command.first()?;
    let args = &range.command[1..];
    let mut cmd = Command::new(program);
    cmd.args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    let output = tokio::time::timeout(VERSION_TIMEOUT, cmd.output())
        .await
        .ok()
        .and_then(Result::ok);
    let printed = output
        .map(|o| {
            let text = String::from_utf8_lossy(&o.stdout);
            text.trim().lines().next().unwrap_or("").to_owned()
        })
        .unwrap_or_default();
    if version_within(&printed, range.from, range.below) {
        None
    } else {
        Some(printed)
    }
}

fn extract_leading_command(text: &str) -> Option<&str> {
    let rest = text.strip_prefix('/')?;
    let end = rest
        .find(|c: char| c.is_whitespace() || c == '/')
        .unwrap_or(rest.len());
    if end == 0 {
        return None;
    }
    if rest.as_bytes().get(end) == Some(&b'/') {
        return None;
    }
    Some(&rest[..end])
}

fn extract_image_names(text: &str) -> Vec<String> {
    let mut names = Vec::new();
    let bytes = text.as_bytes();
    let prefix = b"[Image ";
    let mut i = 0usize;
    while i + prefix.len() < bytes.len() {
        if &bytes[i..i + prefix.len()] == prefix {
            let start = i + prefix.len();
            let mut j = start;
            while j < bytes.len() && bytes[j].is_ascii_digit() {
                j += 1;
            }
            if j > start && j < bytes.len() && bytes[j] == b']' {
                names.push(text[i..=j].to_owned());
                i = j + 1;
                continue;
            }
        }
        i += 1;
    }
    names
}

struct BridgeState {
    agent: BridgeAgent,
    cwd: PathBuf,
    conversation_file: Option<PathBuf>,
    unsupported: Option<String>,
    output: BridgeOutputFn,
    acp: AcpConnection,
    entries: Vec<ConversationEntry>,
    subscribers: HashMap<u64, mpsc::UnboundedSender<String>>,
    counter: u64,
    streaming: Option<StreamKind>,
    loading: bool,
    commands: Vec<ConversationCommand>,
    config: Vec<ConfigOption>,
    chosen: ConfigChoices,
    session_id: Option<String>,
    takes_images: bool,
    images: VecDeque<(String, String, String)>,
    image_count: u64,
    calls: HashMap<String, AcpToolCall>,
    shown: HashSet<String>,
    ended: HashSet<String>,
    pending_permission: Option<PendingPermission>,
    prompt_queue: VecDeque<QueuedPrompt>,
    active_turn: Option<ActiveTurn>,
    retrying_signin: bool,
    tty: TtyController,
    editor: LineEditor,
    typed: String,
    event_tx: mpsc::UnboundedSender<BridgeEvent>,
}

impl BridgeState {
    fn write(&self, text: &str) {
        (self.output)(text);
    }

    fn status(&self, state: &str, question: Option<&str>) {
        self.write(&format_status(&self.agent.app, state, question));
    }

    fn next_id(&mut self) -> u64 {
        self.counter += 1;
        self.counter
    }

    fn broadcast(&self, msg: &BridgeMessage) {
        if self.subscribers.is_empty() {
            return;
        }
        let mut line = serialize_bridge_message(msg);
        line.push('\n');
        for tx in self.subscribers.values() {
            let _ = tx.send(line.clone());
        }
    }

    fn send_to(&self, sub_id: u64, msg: &BridgeMessage) {
        if let Some(tx) = self.subscribers.get(&sub_id) {
            let mut line = serialize_bridge_message(msg);
            line.push('\n');
            let _ = tx.send(line);
        }
    }

    fn add_entry(&mut self, entry: ConversationEntry) {
        self.entries.push(entry.clone());
        self.broadcast(&BridgeMessage::Entries {
            entries: vec![entry],
        });
    }

    fn apply_config(&mut self, reported: Option<&Value>) {
        let Some(val) = reported else {
            return;
        };
        self.config = parse_acp_config_options(val);
        self.broadcast(&BridgeMessage::Config {
            options: self.config.clone(),
        });
    }

    fn note_call(&mut self, update: AcpToolCall) -> AcpToolCall {
        let merged = merge_tool_call(self.calls.get(&update.tool_call_id), update);
        self.calls
            .insert(merged.tool_call_id.clone(), merged.clone());
        self.streaming = None;

        if self.shown.insert(merged.tool_call_id.clone()) {
            let id = format!("tool-{}", self.next_id());
            let entry = build_acp_tool_call_entry(id, &merged, &self.cwd, Some(now_iso_utc()));
            self.add_entry(ConversationEntry {
                kind: Some(conversation_entry::Kind::ToolCall(entry)),
            });
            let label = merged
                .title
                .as_deref()
                .or(merged.name.as_deref())
                .unwrap_or("Tool call");
            self.write(&format!("\n· {label}\n"));
        }

        let outcome = match merged.status.as_deref() {
            Some("completed") => Some(ToolResultStatus::Done),
            Some("failed") => Some(ToolResultStatus::Failed),
            _ => None,
        };
        if let Some(status) = outcome
            && self.ended.insert(merged.tool_call_id.clone())
        {
            let entry = build_acp_tool_result_entry(
                format!("{}:result", merged.tool_call_id),
                &merged,
                status,
                Some(now_iso_utc()),
            );
            self.add_entry(ConversationEntry {
                kind: Some(conversation_entry::Kind::ToolResult(entry)),
            });
            if status == ToolResultStatus::Failed {
                self.write("  failed\n");
            }
        }
        merged
    }

    fn handle_acp_incoming(&mut self, msg: AcpIncoming) {
        match msg {
            AcpIncoming::Notification { method, params } => {
                if method != "session/update" {
                    return;
                }
                let Some(update) = params.as_object().and_then(|o| o.get("update")) else {
                    return;
                };
                let Some(upd_obj) = update.as_object() else {
                    return;
                };
                let Some(session_update) = upd_obj.get("sessionUpdate").and_then(Value::as_str)
                else {
                    return;
                };
                let chunk = upd_obj
                    .get("content")
                    .and_then(Value::as_object)
                    .filter(|c| c.get("type").and_then(Value::as_str) == Some("text"))
                    .and_then(|c| c.get("text"))
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty());

                if self.loading && session_update == "user_message_chunk" {
                    if let Some(text) = chunk {
                        let id = format!("user-{}", self.next_id());
                        self.add_entry(ConversationEntry {
                            kind: Some(conversation_entry::Kind::Message(MessageEntry {
                                id,
                                kind: MessageKind::User as i32,
                                text: text.to_owned(),
                                at: Some(now_iso_utc()),
                                usage: None,
                                continues: false,
                                ask: None,
                            })),
                        });
                        self.streaming = Some(StreamKind::User);
                        self.write(&format!("\n› {text}\n"));
                    }
                    return;
                }

                match session_update {
                    "agent_message_chunk" | "agent_thought_chunk" => {
                        let Some(text) = chunk else {
                            return;
                        };
                        let kind = if session_update == "agent_message_chunk" {
                            StreamKind::Assistant
                        } else {
                            StreamKind::Thinking
                        };
                        let continues = self.streaming == Some(kind);
                        if !continues {
                            self.write(if kind == StreamKind::Thinking {
                                "\n(thinking) "
                            } else {
                                "\n"
                            });
                        }
                        let prefix = if kind == StreamKind::Thinking {
                            "thinking"
                        } else {
                            "assistant"
                        };
                        let id = format!("{prefix}-{}", self.next_id());
                        let entry = match kind {
                            StreamKind::Assistant => ConversationEntry {
                                kind: Some(conversation_entry::Kind::Message(MessageEntry {
                                    id,
                                    kind: MessageKind::Assistant as i32,
                                    text: text.to_owned(),
                                    at: Some(now_iso_utc()),
                                    usage: None,
                                    continues,
                                    ask: None,
                                })),
                            },
                            StreamKind::Thinking => ConversationEntry {
                                kind: Some(conversation_entry::Kind::Thinking(ThinkingEntry {
                                    id,
                                    text: text.to_owned(),
                                    at: Some(now_iso_utc()),
                                    usage: None,
                                    continues,
                                })),
                            },
                            StreamKind::User => unreachable!(),
                        };
                        self.add_entry(entry);
                        self.streaming = Some(kind);
                        self.write(text);
                    }
                    "tool_call" | "tool_call_update" => {
                        if let Some(call) = parse_tool_call(update) {
                            self.note_call(call);
                        }
                    }
                    "plan" => {
                        if let Some(tasks) = acp_plan_tasks(update) {
                            let id = format!("plan-{}", self.next_id());
                            self.add_entry(ConversationEntry {
                                kind: Some(conversation_entry::Kind::Plan(PlanEntry {
                                    id,
                                    replace: true,
                                    tasks,
                                    at: Some(now_iso_utc()),
                                })),
                            });
                        }
                    }
                    "config_option_update" => {
                        self.apply_config(upd_obj.get("configOptions"));
                    }
                    "available_commands_update" => {
                        if let Some(raw_cmds) = upd_obj.get("availableCommands") {
                            self.commands = parse_acp_commands(raw_cmds);
                            self.broadcast(&BridgeMessage::Commands {
                                commands: self.commands.clone(),
                            });
                        }
                    }
                    _ => {}
                }
            }
            AcpIncoming::Request { id, method, params } => {
                if method != "session/request_permission" {
                    self.acp
                        .respond_err(id, -32601, &format!("{method} is not supported"));
                    return;
                }
                let Some(obj) = params.as_object() else {
                    self.acp
                        .respond_ok(id, json!({ "outcome": { "outcome": "cancelled" } }));
                    return;
                };
                let asked = obj.get("toolCall").and_then(parse_tool_call);
                let raw_opts = obj.get("options").and_then(Value::as_array);
                let (Some(asked), Some(raw_opts)) = (asked, raw_opts) else {
                    self.acp
                        .respond_ok(id, json!({ "outcome": { "outcome": "cancelled" } }));
                    return;
                };
                let mut parsed_opts = Vec::new();
                for (idx, item) in raw_opts.iter().take(PERMISSION_KEYS.len()).enumerate() {
                    let Some(oo) = item.as_object() else {
                        continue;
                    };
                    let (Some(opt_id), Some(name)) = (
                        oo.get("optionId")
                            .and_then(Value::as_str)
                            .filter(|s| !s.is_empty()),
                        oo.get("name")
                            .and_then(Value::as_str)
                            .filter(|s| !s.is_empty() && s.len() <= 256),
                    ) else {
                        continue;
                    };
                    let key = PERMISSION_KEYS.get(idx).copied().unwrap_or("9");
                    parsed_opts.push((key.to_owned(), name.to_owned(), opt_id.to_owned()));
                }
                if parsed_opts.is_empty() {
                    self.acp
                        .respond_ok(id, json!({ "outcome": { "outcome": "cancelled" } }));
                    return;
                }

                let call = self.note_call(asked);
                let question = format!(
                    "Allow {}?",
                    call.title
                        .as_deref()
                        .or(call.name.as_deref())
                        .unwrap_or("this action")
                );
                let change = tool_call_change(&call);
                let (hunks, has_hunks, added, removed) = match change {
                    Some((h, a, r)) => (h, true, Some(a), Some(r)),
                    None => (Vec::new(), false, None, None),
                };
                let perm_id = format!("permission-{}", self.next_id());
                self.add_entry(ConversationEntry {
                    kind: Some(conversation_entry::Kind::Permission(PermissionEntry {
                        id: perm_id,
                        tool_use_id: call.tool_call_id,
                        question: question.clone(),
                        options: parsed_opts
                            .iter()
                            .map(|(key, text, _)| PermissionOption {
                                key: key.clone(),
                                text: text.clone(),
                            })
                            .collect(),
                        escape: None,
                        command: None,
                        hunks,
                        has_hunks,
                        added,
                        removed,
                        at: Some(now_iso_utc()),
                        files: Vec::new(),
                        has_files: false,
                    })),
                });
                let mut prompt_text = format!("\n{question}\n");
                for (key, text, _) in &parsed_opts {
                    prompt_text.push_str(&format!("  {key}. {text}\n"));
                }
                self.write(&prompt_text);
                self.status("blocked", Some(&question));

                // Cancel any previously dangling permission before storing the new one.
                if let Some(prev) = self.pending_permission.take() {
                    self.acp.respond_ok(
                        prev.req_id,
                        json!({ "outcome": { "outcome": "cancelled" } }),
                    );
                }
                self.pending_permission = Some(PendingPermission {
                    req_id: id,
                    options: parsed_opts,
                });
            }
        }
    }

    fn answer_permission_key(&mut self, key: &str) {
        let Some(ref pending) = self.pending_permission else {
            return;
        };
        let Some((_, name, opt_id)) = pending.options.iter().find(|(k, _, _)| k == key).cloned()
        else {
            return;
        };
        let Some(pending) = self.pending_permission.take() else {
            return;
        };
        self.write(&format!("{name}\n"));
        self.status("working", None);
        self.acp.respond_ok(
            pending.req_id,
            json!({ "outcome": { "outcome": "selected", "optionId": opt_id } }),
        );
    }

    fn cancel_permission(&mut self) {
        let Some(pending) = self.pending_permission.take() else {
            return;
        };
        self.write("\n");
        self.status("working", None);
        self.acp.respond_ok(
            pending.req_id,
            json!({ "outcome": { "outcome": "cancelled" } }),
        );
    }

    fn cancel_active_turn(&mut self) {
        let Some(ref turn) = self.active_turn else {
            return;
        };
        let sid = turn.session_id.clone();
        self.acp
            .notify("session/cancel", json!({ "sessionId": sid }));
        self.cancel_permission();
    }

    fn attach_image(&mut self, mime_type: String, data: String) -> String {
        self.image_count += 1;
        let name = format!("[Image {}]", self.image_count);
        self.images.push_back((name.clone(), mime_type, data));
        while self.images.len() > KEPT_IMAGES {
            self.images.pop_front();
        }
        name
    }

    fn take_named_image(&mut self, name: &str) -> Option<(String, String)> {
        let pos = self.images.iter().position(|(n, _, _)| n == name)?;
        let (_, mime_type, data) = self.images.remove(pos)?;
        Some((mime_type, data))
    }

    fn enqueue_prompt(&mut self, text: String, from_chat: bool) {
        if self.session_id.is_none() {
            return;
        }
        let is_command = extract_leading_command(&text)
            .is_some_and(|name| self.commands.iter().any(|c| c.name == name));
        if is_command {
            let id = format!("command-{}", self.next_id());
            self.add_entry(ConversationEntry {
                kind: Some(conversation_entry::Kind::Command(CommandEntry {
                    id,
                    text: text.clone(),
                    at: Some(now_iso_utc()),
                })),
            });
        } else {
            let id = format!("user-{}", self.next_id());
            self.add_entry(ConversationEntry {
                kind: Some(conversation_entry::Kind::Message(MessageEntry {
                    id,
                    kind: MessageKind::User as i32,
                    text: text.clone(),
                    at: Some(now_iso_utc()),
                    usage: None,
                    continues: false,
                    ask: None,
                })),
            });
        }
        if from_chat {
            self.write(&format!("\n› {text}\n"));
        }
        let mut attached = Vec::new();
        for name in extract_image_names(&text) {
            if let Some(img) = self.take_named_image(&name) {
                attached.push(img);
            }
        }
        self.prompt_queue.push_back(QueuedPrompt {
            text,
            images: attached,
        });
        if self.active_turn.is_none() {
            self.start_next_turn();
        }
    }

    fn start_next_turn(&mut self) {
        let Some(session_id) = self.session_id.clone() else {
            self.prompt_queue.clear();
            return;
        };
        let Some(next) = self.prompt_queue.pop_front() else {
            return;
        };
        self.active_turn = Some(ActiveTurn {
            session_id: session_id.clone(),
            done_waiters: Vec::new(),
        });
        self.streaming = None;
        self.status("working", None);
        self.tty.set_raw_mode(true);

        let mut prompt_blocks: Vec<Value> = next
            .images
            .into_iter()
            .map(|(mime_type, data)| {
                json!({
                    "type": "image",
                    "mimeType": mime_type,
                    "data": data,
                })
            })
            .collect();
        prompt_blocks.push(json!({ "type": "text", "text": next.text }));

        let acp = self.acp.clone();
        let tx = self.event_tx.clone();
        tokio::spawn(async move {
            let result = acp
                .request(
                    "session/prompt",
                    json!({
                        "sessionId": session_id,
                        "prompt": prompt_blocks,
                    }),
                )
                .await;
            let _ = tx.send(BridgeEvent::TurnFinished { result });
        });
    }

    fn finish_turn(&mut self, result: Result<Value, AcpError>) {
        match result {
            Ok(val) => {
                if val.get("stopReason").and_then(Value::as_str) == Some("cancelled") {
                    let id = format!("stopped-{}", self.next_id());
                    self.add_entry(ConversationEntry {
                        kind: Some(conversation_entry::Kind::Notice(NoticeEntry {
                            id,
                            text: "Stopped".to_owned(),
                            tone: NoticeTone::Stopped as i32,
                            mid_turn: None,
                            tool_use_id: None,
                            result: None,
                            tool_count: None,
                            has_duration_ms: false,
                            duration_ms: 0,
                            at: Some(now_iso_utc()),
                        })),
                    });
                    self.write("\nStopped");
                }
            }
            Err(err) => {
                let message = err.message().to_owned();
                let id = format!("assistant-{}", self.next_id());
                self.add_entry(ConversationEntry {
                    kind: Some(conversation_entry::Kind::Message(MessageEntry {
                        id,
                        kind: MessageKind::Assistant as i32,
                        text: message.clone(),
                        at: Some(now_iso_utc()),
                        usage: None,
                        continues: false,
                        ask: None,
                    })),
                });
                self.write(&format!("\n{message}"));
            }
        }
        self.streaming = None;
        self.write("\n");
        self.tty.set_raw_mode(false);
        self.status("idle", None);
        if let Some(turn) = self.active_turn.take() {
            for waiter in turn.done_waiters {
                let _ = waiter.send(());
            }
        }
        if !self.prompt_queue.is_empty() {
            self.start_next_turn();
        }
    }

    fn handle_stdin_chunk(&mut self, bytes: &[u8]) -> Option<i32> {
        let text = String::from_utf8_lossy(bytes);
        if self.active_turn.is_some() && (text.as_ref() == ESC || text.contains(CTRL_C)) {
            self.cancel_active_turn();
            return None;
        }
        if self.pending_permission.is_some() {
            if let Some(ch) = text.trim().chars().next() {
                let mut buf = [0u8; 4];
                let key = ch.encode_utf8(&mut buf);
                self.answer_permission_key(key);
            }
            return None;
        }
        if self.active_turn.is_none() && text.contains(CTRL_C) {
            return Some(130);
        }
        if self.tty.is_raw() {
            let output = Arc::clone(&self.output);
            let mut write_fn = |s: &str| (output)(s);
            let lines = self.editor.edit(&text, &mut write_fn);
            for line in lines {
                self.enqueue_prompt(line, false);
            }
            return None;
        }

        self.typed.push_str(&text);
        let mut lines = Vec::new();
        let mut start = 0usize;
        let raw = std::mem::take(&mut self.typed);
        let raw_bytes = raw.as_bytes();
        let mut i = 0usize;
        while i < raw_bytes.len() {
            if raw_bytes[i] == b'\r' {
                lines.push(raw[start..i].to_owned());
                if i + 1 < raw_bytes.len() && raw_bytes[i + 1] == b'\n' {
                    i += 1;
                }
                start = i + 1;
            } else if raw_bytes[i] == b'\n' {
                lines.push(raw[start..i].to_owned());
                start = i + 1;
            }
            i += 1;
        }
        self.typed = raw[start..].to_owned();

        for line in lines {
            if self.session_id.is_none() {
                self.start_retry_sign_in();
            } else if !line.trim().is_empty() {
                self.enqueue_prompt(line, false);
            }
        }
        None
    }

    fn start_retry_sign_in(&mut self) {
        if self.retrying_signin {
            return;
        }
        self.retrying_signin = true;
        let acp = self.acp.clone();
        let cwd = self.cwd.clone();
        let conv_file = self.conversation_file.clone();
        let tx = self.event_tx.clone();
        tokio::spawn(async move {
            let recorded = conv_file.as_deref().and_then(recorded_session);
            if let Some(rec) = recorded {
                match acp
                    .request(
                        "session/load",
                        json!({
                            "sessionId": rec.session_id,
                            "cwd": cwd.to_string_lossy(),
                            "mcpServers": [],
                        }),
                    )
                    .await
                {
                    Ok(val) => {
                        let opts = val.get("configOptions").map(parse_acp_config_options);
                        let _ = tx.send(BridgeEvent::RetrySignInFinished {
                            result: Ok(Some(rec.session_id)),
                            loaded_config: opts,
                            reapply_choices: rec.config,
                            clear_entries: false,
                        });
                        return;
                    }
                    Err(err) if err.is_signed_out() => {
                        let _ = tx.send(BridgeEvent::RetrySignInFinished {
                            result: Ok(None),
                            loaded_config: None,
                            reapply_choices: None,
                            clear_entries: false,
                        });
                        return;
                    }
                    Err(_) => {}
                }
            }
            match acp
                .request(
                    "session/new",
                    json!({
                        "cwd": cwd.to_string_lossy(),
                        "mcpServers": [],
                    }),
                )
                .await
            {
                Ok(val) => {
                    let sid = val
                        .get("sessionId")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty() && s.len() <= 256)
                        .map(ToOwned::to_owned);
                    let opts = val.get("configOptions").map(parse_acp_config_options);
                    match sid {
                        Some(id) => {
                            if let Some(ref file) = conv_file {
                                let _ = record_session(file, &id, None);
                            }
                            let _ = tx.send(BridgeEvent::RetrySignInFinished {
                                result: Ok(Some(id)),
                                loaded_config: opts,
                                reapply_choices: None,
                                clear_entries: true,
                            });
                        }
                        None => {
                            let _ = tx.send(BridgeEvent::RetrySignInFinished {
                                result: Err(AcpError::Exited(
                                    "The agent did not start a conversation".to_owned(),
                                )),
                                loaded_config: None,
                                reapply_choices: None,
                                clear_entries: false,
                            });
                        }
                    }
                }
                Err(err) if err.is_signed_out() => {
                    let _ = tx.send(BridgeEvent::RetrySignInFinished {
                        result: Ok(None),
                        loaded_config: None,
                        reapply_choices: None,
                        clear_entries: false,
                    });
                }
                Err(err) => {
                    let _ = tx.send(BridgeEvent::RetrySignInFinished {
                        result: Err(err),
                        loaded_config: None,
                        reapply_choices: None,
                        clear_entries: false,
                    });
                }
            }
        });
    }

    fn write_sign_in_prompt(&self) {
        let cmd = self.agent.command.first().map(String::as_str).unwrap_or("");
        self.write(&format!(
            "\nSign in to {}: run {cmd} in another terminal and log in, then press Enter here.\n",
            self.agent.name
        ));
    }

    fn write_could_not_start(&self, err: &AcpError) {
        self.write(&format!(
            "\n{} could not start: {}\n",
            self.agent.name,
            err.message()
        ));
    }
}

/// Awaits an ACP request while concurrently draining incoming ACP notifications (e.g., `session/load`
/// replay chunks and `available_commands_update`).
async fn request_while_draining(
    state: &mut BridgeState,
    acp_rx: &mut mpsc::UnboundedReceiver<AcpIncoming>,
    method: &str,
    params: Value,
) -> Result<Value, AcpError> {
    let acp = state.acp.clone();
    let method_owned = method.to_owned();
    let mut fut = Box::pin(async move { acp.request(&method_owned, params).await });
    loop {
        tokio::select! {
            biased;
            incoming = acp_rx.recv() => {
                if let Some(msg) = incoming {
                    state.handle_acp_incoming(msg);
                }
            }
            res = &mut fut => {
                // Drain any notifications already queued before returning.
                while let Ok(msg) = acp_rx.try_recv() {
                    state.handle_acp_incoming(msg);
                }
                return res;
            }
        }
    }
}

async fn open_initial_session(
    state: &mut BridgeState,
    acp_rx: &mut mpsc::UnboundedReceiver<AcpIncoming>,
) -> Result<Option<String>, AcpError> {
    let recorded = state
        .conversation_file
        .as_deref()
        .and_then(recorded_session);
    if let Some(rec) = recorded {
        state.loading = true;
        let res = request_while_draining(
            state,
            acp_rx,
            "session/load",
            json!({
                "sessionId": rec.session_id,
                "cwd": state.cwd.to_string_lossy(),
                "mcpServers": [],
            }),
        )
        .await;
        state.loading = false;
        state.streaming = None;
        state.write("\n");
        match res {
            Ok(val) => {
                state.apply_config(val.get("configOptions"));
                let choices = rec.config.unwrap_or_default();
                reapply_choices(state, acp_rx, &rec.session_id, choices).await;
                return Ok(Some(rec.session_id));
            }
            Err(err) if err.is_signed_out() => return Ok(None),
            Err(_) => {
                state.entries.clear();
            }
        }
    }

    let res = request_while_draining(
        state,
        acp_rx,
        "session/new",
        json!({
            "cwd": state.cwd.to_string_lossy(),
            "mcpServers": [],
        }),
    )
    .await;
    match res {
        Ok(val) => {
            let Some(created) = val
                .get("sessionId")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty() && s.len() <= 256)
                .map(ToOwned::to_owned)
            else {
                return Err(AcpError::Exited(
                    "The agent did not start a conversation".to_owned(),
                ));
            };
            state.apply_config(val.get("configOptions"));
            state.chosen.clear();
            if let Some(ref file) = state.conversation_file
                && record_session(file, &created, None).is_err()
            {
                state.write(
                    "\nThis conversation could not be saved, so running this terminal again starts a new one.\n",
                );
            }
            Ok(Some(created))
        }
        Err(err) if err.is_signed_out() => Ok(None),
        Err(err) => Err(err),
    }
}

async fn reapply_choices(
    state: &mut BridgeState,
    acp_rx: &mut mpsc::UnboundedReceiver<AcpIncoming>,
    session_id: &str,
    choices: ConfigChoices,
) {
    state.chosen = choices.clone();
    for (config_id, value) in choices {
        let should_apply = state
            .config
            .iter()
            .find(|opt| opt.id == config_id)
            .is_some_and(|opt| opt.value != value && opt.choices.iter().any(|c| c.value == value));
        if should_apply
            && let Ok(val) = request_while_draining(
                state,
                acp_rx,
                "session/set_config_option",
                json!({
                    "sessionId": session_id,
                    "configId": config_id,
                    "value": value,
                }),
            )
            .await
        {
            state.apply_config(val.get("configOptions"));
        }
    }
}

fn spawn_stdin_reader() -> mpsc::UnboundedReceiver<Vec<u8>> {
    let (tx, rx) = mpsc::unbounded_channel();
    std::thread::spawn(move || {
        use std::io::Read as _;
        let mut stdin = std::io::stdin().lock();
        let mut buf = [0u8; 1024];
        loop {
            match stdin.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    if tx.send(buf[..n].to_vec()).is_err() {
                        break;
                    }
                }
                Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
    });
    rx
}

fn create_private_dir(dir: &Path) -> std::io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt as _;
        builder.mode(0o700);
    }
    builder.create(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

/// Runs the Chat bridge until the ACP agent exits, stdin closes, or a termination signal arrives.
pub async fn run_chat_bridge(options: ChatBridgeOptions) -> i32 {
    let ChatBridgeOptions {
        agent,
        socket_path,
        cwd,
        conversation_file,
        output,
        stdin_rx,
        handle_signals,
    } = options;

    (output)(&format!(
        "{} · Sigo Chat\nMessages from Chat on any device show here. Type a message and press Enter.\n",
        agent.name
    ));

    if let Some(ref file) = conversation_file {
        match claim_conversation(file) {
            Ok(true) => {}
            Ok(false) | Err(_) => {
                (output)(
                    "\nThis conversation is open in another terminal, so this one stops here.\n",
                );
                return 1;
            }
        }
    }

    let unsupported = check_unsupported_version(&agent).await;
    if let Some(ref printed) = unsupported {
        let ver_label = if printed.is_empty() {
            format!("This version of {}", agent.name)
        } else {
            format!("{} {printed}", agent.name)
        };
        (output)(&format!(
            "\n{ver_label} is not supported by this version of Sigo, so Chat is unavailable. It still works here.\n"
        ));
    }

    let (acp, mut acp_rx) = AcpConnection::spawn(&agent.command, &cwd);
    let mut exited_rx = acp.exited_rx();
    let (event_tx, mut event_rx) = mpsc::unbounded_channel::<BridgeEvent>();

    let mut state = BridgeState {
        agent,
        cwd,
        conversation_file,
        unsupported,
        output,
        acp: acp.clone(),
        entries: Vec::new(),
        subscribers: HashMap::new(),
        counter: 0,
        streaming: None,
        loading: false,
        commands: Vec::new(),
        config: Vec::new(),
        chosen: ConfigChoices::new(),
        session_id: None,
        takes_images: false,
        images: VecDeque::new(),
        image_count: 0,
        calls: HashMap::new(),
        shown: HashSet::new(),
        ended: HashSet::new(),
        pending_permission: None,
        prompt_queue: VecDeque::new(),
        active_turn: None,
        retrying_signin: false,
        tty: if stdin_rx.is_some() {
            // Injected stdin (tests) should never touch process fd 0 termios.
            TtyController::non_tty()
        } else {
            TtyController::from_stdin()
        },
        editor: LineEditor::new(),
        typed: String::new(),
        event_tx: event_tx.clone(),
    };

    let init_res = request_while_draining(
        &mut state,
        &mut acp_rx,
        "initialize",
        json!({
            "protocolVersion": 1,
            "clientCapabilities": {
                "fs": { "readTextFile": false, "writeTextFile": false },
                "terminal": false
            }
        }),
    )
    .await;
    match init_res {
        Ok(initialized) => {
            state.takes_images = initialized
                .get("agentCapabilities")
                .and_then(Value::as_object)
                .and_then(|c| c.get("promptCapabilities"))
                .and_then(Value::as_object)
                .and_then(|p| p.get("image"))
                .and_then(Value::as_bool)
                == Some(true);
        }
        Err(err) => {
            state.write_could_not_start(&err);
            state.acp.close();
            if let Some(ref file) = state.conversation_file {
                release_conversation(file);
            }
            return 1;
        }
    }

    match open_initial_session(&mut state, &mut acp_rx).await {
        Ok(sid) => state.session_id = sid,
        Err(err) => {
            state.write_could_not_start(&err);
            state.acp.close();
            if let Some(ref file) = state.conversation_file {
                release_conversation(file);
            }
            return 1;
        }
    }
    if state.session_id.is_none() {
        state.write_sign_in_prompt();
    }

    if let Some(parent) = socket_path.parent()
        && let Err(err) = create_private_dir(parent)
    {
        state.write(&format!("\nCould not create bridge directory: {err}\n"));
        state.acp.close();
        if let Some(ref file) = state.conversation_file {
            release_conversation(file);
        }
        return 1;
    }
    let _ = fs::remove_file(&socket_path);
    let listener = match UnixListener::bind(&socket_path) {
        Ok(l) => l,
        Err(err) => {
            state.write(&format!("\nCould not bind bridge socket: {err}\n"));
            state.acp.close();
            if let Some(ref file) = state.conversation_file {
                release_conversation(file);
            }
            return 1;
        }
    };

    let accept_tx = event_tx.clone();
    let accept_task = tokio::spawn(async move {
        let mut next_sub_id = 1u64;
        while let Ok((stream, _)) = listener.accept().await {
            let sub_id = next_sub_id;
            next_sub_id += 1;
            let (read_half, mut write_half) = stream.into_split();
            let (sub_out_tx, mut sub_out_rx) = mpsc::unbounded_channel::<String>();
            if accept_tx
                .send(BridgeEvent::SubscriberConnected {
                    sub_id,
                    tx: sub_out_tx,
                })
                .is_err()
            {
                break;
            }
            let writer = tokio::spawn(async move {
                while let Some(line) = sub_out_rx.recv().await {
                    if write_half.write_all(line.as_bytes()).await.is_err() {
                        break;
                    }
                    let _ = write_half.flush().await;
                }
            });
            let ev_tx = accept_tx.clone();
            tokio::spawn(async move {
                let mut reader = BufReader::new(read_half);
                let mut line = String::new();
                while let Ok(n) = reader.read_line(&mut line).await {
                    if n == 0 {
                        break;
                    }
                    let trimmed = line.trim_end_matches(['\r', '\n']);
                    if let Some(req) = parse_bridge_request(trimmed) {
                        let _ = ev_tx.send(BridgeEvent::SubscriberRequest {
                            sub_id,
                            request: req,
                        });
                    }
                    line.clear();
                }
                writer.abort();
                let _ = ev_tx.send(BridgeEvent::SubscriberDisconnected { sub_id });
            });
        }
    });

    state.status("idle", None);

    let mut stdin_rx = stdin_rx.unwrap_or_else(spawn_stdin_reader);

    #[cfg(unix)]
    let (mut sigint, mut sigterm, mut sighup) = if handle_signals {
        (
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::interrupt()).ok(),
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).ok(),
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::hangup()).ok(),
        )
    } else {
        (None, None, None)
    };

    let exit_code: i32 = loop {
        #[cfg(unix)]
        let sig_fut = async {
            tokio::select! {
                _ = async {
                    if let Some(ref mut s) = sigint { s.recv().await; } else { std::future::pending::<()>().await; }
                } => 130i32,
                _ = async {
                    if let Some(ref mut s) = sigterm { s.recv().await; } else { std::future::pending::<()>().await; }
                } => 143i32,
                _ = async {
                    if let Some(ref mut s) = sighup { s.recv().await; } else { std::future::pending::<()>().await; }
                } => 129i32,
            }
        };
        #[cfg(not(unix))]
        let sig_fut = std::future::pending::<i32>();

        tokio::select! {
            code = sig_fut => break code,
            _ = async { let _ = exited_rx.wait_for(|&v| v).await; } => {
                state.write(&format!("\n{} exited.\n", state.agent.name));
                break 1;
            }
            maybe_stdin = stdin_rx.recv() => {
                match maybe_stdin {
                    Some(bytes) => {
                        if let Some(code) = state.handle_stdin_chunk(&bytes) {
                            break code;
                        }
                    }
                    None => break 0,
                }
            }
            Some(msg) = acp_rx.recv() => {
                state.handle_acp_incoming(msg);
            }
            Some(ev) = event_rx.recv() => {
                match ev {
                    BridgeEvent::SubscriberConnected { sub_id, tx } => {
                        if state.unsupported.is_some() || state.session_id.is_none() {
                            let reason = if state.unsupported.is_some() {
                                BridgeUnavailable::UnsupportedAgentVersion
                            } else {
                                BridgeUnavailable::AgentSignedOut
                            };
                            let mut line = serialize_bridge_message(&BridgeMessage::Unavailable { reason });
                            line.push('\n');
                            let _ = tx.send(line);
                            // Drop `tx` so the writer closes cleanly after flushing.
                            continue;
                        }
                        let Some(sid) = state.session_id.clone() else {
                            continue;
                        };
                        state.subscribers.insert(sub_id, tx);
                        state.send_to(
                            sub_id,
                            &BridgeMessage::Hello {
                                conversation_id: sid,
                                entries: state.entries.clone(),
                                images: state.takes_images,
                            },
                        );
                        if !state.config.is_empty() {
                            state.send_to(
                                sub_id,
                                &BridgeMessage::Config {
                                    options: state.config.clone(),
                                },
                            );
                        }
                        if !state.commands.is_empty() {
                            state.send_to(
                                sub_id,
                                &BridgeMessage::Commands {
                                    commands: state.commands.clone(),
                                },
                            );
                        }
                    }
                    BridgeEvent::SubscriberDisconnected { sub_id } => {
                        state.subscribers.remove(&sub_id);
                    }
                    BridgeEvent::SubscriberRequest { sub_id, request } => {
                        match request {
                            BridgeRequest::Prompt { seq, text } => {
                                state.enqueue_prompt(text, true);
                                state.send_to(sub_id, &BridgeMessage::Prompted { seq });
                            }
                            BridgeRequest::SetConfig { seq, config_id, value } => {
                                let Some(sid) = state.session_id.clone() else {
                                    state.send_to(sub_id, &BridgeMessage::ConfigSet { seq, ok: false });
                                    continue;
                                };
                                let acp = state.acp.clone();
                                let tx = state.event_tx.clone();
                                tokio::spawn(async move {
                                    let result = acp
                                        .request(
                                            "session/set_config_option",
                                            json!({
                                                "sessionId": sid,
                                                "configId": config_id,
                                                "value": value,
                                            }),
                                        )
                                        .await;
                                    let _ = tx.send(BridgeEvent::ConfigSetFinished {
                                        sub_id,
                                        seq,
                                        session_id: sid,
                                        config_id,
                                        value,
                                        result,
                                    });
                                });
                            }
                            BridgeRequest::Stop { seq } => {
                                if state.active_turn.is_none() {
                                    state.send_to(sub_id, &BridgeMessage::Stopped { seq, stopped: true });
                                    continue;
                                }
                                let (done_tx, done_rx) = oneshot::channel();
                                if let Some(ref mut turn) = state.active_turn {
                                    turn.done_waiters.push(done_tx);
                                }
                                state.cancel_active_turn();
                                let sub_tx = state.subscribers.get(&sub_id).cloned();
                                tokio::spawn(async move {
                                    let stopped = tokio::time::timeout(STOP_WAIT_TIMEOUT, done_rx)
                                        .await
                                        .is_ok();
                                    if let Some(tx) = sub_tx {
                                        let mut line = serialize_bridge_message(&BridgeMessage::Stopped {
                                            seq,
                                            stopped,
                                        });
                                        line.push('\n');
                                        let _ = tx.send(line);
                                    }
                                });
                            }
                            BridgeRequest::Attach { seq, media_type, data } => {
                                if state.takes_images {
                                    let name = state.attach_image(media_type, data);
                                    state.send_to(sub_id, &BridgeMessage::Attached { seq, name });
                                }
                            }
                        }
                    }
                    BridgeEvent::TurnFinished { result } => {
                        state.finish_turn(result);
                    }
                    BridgeEvent::ConfigSetFinished {
                        sub_id,
                        seq,
                        session_id,
                        config_id,
                        value,
                        result,
                    } => {
                        match result {
                            Ok(val) => {
                                state.apply_config(val.get("configOptions"));
                                state.chosen.insert(config_id, value);
                                if let Some(ref file) = state.conversation_file {
                                    let _ = record_session(file, &session_id, Some(&state.chosen));
                                }
                                state.send_to(sub_id, &BridgeMessage::ConfigSet { seq, ok: true });
                            }
                            Err(_) => {
                                state.send_to(sub_id, &BridgeMessage::ConfigSet { seq, ok: false });
                            }
                        }
                    }
                    BridgeEvent::RetrySignInFinished {
                        result,
                        loaded_config,
                        reapply_choices: maybe_choices,
                        clear_entries,
                    } => {
                        state.retrying_signin = false;
                        if clear_entries {
                            state.entries.clear();
                        }
                        match result {
                            Ok(Some(sid)) => {
                                state.session_id = Some(sid.clone());
                                if let Some(opts) = loaded_config {
                                    state.config = opts;
                                    state.broadcast(&BridgeMessage::Config {
                                        options: state.config.clone(),
                                    });
                                }
                                if let Some(choices) = maybe_choices {
                                    reapply_choices(&mut state, &mut acp_rx, &sid, choices).await;
                                }
                                state.write(&format!("\nSigned in to {}.\n", state.agent.name));
                            }
                            Ok(None) => state.write_sign_in_prompt(),
                            Err(err) => state.write_could_not_start(&err),
                        }
                    }
                }
            }
        }
    };

    // Teardown: restore TTY, stop listener & subscribers, close ACP, unlink socket, release claim.
    state.tty.set_raw_mode(false);
    accept_task.abort();
    state.subscribers.clear();
    state.acp.close();
    let _ = fs::remove_file(&socket_path);
    if let Some(ref file) = state.conversation_file {
        release_conversation(file);
    }
    let _ = std::io::stdout().flush();
    exit_code
}
