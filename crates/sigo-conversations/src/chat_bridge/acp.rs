//! Agent Client Protocol (ACP) JSON-RPC 2.0 stdio transport and payload parsers
//! (ADR-0012, SIGO-512, SIGO-860; mirrors `acp-connection.ts`, `acp-controls.ts`, `acp-plan.ts`, `acp-tools.ts`).

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};

use serde_json::{Value, json};
use sigo_protocol::conversations::v1::{
    ConfigChoice, ConfigOption, ConversationCommand, PlanTask, PlanTaskStatus, ToolCallEntry,
    ToolHunk, ToolKind, ToolResultEntry, ToolResultStatus,
};
use sigo_types::sync::MutexExt;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::{mpsc, oneshot, watch};
use tokio_util::task::TaskTracker;

use crate::budget::truncate_chars;
use crate::chat_bridge::protocol::{
    CONVERSATION_COMMAND_DESCRIPTION_CHARS, CONVERSATION_COMMAND_HINT_CHARS,
    CONVERSATIONS_MAX_COMMANDS, CONVERSATIONS_MAX_CONFIG_CHOICES, CONVERSATIONS_MAX_CONFIG_OPTIONS,
    is_valid_command_name,
};
use crate::claude::{PLAN_MAX_TASKS, PLAN_TASK_MAX_CHARS, cut_output, kept_hunks};

/// ACP's `auth_required` JSON-RPC error code.
pub const ACP_AUTH_REQUIRED: i64 = -32000;

/// Error returned by an ACP request.
#[derive(Debug, Clone)]
pub enum AcpError {
    /// The agent answered with a JSON-RPC error object.
    Rpc { code: i64, message: String },
    /// The agent exited (or could not be spawned) before answering.
    Exited(String),
}

impl AcpError {
    pub fn is_signed_out(&self) -> bool {
        matches!(
            self,
            Self::Rpc {
                code: ACP_AUTH_REQUIRED,
                ..
            }
        )
    }

    pub fn message(&self) -> &str {
        match self {
            Self::Rpc { message, .. } => message,
            Self::Exited(msg) => msg,
        }
    }
}

impl std::fmt::Display for AcpError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.message())
    }
}

/// Incoming JSON-RPC message initiated by the ACP agent.
#[derive(Debug, Clone)]
pub enum AcpIncoming {
    Notification {
        method: String,
        params: Value,
    },
    Request {
        id: Value,
        method: String,
        params: Value,
    },
}

type PendingMap = Arc<StdMutex<HashMap<String, oneshot::Sender<Result<Value, AcpError>>>>>;

/// Active JSON-RPC 2.0 connection over an ACP agent subprocess's stdio.
#[derive(Clone)]
pub struct AcpConnection {
    writer_tx: mpsc::UnboundedSender<String>,
    pending: PendingMap,
    next_id: Arc<AtomicU64>,
    exited_rx: watch::Receiver<bool>,
    kill_tx: watch::Sender<bool>,
    tasks: TaskTracker,
}

fn id_key(id: &Value) -> Option<String> {
    match id {
        Value::Number(n) => Some(format!("n:{n}")),
        Value::String(s) => Some(format!("s:{s}")),
        _ => None,
    }
}

