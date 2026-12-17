use super::discovery::{IGNORED_CODEX_ITEMS, IGNORED_CODEX_RECORDS};
use super::*;

pub struct CodexLineParser {
    cwd: Option<String>,
    asking: HashSet<String>,
}

impl Default for CodexLineParser {
    fn default() -> Self {
        Self::new()
    }
}

impl CodexLineParser {
    pub fn new() -> Self {
        Self {
            cwd: None,
            asking: HashSet::new(),
        }
    }

    pub fn parse(&mut self, line: &str) -> TranscriptLineResult {
        let Ok(Value::Object(record)) = serde_json::from_str::<Value>(line) else {
            return TranscriptLineResult::Malformed;
        };
        let Some(rec_type) = record.get("type").and_then(Value::as_str) else {
            return TranscriptLineResult::Malformed;
        };
        let at = record
            .get("timestamp")
            .and_then(Value::as_str)
            .filter(|s| s.len() <= 64)
            .map(ToOwned::to_owned);
        if rec_type == "session_meta"
            && let Some(meta_cwd) = codex_session_meta(line).and_then(|m| m.cwd)
        {
            self.cwd = Some(meta_cwd);
        }
        if rec_type == "response_item" {
            return codex_question_record(record.get("payload"), at, &mut self.asking);
        }
        if IGNORED_CODEX_RECORDS.contains(&rec_type) {
            return TranscriptLineResult::Ignored;
        }
        if rec_type != "event_msg" {
            return TranscriptLineResult::Unknown;
        }
        let Some(payload) = record.get("payload").and_then(Value::as_object) else {
            return TranscriptLineResult::Malformed;
        };
        let Some(event_type) = payload.get("type").and_then(Value::as_str) else {
            return TranscriptLineResult::Malformed;
        };
        if event_type == "turn_aborted" {
            return parse_turn_aborted(payload, at);
        }
        if event_type != "item_completed" {
            return TranscriptLineResult::Ignored;
        }
        let Some(item) = payload.get("item").and_then(Value::as_object) else {
            return TranscriptLineResult::Malformed;
        };
        let Some(item_type) = item.get("type").and_then(Value::as_str) else {
            return TranscriptLineResult::Malformed;
        };
        if IGNORED_CODEX_ITEMS.contains(&item_type) {
            return TranscriptLineResult::Ignored;
        }
        match parse_codex_item(item_type, item, at, self.cwd.as_deref()) {
            CodexItemParse::Entries(entries) if !entries.is_empty() => {
                TranscriptLineResult::Entries {
                    entries,
                    branch: None,
                }
            }
            CodexItemParse::Entries(_) => TranscriptLineResult::Ignored,
            CodexItemParse::Unknown => TranscriptLineResult::Unknown,
            CodexItemParse::Malformed => TranscriptLineResult::Malformed,
        }
    }
}

pub(crate) enum CodexItemParse {
    Entries(Vec<ConversationEntry>),
    Unknown,
    Malformed,
}

