use super::*;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum StreamKind {
    User,
    Assistant,
    Thinking,
}

pub(crate) struct QueuedPrompt {
    pub(crate) text: String,
    pub(crate) images: Vec<(String, String)>,
}

pub(crate) struct ActiveTurn {
    pub(crate) session_id: String,
    pub(crate) done_waiters: Vec<oneshot::Sender<()>>,
}

pub(crate) struct PendingPermission {
    pub(crate) req_id: Value,
    pub(crate) options: Vec<(String, String, String)>, // (key, name, option_id)
}

pub(crate) enum BridgeEvent {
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

pub(crate) fn format_status(app: &str, state: &str, question: Option<&str>) -> String {
    match question {
        Some(q) => {
            let encoded = BASE64_STANDARD.encode(q.as_bytes());
            format!("\x1b]7501;state={state}:kind=permission:msg={encoded}:app={app}\x1b\\")
        }
        None => format!("\x1b]7501;state={state}:app={app}\x1b\\"),
    }
}

pub(crate) async fn check_unsupported_version(agent: &BridgeAgent) -> Option<String> {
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

pub(crate) fn extract_leading_command(text: &str) -> Option<&str> {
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

pub(crate) fn extract_image_names(text: &str) -> Vec<String> {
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

pub(crate) struct BridgeState {
    pub(crate) agent: BridgeAgent,
    pub(crate) cwd: PathBuf,
    pub(crate) conversation_file: Option<PathBuf>,
    pub(crate) unsupported: Option<String>,
    pub(crate) output: BridgeOutputFn,
    pub(crate) acp: AcpConnection,
    pub(crate) entries: Vec<ConversationEntry>,
    pub(crate) subscribers: HashMap<u64, mpsc::UnboundedSender<String>>,
    pub(crate) counter: u64,
    pub(crate) streaming: Option<StreamKind>,
    pub(crate) loading: bool,
    pub(crate) commands: Vec<ConversationCommand>,
    pub(crate) config: Vec<ConfigOption>,
    pub(crate) chosen: ConfigChoices,
    pub(crate) session_id: Option<String>,
    pub(crate) takes_images: bool,
    pub(crate) images: VecDeque<(String, String, String)>,
    pub(crate) image_count: u64,
    pub(crate) calls: HashMap<String, AcpToolCall>,
    pub(crate) shown: HashSet<String>,
    pub(crate) ended: HashSet<String>,
    pub(crate) pending_permission: Option<PendingPermission>,
    pub(crate) prompt_queue: VecDeque<QueuedPrompt>,
    pub(crate) active_turn: Option<ActiveTurn>,
    pub(crate) retrying_signin: bool,
    pub(crate) tty: TtyController,
    pub(crate) editor: LineEditor,
    pub(crate) typed: String,
    pub(crate) event_tx: mpsc::UnboundedSender<BridgeEvent>,
    pub(crate) tasks: TaskTracker,
    pub(crate) cancel: CancellationToken,
}

impl BridgeState {
    pub(crate) fn write(&self, text: &str) {
        (self.output)(text);
    }

    pub(crate) fn status(&self, state: &str, question: Option<&str>) {
        self.write(&format_status(&self.agent.app, state, question));
    }

    pub(crate) fn next_id(&mut self) -> u64 {
        self.counter += 1;
        self.counter
    }

    pub(crate) fn broadcast(&self, msg: &BridgeMessage) {
        if self.subscribers.is_empty() {
            return;
        }
        let mut line = serialize_bridge_message(msg);
        line.push('\n');
        for tx in self.subscribers.values() {
            let _ = tx.send(line.clone());
        }
    }

    pub(crate) fn send_to(&self, sub_id: u64, msg: &BridgeMessage) {
        if let Some(tx) = self.subscribers.get(&sub_id) {
            let mut line = serialize_bridge_message(msg);
            line.push('\n');
            let _ = tx.send(line);
        }
    }

    pub(crate) fn add_entry(&mut self, entry: ConversationEntry) {
        self.entries.push(entry.clone());
        self.broadcast(&BridgeMessage::Entries {
            entries: vec![entry],
        });
    }

    pub(crate) fn apply_config(&mut self, reported: Option<&Value>) {
        let Some(val) = reported else {
            return;
        };
        self.config = parse_acp_config_options(val);
        self.broadcast(&BridgeMessage::Config {
            options: self.config.clone(),
        });
    }

    pub(crate) fn note_call(&mut self, update: AcpToolCall) -> AcpToolCall {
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

    pub(crate) fn handle_acp_incoming(&mut self, msg: AcpIncoming) {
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
                        let is_thinking = session_update == "agent_thought_chunk";
                        let (kind, prefix, heading) = if is_thinking {
                            (StreamKind::Thinking, "thinking", "\n(thinking) ")
                        } else {
                            (StreamKind::Assistant, "assistant", "\n")
                        };
                        let continues = self.streaming == Some(kind);
                        if !continues {
                            self.write(heading);
                        }
                        let id = format!("{prefix}-{}", self.next_id());
                        let text_owned = text.to_owned();
                        let at = Some(now_iso_utc());
                        let entry_kind = if is_thinking {
                            conversation_entry::Kind::Thinking(ThinkingEntry {
                                id,
                                text: text_owned,
                                at,
                                usage: None,
                                continues,
                            })
                        } else {
                            conversation_entry::Kind::Message(MessageEntry {
                                id,
                                kind: MessageKind::Assistant as i32,
                                text: text_owned,
                                at,
                                usage: None,
                                continues,
                                ask: None,
                            })
                        };
                        let entry = ConversationEntry {
                            kind: Some(entry_kind),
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

    pub(crate) fn answer_permission_key(&mut self, key: &str) {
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

    pub(crate) fn cancel_permission(&mut self) {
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

    pub(crate) fn cancel_active_turn(&mut self) {
        let Some(ref turn) = self.active_turn else {
            return;
        };
        let sid = turn.session_id.clone();
        self.acp
            .notify("session/cancel", json!({ "sessionId": sid }));
        self.cancel_permission();
    }

    pub(crate) fn attach_image(&mut self, mime_type: String, data: String) -> String {
        self.image_count += 1;
        let name = format!("[Image {}]", self.image_count);
        self.images.push_back((name.clone(), mime_type, data));
        while self.images.len() > KEPT_IMAGES {
            self.images.pop_front();
        }
        name
    }

    pub(crate) fn take_named_image(&mut self, name: &str) -> Option<(String, String)> {
        let pos = self.images.iter().position(|(n, _, _)| n == name)?;
        let (_, mime_type, data) = self.images.remove(pos)?;
        Some((mime_type, data))
    }

    pub(crate) fn enqueue_prompt(&mut self, text: String, from_chat: bool) {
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

    pub(crate) fn start_next_turn(&mut self) {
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
        self.tasks.spawn(async move {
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

    pub(crate) fn finish_turn(&mut self, result: Result<Value, AcpError>) {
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

    pub(crate) fn handle_stdin_chunk(&mut self, bytes: &[u8]) -> Option<i32> {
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

    pub(crate) fn start_retry_sign_in(&mut self) {
        if self.retrying_signin {
            return;
        }
        self.retrying_signin = true;
        let acp = self.acp.clone();
        let cwd = self.cwd.clone();
        let conv_file = self.conversation_file.clone();
        let tx = self.event_tx.clone();
        self.tasks.spawn(async move {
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

    pub(crate) fn write_sign_in_prompt(&self) {
        let cmd = self.agent.command.first().map(String::as_str).unwrap_or("");
        self.write(&format!(
            "\nSign in to {}: run {cmd} in another terminal and log in, then press Enter here.\n",
            self.agent.name
        ));
    }

    pub(crate) fn write_could_not_start(&self, err: &AcpError) {
        self.write(&format!(
            "\n{} could not start: {}\n",
            self.agent.name,
            err.message()
        ));
    }
}