impl AcpConnection {
    /// Spawns `command` in `cwd` speaking ACP JSON-RPC 2.0 over stdio.
    pub fn spawn(command: &[String], cwd: &Path) -> (Self, mpsc::UnboundedReceiver<AcpIncoming>) {
        let (writer_tx, mut writer_rx) = mpsc::unbounded_channel::<String>();
        let (incoming_tx, incoming_rx) = mpsc::unbounded_channel::<AcpIncoming>();
        let (exited_tx, exited_rx) = watch::channel(false);
        let (kill_tx, mut kill_rx) = watch::channel(false);
        let pending: PendingMap = Arc::new(StdMutex::new(HashMap::new()));

        let program = command.first().cloned().unwrap_or_default();
        let args = command.get(1..).map(|s| s.to_vec()).unwrap_or_default();
        let cwd_buf = cwd.to_path_buf();
        let pending_bg = Arc::clone(&pending);
        let tasks = TaskTracker::new();
        let spawn_tasks = tasks.clone();
        let inner_tasks = tasks.clone();
        spawn_tasks.spawn(async move {
            let mut cmd = Command::new(&program);
            cmd.args(&args)
                .current_dir(&cwd_buf)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .kill_on_drop(true);
            let mut child = match cmd.spawn() {
                Ok(child) => child,
                Err(err) => {
                    reject_all_pending(&pending_bg, &format!("Could not start agent: {err}"));
                    let _ = exited_tx.send(true);
                    return;
                }
            };

            let Some(mut stdin) = child.stdin.take() else {
                reject_all_pending(&pending_bg, "Missing agent stdin");
                let _ = exited_tx.send(true);
                return;
            };
            let Some(stdout) = child.stdout.take() else {
                reject_all_pending(&pending_bg, "Missing agent stdout");
                let _ = exited_tx.send(true);
                return;
            };

            let writer_task = inner_tasks.spawn(async move {
                while let Some(line) = writer_rx.recv().await {
                    if stdin.write_all(line.as_bytes()).await.is_err() {
                        break;
                    }
                    let _ = stdin.flush().await;
                }
            });

            let pending_read = Arc::clone(&pending_bg);
            let reader_task = inner_tasks.spawn(async move {
                let mut reader = BufReader::new(stdout);
                let mut line = String::new();
                while let Ok(n) = reader.read_line(&mut line).await {
                    if n == 0 {
                        break;
                    }
                    let trimmed = line.trim_end_matches(['\r', '\n']);
                    if let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(trimmed) {
                        let id = obj.get("id").cloned();
                        let method = obj
                            .get("method")
                            .and_then(Value::as_str)
                            .map(ToOwned::to_owned);
                        match (method, id) {
                            (None, Some(resp_id)) => {
                                if let Some(key) = id_key(&resp_id)
                                    && let Some(waiter) =
                                        pending_read.lock_unpoisoned().remove(&key)
                                {
                                    if let Some(err_obj) =
                                        obj.get("error").and_then(Value::as_object)
                                    {
                                        let code = err_obj
                                            .get("code")
                                            .and_then(Value::as_i64)
                                            .unwrap_or(-32603);
                                        let message = err_obj
                                            .get("message")
                                            .and_then(Value::as_str)
                                            .unwrap_or("failed")
                                            .to_owned();
                                        let _ = waiter.send(Err(AcpError::Rpc { code, message }));
                                    } else {
                                        let result =
                                            obj.get("result").cloned().unwrap_or(Value::Null);
                                        let _ = waiter.send(Ok(result));
                                    }
                                }
                            }
                            (Some(method), None) => {
                                let params = obj.get("params").cloned().unwrap_or(Value::Null);
                                let _ =
                                    incoming_tx.send(AcpIncoming::Notification { method, params });
                            }
                            (Some(method), Some(req_id)) => {
                                let params = obj.get("params").cloned().unwrap_or(Value::Null);
                                let _ = incoming_tx.send(AcpIncoming::Request {
                                    id: req_id,
                                    method,
                                    params,
                                });
                            }
                            (None, None) => {}
                        }
                    }
                    line.clear();
                }
            });

            tokio::select! {
                _ = child.wait() => {}
                _ = async { let _ = kill_rx.wait_for(|&v| v).await; } => {
                    let _ = child.kill().await;
                    let _ = child.wait().await;
                }
            }
            writer_task.abort();
            reader_task.abort();
            reject_all_pending(&pending_bg, "The agent exited");
            let _ = exited_tx.send(true);
        });

        let conn = Self {
            writer_tx,
            pending,
            next_id: Arc::new(AtomicU64::new(1)),
            exited_rx,
            kill_tx,
            tasks,
        };
        (conn, incoming_rx)
    }