pub(crate) fn parse_turn_aborted(
    payload: &Map<String, Value>,
    at: Option<String>,
) -> TranscriptLineResult {
    let Some(turn_id) = payload
        .get("turn_id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && s.len() <= 256)
    else {
        return TranscriptLineResult::Malformed;
    };
    let Some(reason) = payload
        .get("reason")
        .and_then(Value::as_str)
        .filter(|s| s.len() <= 64)
    else {
        return TranscriptLineResult::Malformed;
    };
    if reason != "interrupted" {
        return TranscriptLineResult::Ignored;
    }
    TranscriptLineResult::Entries {
        entries: vec![ConversationEntry {
            kind: Some(conversation_entry::Kind::Notice(NoticeEntry {
                id: format!("{turn_id}:stopped"),
                text: "Stopped".to_owned(),
                tone: NoticeTone::Stopped as i32,
                mid_turn: None,
                tool_use_id: None,
                result: None,
                tool_count: None,
                has_duration_ms: false,
                duration_ms: 0,
                at,
            })),
        }],
        branch: None,
    }
}

pub(crate) fn join_typed_text(parts: &[Value], expected_type: &str) -> String {
    parts
        .iter()
        .filter_map(|p| {
            let obj = p.as_object()?;
            if obj.get("type")?.as_str()? != expected_type {
                return None;
            }
            let text = obj.get("text")?.as_str()?;
            (!text.is_empty()).then_some(text)
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

pub(crate) fn codex_tool_status(status: &str) -> ToolResultStatus {
    match status {
        "completed" => ToolResultStatus::Done,
        "failed" | "declined" => ToolResultStatus::Failed,
        _ => ToolResultStatus::Interrupted,
    }
}

pub(crate) fn change_hunks(change: &Map<String, Value>) -> Vec<ToolHunk> {
    if let Some(diff) = change.get("unified_diff").and_then(Value::as_str) {
        let mut hunks: Vec<ToolHunk> = Vec::new();
        for line in diff.strip_suffix('\n').unwrap_or(diff).split('\n') {
            if let Some((old_start, new_start)) = parse_unified_hunk_header(line) {
                hunks.push(ToolHunk {
                    old_start,
                    new_start,
                    lines: Vec::new(),
                });
            } else if line.starts_with([' ', '+', '-'])
                && let Some(last) = hunks.last_mut()
            {
                last.lines.push(line.to_owned());
            }
        }
        return hunks;
    }
    let Some(content) = change
        .get("content")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    else {
        return Vec::new();
    };
    let lines: Vec<&str> = content
        .strip_suffix('\n')
        .unwrap_or(content)
        .split('\n')
        .collect();
    if change.get("type").and_then(Value::as_str) == Some("delete") {
        vec![ToolHunk {
            old_start: 1,
            new_start: 0,
            lines: lines.into_iter().map(|l| format!("-{l}")).collect(),
        }]
    } else {
        vec![ToolHunk {
            old_start: 0,
            new_start: 1,
            lines: lines.into_iter().map(|l| format!("+{l}")).collect(),
        }]
    }
}

pub(crate) fn parse_unified_hunk_header(line: &str) -> Option<(u32, u32)> {
    let rest = line.strip_prefix("@@ -")?;
    let space = rest.find(' ')?;
    let old_part = &rest[..space];
    let old_start = old_part.split(',').next()?.parse::<u32>().ok()?;
    let after_plus = rest[space + 1..].strip_prefix('+')?;
    let end = after_plus.find(" @@")?;
    let new_start = after_plus[..end].split(',').next()?.parse::<u32>().ok()?;
    Some((old_start, new_start))
}

pub(crate) fn parse_codex_item(
    item_type: &str,
    item: &Map<String, Value>,
    at: Option<String>,
    cwd: Option<&str>,
) -> CodexItemParse {
    let Some(id) = item
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && s.len() <= 256)
    else {
        return CodexItemParse::Malformed;
    };
    let rel = |path: &str| -> String {
        if let Some(c) = cwd
            && let Some(rest) = path.strip_prefix(c).and_then(|r| r.strip_prefix('/'))
        {
            return rest.to_owned();
        }
        path.to_owned()
    };

    match item_type {
        "UserMessage" => {
            let Some(content) = item.get("content").and_then(Value::as_array) else {
                return CodexItemParse::Malformed;
            };
            let text = join_typed_text(content, "text");
            if text.is_empty() {
                CodexItemParse::Entries(Vec::new())
            } else {
                let shown = unwrap_question_reply(&text).unwrap_or(text);
                CodexItemParse::Entries(vec![ConversationEntry {
                    kind: Some(conversation_entry::Kind::Message(MessageEntry {
                        id: id.to_owned(),
                        kind: MessageKind::User as i32,
                        text: shown,
                        at,
                        usage: None,
                        continues: false,
                        ask: None,
                    })),
                }])
            }
        }
        "AgentMessage" => {
            let Some(content) = item.get("content").and_then(Value::as_array) else {
                return CodexItemParse::Malformed;
            };
            let text = join_typed_text(content, "Text");
            let ask = parse_codex_async_questions(item.get("questions"));
            if text.is_empty() {
                CodexItemParse::Entries(Vec::new())
            } else {
                CodexItemParse::Entries(vec![ConversationEntry {
                    kind: Some(conversation_entry::Kind::Message(MessageEntry {
                        id: id.to_owned(),
                        kind: MessageKind::Assistant as i32,
                        text,
                        at,
                        usage: None,
                        continues: false,
                        ask,
                    })),
                }])
            }
        }
        "Reasoning" => {
            let Some(arr) = item.get("summary_text").and_then(Value::as_array) else {
                return CodexItemParse::Malformed;
            };
            let mut parts = Vec::with_capacity(arr.len());
            for v in arr {
                let Some(s) = v.as_str() else {
                    return CodexItemParse::Malformed;
                };
                parts.push(s);
            }
            if parts.is_empty() {
                CodexItemParse::Entries(Vec::new())
            } else {
                CodexItemParse::Entries(vec![ConversationEntry {
                    kind: Some(conversation_entry::Kind::Thinking(ThinkingEntry {
                        id: id.to_owned(),
                        text: parts.join("\n\n"),
                        at,
                        usage: None,
                        continues: false,
                    })),
                }])
            }
        }
        "CommandExecution" => {
            let (Some(cmd_arr), Some(status)) = (
                item.get("command").and_then(Value::as_array),
                item.get("status").and_then(Value::as_str),
            ) else {
                return CodexItemParse::Malformed;
            };
            let mut cmd = Vec::with_capacity(cmd_arr.len());
            for v in cmd_arr {
                let Some(s) = v.as_str() else {
                    return CodexItemParse::Malformed;
                };
                cmd.push(s);
            }
            let text = if cmd.len() == 3 && matches!(cmd[1], "-c" | "-lc") {
                cmd[2].to_owned()
            } else {
                cmd.join(" ")
            };
            let output = item
                .get("aggregated_output")
                .and_then(Value::as_str)
                .unwrap_or("");
            let (cut_text, line_count) = cut_output(output);
            let exit_code = item
                .get("exit_code")
                .and_then(Value::as_i64)
                .and_then(|v| i32::try_from(v).ok());
            CodexItemParse::Entries(vec![
                ConversationEntry {
                    kind: Some(conversation_entry::Kind::ToolCall(ToolCallEntry {
                        id: id.to_owned(),
                        tool_use_id: id.to_owned(),
                        tool: ToolKind::Command as i32,
                        name: "exec".to_owned(),
                        text: truncate_chars(&text, TOOL_OUTPUT_MAX_CHARS),
                        scope: None,
                        file: None,
                        input: Vec::new(),
                        has_input: false,
                        description: None,
                        agent_type: None,
                        ask: None,
                        parent: None,
                        at: at.clone(),
                        usage: None,
                    })),
                },
                ConversationEntry {
                    kind: Some(conversation_entry::Kind::ToolResult(ToolResultEntry {
                        id: format!("{id}:result"),
                        tool_use_id: id.to_owned(),
                        status: codex_tool_status(status) as i32,
                        text: cut_text,
                        line_count,
                        exit_code,
                        first_line: None,
                        total_lines: None,
                        hunks: Vec::new(),
                        has_hunks: false,
                        added: None,
                        removed: None,
                        background: None,
                        task_id: None,
                        tool_count: None,
                        has_duration_ms: false,
                        duration_ms: 0,
                        parent: None,
                        at,
                    })),
                },
            ])
        }
        "FileChange" => {
            let (Some(status), Some(changes)) = (
                item.get("status").and_then(Value::as_str),
                item.get("changes").and_then(Value::as_object),
            ) else {
                return CodexItemParse::Malformed;
            };
            let mut entries = Vec::with_capacity(changes.len() * 2);
            for (index, (path, raw_change)) in changes.iter().enumerate() {
                let Some(change) = raw_change.as_object() else {
                    return CodexItemParse::Malformed;
                };
                if change.get("type").and_then(Value::as_str).is_none() {
                    return CodexItemParse::Malformed;
                }
                let tool_use_id = format!("{id}:{index}");
                let move_path = change.get("move_path").and_then(Value::as_str);
                let target = move_path.unwrap_or(path.as_str());
                let display_text = match move_path {
                    Some(mv) => format!("{} \u{2192} {}", rel(path), rel(mv)),
                    None => rel(path),
                };
                let file =
                    (target.starts_with('/') && target.len() <= 4096).then(|| target.to_owned());
                let (hunks, added, removed) = kept_hunks(change_hunks(change));
                entries.push(ConversationEntry {
                    kind: Some(conversation_entry::Kind::ToolCall(ToolCallEntry {
                        id: tool_use_id.clone(),
                        tool_use_id: tool_use_id.clone(),
                        tool: ToolKind::Edit as i32,
                        name: "apply_patch".to_owned(),
                        text: display_text,
                        scope: None,
                        file,
                        input: Vec::new(),
                        has_input: false,
                        description: None,
                        agent_type: None,
                        ask: None,
                        parent: None,
                        at: at.clone(),
                        usage: None,
                    })),
                });
                entries.push(ConversationEntry {
                    kind: Some(conversation_entry::Kind::ToolResult(ToolResultEntry {
                        id: format!("{tool_use_id}:result"),
                        tool_use_id,
                        status: codex_tool_status(status) as i32,
                        text: String::new(),
                        line_count: 0,
                        exit_code: None,
                        first_line: None,
                        total_lines: None,
                        hunks,
                        has_hunks: true,
                        added: Some(added),
                        removed: Some(removed),
                        background: None,
                        task_id: None,
                        tool_count: None,
                        has_duration_ms: false,
                        duration_ms: 0,
                        parent: None,
                        at: at.clone(),
                    })),
                });
            }
            CodexItemParse::Entries(entries)
        }
        "McpToolCall" => {
            let (Some(server), Some(tool_name), Some(status)) = (
                item.get("server").and_then(Value::as_str),
                item.get("tool").and_then(Value::as_str),
                item.get("status").and_then(Value::as_str),
            ) else {
                return CodexItemParse::Malformed;
            };
            let empty_map = Map::new();
            let args = item
                .get("arguments")
                .and_then(Value::as_object)
                .unwrap_or(&empty_map);
            let subject = first_string_value(args).unwrap_or("");
            let output = item
                .get("result")
                .and_then(Value::as_object)
                .and_then(|r| r.get("content"))
                .and_then(Value::as_array)
                .map(|arr| join_typed_text(arr, "text"))
                .unwrap_or_default();
            let (cut_text, line_count) = cut_output(&output);
            CodexItemParse::Entries(vec![
                ConversationEntry {
                    kind: Some(conversation_entry::Kind::ToolCall(ToolCallEntry {
                        id: id.to_owned(),
                        tool_use_id: id.to_owned(),
                        tool: ToolKind::Other as i32,
                        name: truncate_chars(&format!("mcp__{server}__{tool_name}"), 256),
                        text: truncate_chars(subject, TOOL_OUTPUT_MAX_CHARS),
                        scope: None,
                        file: None,
                        input: input_lines(args),
                        has_input: true,
                        description: None,
                        agent_type: None,
                        ask: None,
                        parent: None,
                        at: at.clone(),
                        usage: None,
                    })),
                },
                ConversationEntry {
                    kind: Some(conversation_entry::Kind::ToolResult(ToolResultEntry {
                        id: format!("{id}:result"),
                        tool_use_id: id.to_owned(),
                        status: codex_tool_status(status) as i32,
                        text: cut_text,
                        line_count,
                        exit_code: None,
                        first_line: None,
                        total_lines: None,
                        hunks: Vec::new(),
                        has_hunks: false,
                        added: None,
                        removed: None,
                        background: None,
                        task_id: None,
                        tool_count: None,
                        has_duration_ms: false,
                        duration_ms: 0,
                        parent: None,
                        at,
                    })),
                },
            ])
        }
        "Extension" => {
            let Some(kind) = item.get("kind").and_then(Value::as_str) else {
                return CodexItemParse::Malformed;
            };
            if kind != "web.search" {
                return CodexItemParse::Entries(Vec::new());
            }
            let query = item.get("query").and_then(Value::as_str).unwrap_or("");
            let titles: Vec<&str> = item
                .get("results")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|r| {
                            r.as_object()?
                                .get("title")?
                                .as_str()
                                .filter(|s| !s.is_empty())
                        })
                        .collect()
                })
                .unwrap_or_default();
            let (cut_text, line_count) = cut_output(&titles.join("\n"));
            CodexItemParse::Entries(vec![
                ConversationEntry {
                    kind: Some(conversation_entry::Kind::ToolCall(ToolCallEntry {
                        id: id.to_owned(),
                        tool_use_id: id.to_owned(),
                        tool: ToolKind::Search as i32,
                        name: "WebSearch".to_owned(),
                        text: truncate_chars(query, 4096),
                        scope: None,
                        file: None,
                        input: Vec::new(),
                        has_input: false,
                        description: None,
                        agent_type: None,
                        ask: None,
                        parent: None,
                        at: at.clone(),
                        usage: None,
                    })),
                },
                ConversationEntry {
                    kind: Some(conversation_entry::Kind::ToolResult(ToolResultEntry {
                        id: format!("{id}:result"),
                        tool_use_id: id.to_owned(),
                        status: ToolResultStatus::Done as i32,
                        text: cut_text,
                        line_count,
                        exit_code: None,
                        first_line: None,
                        total_lines: None,
                        hunks: Vec::new(),
                        has_hunks: false,
                        added: None,
                        removed: None,
                        background: None,
                        task_id: None,
                        tool_count: None,
                        has_duration_ms: false,
                        duration_ms: 0,
                        parent: None,
                        at,
                    })),
                },
            ])
        }
        "ContextCompaction" => CodexItemParse::Entries(vec![ConversationEntry {
            kind: Some(conversation_entry::Kind::Message(MessageEntry {
                id: id.to_owned(),
                kind: MessageKind::Compaction as i32,
                text: String::new(),
                at,
                usage: None,
                continues: false,
                ask: None,
            })),
        }]),
        _ => CodexItemParse::Unknown,
    }
}