    /// Sends a JSON-RPC request and awaits the agent's response.
    pub async fn request(&self, method: &str, params: Value) -> Result<Value, AcpError> {
        if *self.exited_rx.borrow() {
            return Err(AcpError::Exited("The agent exited".to_owned()));
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let key = format!("n:{id}");
        let (tx, rx) = oneshot::channel();
        self.pending.lock_unpoisoned().insert(key.clone(), tx);
        let line = format!(
            "{}\n",
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "method": method,
                "params": params,
            })
        );
        if self.writer_tx.send(line).is_err() {
            self.pending.lock_unpoisoned().remove(&key);
            return Err(AcpError::Exited("The agent exited".to_owned()));
        }
        rx.await
            .unwrap_or_else(|_| Err(AcpError::Exited("The agent exited".to_owned())))
    }

    /// Sends a JSON-RPC notification (no response expected, e.g. `session/cancel`).
    pub fn notify(&self, method: &str, params: Value) {
        let line = format!(
            "{}\n",
            json!({
                "jsonrpc": "2.0",
                "method": method,
                "params": params,
            })
        );
        let _ = self.writer_tx.send(line);
    }

    /// Sends a JSON-RPC result reply to an agent-initiated request.
    pub fn respond_ok(&self, id: Value, result: Value) {
        let line = format!(
            "{}\n",
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": result,
            })
        );
        let _ = self.writer_tx.send(line);
    }

    /// Sends a JSON-RPC error reply to an agent-initiated request.
    pub fn respond_err(&self, id: Value, code: i64, message: &str) {
        let line = format!(
            "{}\n",
            json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": code, "message": message },
            })
        );
        let _ = self.writer_tx.send(line);
    }

    /// Returns a watch receiver that flips to `true` once the agent subprocess has exited.
    pub fn exited_rx(&self) -> watch::Receiver<bool> {
        self.exited_rx.clone()
    }

    /// Terminates the agent subprocess.
    pub fn close(&self) {
        let _ = self.kill_tx.send(true);
        self.tasks.close();
    }
}

fn reject_all_pending(pending: &PendingMap, msg: &str) {
    for (_, tx) in pending.lock_unpoisoned().drain() {
        let _ = tx.send(Err(AcpError::Exited(msg.to_owned())));
    }
}

/// Parses ACP `configOptions` into canonical `ConfigOption` entries (`select` options only).
pub fn parse_acp_config_options(value: &Value) -> Vec<ConfigOption> {
    let Some(arr) = value.as_array() else {
        return Vec::new();
    };
    let mut options = Vec::new();
    for item in arr {
        let Some(obj) = item.as_object() else {
            continue;
        };
        if obj.get("type").and_then(Value::as_str) != Some("select") {
            continue;
        }
        let (Some(id), Some(name), Some(current_value), Some(raw_choices)) = (
            obj.get("id").and_then(Value::as_str),
            obj.get("name").and_then(Value::as_str),
            obj.get("currentValue").and_then(Value::as_str),
            obj.get("options").and_then(Value::as_array),
        ) else {
            continue;
        };
        if id.is_empty()
            || id.len() > 128
            || name.is_empty()
            || name.len() > 128
            || current_value.is_empty()
            || current_value.len() > 256
        {
            continue;
        }
        let category = obj
            .get("category")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty() && s.len() <= 64)
            .map(ToOwned::to_owned);
        let mut choices = Vec::new();
        let mut valid_choices = true;
        for c in raw_choices.iter().take(CONVERSATIONS_MAX_CONFIG_CHOICES) {
            let Some(co) = c.as_object() else {
                valid_choices = false;
                break;
            };
            let (Some(cv), Some(cn)) = (
                co.get("value").and_then(Value::as_str),
                co.get("name").and_then(Value::as_str),
            ) else {
                valid_choices = false;
                break;
            };
            if cv.is_empty() || cv.len() > 256 || cn.is_empty() || cn.len() > 256 {
                valid_choices = false;
                break;
            }
            let description = co
                .get("description")
                .and_then(Value::as_str)
                .map(|s| truncate_chars(s, 300))
                .filter(|s| !s.is_empty());
            choices.push(ConfigChoice {
                value: cv.to_owned(),
                name: cn.to_owned(),
                description,
                danger: false,
            });
        }
        if !valid_choices || choices.is_empty() {
            continue;
        }
        options.push(ConfigOption {
            id: id.to_owned(),
            name: name.to_owned(),
            category,
            value: current_value.to_owned(),
            label: None,
            note: None,
            more: None,
            choices,
        });
        if options.len() == CONVERSATIONS_MAX_CONFIG_OPTIONS {
            break;
        }
    }
    options
}

/// Parses ACP `availableCommands` into deduplicated `ConversationCommand` entries.
pub fn parse_acp_commands(value: &Value) -> Vec<ConversationCommand> {
    let Some(arr) = value.as_array() else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut commands = Vec::new();
    for item in arr {
        let Some(obj) = item.as_object() else {
            continue;
        };
        let Some(name) = obj.get("name").and_then(Value::as_str) else {
            continue;
        };
        if !is_valid_command_name(name) || seen.contains(name) {
            continue;
        }
        let description = obj
            .get("description")
            .and_then(Value::as_str)
            .map(|s| truncate_chars(s, CONVERSATION_COMMAND_DESCRIPTION_CHARS))
            .unwrap_or_default();
        let hint = obj
            .get("input")
            .and_then(Value::as_object)
            .and_then(|i| i.get("hint"))
            .and_then(Value::as_str)
            .map(|s| truncate_chars(s.trim(), CONVERSATION_COMMAND_HINT_CHARS))
            .filter(|s| !s.is_empty());
        seen.insert(name.to_owned());
        commands.push(ConversationCommand {
            name: name.to_owned(),
            description,
            terminal: false,
            hint,
        });
        if commands.len() == CONVERSATIONS_MAX_COMMANDS {
            break;
        }
    }
    commands
}

/// Parses an ACP `plan` session update into `PlanTask` entries.
pub fn acp_plan_tasks(update: &Value) -> Option<Vec<PlanTask>> {
    let entries = update.as_object()?.get("entries")?.as_array()?;
    let mut tasks = Vec::with_capacity(entries.len().min(PLAN_MAX_TASKS));
    for (index, item) in entries.iter().take(PLAN_MAX_TASKS).enumerate() {
        let obj = item.as_object()?;
        let content = obj.get("content")?.as_str()?;
        let status = match obj.get("status")?.as_str()? {
            "pending" => PlanTaskStatus::Pending,
            "in_progress" => PlanTaskStatus::InProgress,
            "completed" => PlanTaskStatus::Completed,
            _ => return None,
        };
        tasks.push(PlanTask {
            key: (index + 1).to_string(),
            text: Some(truncate_chars(content, PLAN_TASK_MAX_CHARS)),
            active: None,
            status: status as i32,
        });
    }
    Some(tasks)
}

#[derive(Debug, Clone)]
pub struct AcpToolContentItem {
    pub item_type: String,
    pub path: Option<String>,
    pub old_text: Option<String>,
    pub new_text: Option<String>,
    pub content_text: Option<String>,
}

/// One ACP tool call's fields merged across `tool_call`, `tool_call_update`, and permission requests.
#[derive(Debug, Clone)]
pub struct AcpToolCall {
    pub tool_call_id: String,
    pub name: Option<String>,
    pub kind: Option<String>,
    pub title: Option<String>,
    pub status: Option<String>,
    pub locations: Option<Vec<String>>,
    pub raw_input: Option<Value>,
    pub content: Option<Vec<AcpToolContentItem>>,
}

/// Parses an ACP `tool_call` / `tool_call_update` payload.
pub fn parse_tool_call(value: &Value) -> Option<AcpToolCall> {
    let obj = value.as_object()?;
    let tool_call_id = obj.get("toolCallId")?.as_str()?;
    if tool_call_id.is_empty() || tool_call_id.len() > 256 {
        return None;
    }
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .filter(|s| s.len() <= 256)
        .map(ToOwned::to_owned);
    let kind = obj
        .get("kind")
        .and_then(Value::as_str)
        .filter(|s| s.len() <= 64)
        .map(ToOwned::to_owned);
    let title = obj
        .get("title")
        .and_then(Value::as_str)
        .filter(|s| s.len() <= 4096)
        .map(ToOwned::to_owned);
    let status = obj
        .get("status")
        .and_then(Value::as_str)
        .filter(|s| s.len() <= 64)
        .map(ToOwned::to_owned);
    let locations = obj.get("locations").and_then(Value::as_array).map(|arr| {
        arr.iter()
            .filter_map(|loc| {
                loc.as_object()?
                    .get("path")?
                    .as_str()
                    .filter(|s| s.len() <= 4096)
                    .map(ToOwned::to_owned)
            })
            .collect()
    });
    let raw_input = obj.get("rawInput").cloned();
    let content = obj.get("content").and_then(Value::as_array).map(|arr| {
        arr.iter()
            .filter_map(|item| {
                let io = item.as_object()?;
                let item_type = io.get("type")?.as_str()?.to_owned();
                let path = io
                    .get("path")
                    .and_then(Value::as_str)
                    .filter(|s| s.len() <= 4096)
                    .map(ToOwned::to_owned);
                let old_text = io
                    .get("oldText")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned);
                let new_text = io
                    .get("newText")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned);
                let content_text = io
                    .get("content")
                    .and_then(Value::as_object)
                    .and_then(|c| c.get("text"))
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned);
                Some(AcpToolContentItem {
                    item_type,
                    path,
                    old_text,
                    new_text,
                    content_text,
                })
            })
            .collect()
    });
    Some(AcpToolCall {
        tool_call_id: tool_call_id.to_owned(),
        name,
        kind,
        title,
        status,
        locations,
        raw_input,
        content,
    })
}

/// Merges a later `AcpToolCall` update onto an earlier snapshot (defined fields win).
pub fn merge_tool_call(before: Option<&AcpToolCall>, update: AcpToolCall) -> AcpToolCall {
    let Some(before) = before else {
        return update;
    };
    AcpToolCall {
        tool_call_id: update.tool_call_id,
        name: update.name.or_else(|| before.name.clone()),
        kind: update.kind.or_else(|| before.kind.clone()),
        title: update.title.or_else(|| before.title.clone()),
        status: update.status.or_else(|| before.status.clone()),
        locations: update.locations.or_else(|| before.locations.clone()),
        raw_input: update.raw_input.or_else(|| before.raw_input.clone()),
        content: update.content.or_else(|| before.content.clone()),
    }
}

fn display_path(cwd: &Path, file: &str) -> String {
    let p = Path::new(file);
    if p.is_absolute()
        && let Ok(rel) = p.strip_prefix(cwd)
    {
        return rel.to_string_lossy().into_owned();
    }
    file.to_owned()
}

/// Converts a merged `AcpToolCall` into a `ToolCallEntry`.
pub fn build_acp_tool_call_entry(
    id: String,
    call: &AcpToolCall,
    cwd: &Path,
    at: Option<String>,
) -> ToolCallEntry {
    let file = call
        .locations
        .as_ref()
        .and_then(|l| l.first())
        .or_else(|| {
            call.content
                .as_ref()
                .and_then(|items| items.iter().find_map(|i| i.path.as_ref()))
        })
        .cloned();
    let name = call
        .name
        .as_deref()
        .or(call.kind.as_deref())
        .unwrap_or("tool")
        .to_owned();
    let title = call.title.clone().unwrap_or_else(|| name.clone());

    let (tool, text, entry_file) = match (call.kind.as_deref(), file) {
        (Some("edit" | "delete" | "move"), Some(file)) => {
            (ToolKind::Edit, display_path(cwd, &file), Some(file))
        }
        (Some("read"), Some(file)) => (ToolKind::File, display_path(cwd, &file), Some(file)),
        (Some("search"), _) => (ToolKind::Search, title, None),
        (Some("execute"), _) => {
            let cmd = call
                .raw_input
                .as_ref()
                .and_then(Value::as_object)
                .and_then(|o| o.get("command"))
                .and_then(Value::as_str)
                .map(ToOwned::to_owned);
            (ToolKind::Command, cmd.unwrap_or(title), None)
        }
        _ => (ToolKind::Other, title, None),
    };

    ToolCallEntry {
        id,
        tool_use_id: call.tool_call_id.clone(),
        tool: tool as i32,
        name,
        text,
        scope: None,
        file: entry_file,
        input: Vec::new(),
        has_input: false,
        description: None,
        agent_type: None,
        ask: None,
        parent: None,
        at,
        usage: None,
    }
}

fn lines_of(text: &str) -> Vec<&str> {
    if text.is_empty() {
        Vec::new()
    } else {
        text.strip_suffix('\n')
            .unwrap_or(text)
            .split('\n')
            .collect()
    }
}

/// Computes diff hunks turning `old_text` into `new_text` (mirrors `acp-tools.ts:textChangeHunks`).
pub fn text_change_hunks(old_text: Option<&str>, new_text: &str) -> Vec<ToolHunk> {
    let before = lines_of(old_text.unwrap_or(""));
    let after = lines_of(new_text);
    if old_text.is_none_or(str::is_empty) {
        return if after.is_empty() {
            Vec::new()
        } else {
            vec![ToolHunk {
                old_start: 0,
                new_start: 1,
                lines: after.into_iter().map(|l| format!("+{l}")).collect(),
            }]
        };
    }
    let mut start = 0usize;
    while start < before.len() && start < after.len() && before[start] == after[start] {
        start += 1;
    }
    let mut end = 0usize;
    while end < before.len() - start
        && end < after.len() - start
        && before[before.len() - 1 - end] == after[after.len() - 1 - end]
    {
        end += 1;
    }
    if start == before.len() && start == after.len() {
        return Vec::new();
    }
    let from = start.saturating_sub(3);
    let mut lines = Vec::new();
    for line in &before[from..start] {
        lines.push(format!(" {line}"));
    }
    for line in &before[start..before.len() - end] {
        lines.push(format!("-{line}"));
    }
    for line in &after[start..after.len() - end] {
        lines.push(format!("+{line}"));
    }
    let after_end = (before.len() - end + 3).min(before.len());
    for line in &before[before.len() - end..after_end] {
        lines.push(format!(" {line}"));
    }
    vec![ToolHunk {
        old_start: (from + 1) as u32,
        new_start: (from + 1) as u32,
        lines,
    }]
}

/// Extracts kept diff hunks + added/removed line counts from a tool call's `diff` content blocks.
pub fn tool_call_change(call: &AcpToolCall) -> Option<(Vec<ToolHunk>, u32, u32)> {
    let items = call.content.as_ref()?;
    let diffs: Vec<&AcpToolContentItem> = items
        .iter()
        .filter(|i| i.item_type == "diff" && i.new_text.is_some())
        .collect();
    if diffs.is_empty() {
        return None;
    }
    let all_hunks: Vec<ToolHunk> = diffs
        .into_iter()
        .flat_map(|item| {
            text_change_hunks(
                item.old_text.as_deref(),
                item.new_text.as_deref().unwrap_or(""),
            )
        })
        .collect();
    Some(kept_hunks(all_hunks))
}

/// Builds a `ToolResultEntry` for a completed or failed ACP tool call.
pub fn build_acp_tool_result_entry(
    id: String,
    call: &AcpToolCall,
    status: ToolResultStatus,
    at: Option<String>,
) -> ToolResultEntry {
    let output = call
        .content
        .as_ref()
        .map(|items| {
            items
                .iter()
                .filter(|i| i.item_type == "content")
                .filter_map(|i| i.content_text.as_deref())
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join("\n")
        })
        .unwrap_or_default();
    let (text, line_count) = cut_output(&output);
    let change = if status == ToolResultStatus::Done {
        tool_call_change(call)
    } else {
        None
    };
    let (hunks, has_hunks, added, removed) = match change {
        Some((h, a, r)) => (h, true, Some(a), Some(r)),
        None => (Vec::new(), false, None, None),
    };
    ToolResultEntry {
        id,
        tool_use_id: call.tool_call_id.clone(),
        status: status as i32,
        text,
        line_count,
        exit_code: None,
        first_line: None,
        total_lines: None,
        hunks,
        has_hunks,
        added,
        removed,
        background: None,
        task_id: None,
        tool_count: None,
        has_duration_ms: false,
        duration_ms: 0,
        parent: None,
        at,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_acp_commands_deduplicated_and_config_options() {
        let cmds = parse_acp_commands(&json!([
            { "name": "compact", "description": "Compact the conversation" },
            { "name": "review", "description": "Review", "input": { "hint": "  what to review  " } },
            { "name": "compact", "description": "Duplicate" },
            { "name": "bad name!", "description": "Invalid" }
        ]));
        assert_eq!(cmds.len(), 2);
        assert_eq!(cmds[0].name, "compact");
        assert_eq!(cmds[1].name, "review");
        assert_eq!(cmds[1].hint.as_deref(), Some("what to review"));

        let opts = parse_acp_config_options(&json!([
            {
                "id": "mode",
                "name": "Mode",
                "category": "mode",
                "type": "select",
                "currentValue": "default",
                "options": [
                    { "value": "default", "name": "Default" },
                    { "value": "plan", "name": "Plan" }
                ]
            },
            {
                "id": "ignored",
                "name": "Ignored",
                "type": "toggle",
                "currentValue": true,
                "options": []
            }
        ]));
        assert_eq!(opts.len(), 1);
        assert_eq!(opts[0].id, "mode");
        assert_eq!(opts[0].choices.len(), 2);
    }

    #[test]
    fn computes_text_change_hunks_for_new_and_edited_files() {
        let new_hunks = text_change_hunks(None, "hello\n");
        assert_eq!(new_hunks.len(), 1);
        assert_eq!(new_hunks[0].old_start, 0);
        assert_eq!(new_hunks[0].new_start, 1);
        assert_eq!(new_hunks[0].lines, vec!["+hello"]);

        let edit_hunks = text_change_hunks(Some("a\nb\nc\n"), "a\nB\nc\n");
        assert_eq!(edit_hunks.len(), 1);
        assert_eq!(edit_hunks[0].old_start, 1);
        assert_eq!(edit_hunks[0].lines, vec![" a", "-b", "+B", " c"]);
    }
}
