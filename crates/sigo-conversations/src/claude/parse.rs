use super::entries::*;
use super::*;

pub(crate) const IGNORED_CLAUDE_TYPES: &[&str] = &[
    "mode",
    "permission-mode",
    "last-prompt",
    "session-owner",
    "atis-latch",
    "api-request",
    "api-request-route",
    "api-request-blob",
    "api-request-shape",
    "ai-title",
    "queue-operation",
    "system",
    "file-history-snapshot",
    "file-history-delta",
    "tools-used",
    "summary",
];

pub(crate) const CLAUDE_PLAN_TOOLS: &[&str] = &[
    "TodoWrite",
    "TaskCreate",
    "TaskUpdate",
    "TaskList",
    "TaskGet",
];

pub(crate) const INTERRUPTED_PREFIXES: &[&str] = &[
    "[Request interrupted by user",
    "The user doesn't want to proceed with this tool use",
];

pub(crate) fn text_of_content(value: Option<&Value>) -> String {
    match value {
        None => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(arr)) => arr
            .iter()
            .filter_map(|block| {
                let obj = block.as_object()?;
                if obj.get("type")?.as_str()? != "text" {
                    return None;
                }
                let text = obj.get("text")?.as_str()?;
                (!text.is_empty()).then_some(text)
            })
            .collect::<Vec<_>>()
            .join("\n\n"),
        _ => String::new(),
    }
}

pub(crate) fn tag_text(text: &str, name: &str) -> Option<String> {
    let open = format!("<{name}>");
    let close = format!("</{name}>");
    let start = text.find(&open)? + open.len();
    let end = text[start..].find(&close)? + start;
    Some(text[start..end].trim().to_owned())
}

pub(crate) fn parse_task_notice(text: &str) -> Option<NoticeEntry> {
    if !text.trim_start().starts_with("<task-notification>") {
        return None;
    }
    let status = tag_text(text, "status");
    let event = if status.is_none() {
        tag_text(text, "event")
    } else {
        None
    };
    let tool_use_id = if event.is_none() {
        tag_text(text, "tool-use-id").filter(|s| !s.is_empty() && s.len() <= 256)
    } else {
        None
    };
    let result = tag_text(text, "result")
        .or(event)
        .filter(|s| !s.is_empty())
        .map(|s| truncate_chars(&s, NOTICE_RESULT_MAX_CHARS));
    let parse_count = |name: &str| -> Option<u64> {
        let raw = tag_text(text, name)?;
        if (1..=12).contains(&raw.len()) && raw.bytes().all(|b| b.is_ascii_digit()) {
            raw.parse::<u64>().ok()
        } else {
            None
        }
    };
    let tool_count = parse_count("tool_uses").and_then(|v| u32::try_from(v).ok());
    let duration_ms = parse_count("duration_ms");
    let tone = match status.as_deref() {
        Some("completed") => NoticeTone::Done,
        Some("failed") => NoticeTone::Failed,
        _ => NoticeTone::Stopped,
    };
    let summary = tag_text(text, "summary")
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Background task finished".to_owned());
    Some(NoticeEntry {
        id: String::new(),
        text: summary,
        tone: tone as i32,
        mid_turn: None,
        tool_use_id,
        result,
        tool_count,
        has_duration_ms: duration_ms.is_some(),
        duration_ms: duration_ms.unwrap_or(0),
        at: None,
    })
}

pub(crate) fn parse_injected_user_text(
    id: String,
    text: &str,
    at: Option<String>,
) -> Option<ConversationEntry> {
    if let Some(mut notice) = parse_task_notice(text) {
        notice.id = id;
        notice.at = at;
        return Some(ConversationEntry {
            kind: Some(conversation_entry::Kind::Notice(notice)),
        });
    }
    let trimmed = text.trim();
    if trimmed.starts_with("[Request interrupted by user")
        && trimmed.ends_with(']')
        && !trimmed[1..trimmed.len() - 1].contains(']')
    {
        return Some(ConversationEntry {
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
                at,
            })),
        });
    }
    if trimmed.starts_with("<command-name>")
        || trimmed.starts_with("<command-message>")
        || trimmed.starts_with("<command-args>")
    {
        let name = tag_text(trimmed, "command-name").unwrap_or_default();
        let slash_name = if name.starts_with('/') {
            name
        } else {
            format!("/{name}")
        };
        let args = tag_text(trimmed, "command-args").filter(|s| !s.is_empty());
        let cmd_text = match args {
            Some(a) => format!("{slash_name} {a}"),
            None => slash_name,
        };
        return Some(ConversationEntry {
            kind: Some(conversation_entry::Kind::Command(CommandEntry {
                id,
                text: cmd_text,
                at,
            })),
        });
    }
    if trimmed.starts_with("<bash-input>") {
        let input = tag_text(trimmed, "bash-input").unwrap_or_default();
        return Some(ConversationEntry {
            kind: Some(conversation_entry::Kind::Command(CommandEntry {
                id,
                text: format!("!{input}"),
                at,
            })),
        });
    }
    if trimmed.starts_with("<local-command-stdout>")
        || trimmed.starts_with("<bash-stdout>")
        || trimmed.starts_with("<bash-stderr>")
    {
        let output = tag_text(trimmed, "local-command-stdout")
            .filter(|s| !s.is_empty())
            .or_else(|| tag_text(trimmed, "bash-stdout").filter(|s| !s.is_empty()))
            .or_else(|| tag_text(trimmed, "bash-stderr").filter(|s| !s.is_empty()))
            .unwrap_or_default();
        return Some(ConversationEntry {
            kind: Some(conversation_entry::Kind::CommandOutput(
                CommandOutputEntry {
                    id,
                    text: output,
                    at,
                },
            )),
        });
    }
    None
}

pub(crate) fn parse_queued_attachment(
    attachment: Option<&Value>,
    uuid: Option<&str>,
    is_sidechain: bool,
    at: Option<String>,
) -> TranscriptLineResult {
    let Some(uuid) = uuid.filter(|s| !s.is_empty()) else {
        return TranscriptLineResult::Ignored;
    };
    if is_sidechain {
        return TranscriptLineResult::Ignored;
    }
    let Some(obj) = attachment.and_then(Value::as_object) else {
        return TranscriptLineResult::Ignored;
    };
    if obj.get("type").and_then(Value::as_str) != Some("queued_command") {
        return TranscriptLineResult::Ignored;
    }
    let Some(prompt_val) = obj.get("prompt") else {
        return TranscriptLineResult::Ignored;
    };
    if !matches!(prompt_val, Value::String(_) | Value::Array(_)) {
        return TranscriptLineResult::Ignored;
    }
    let text = text_of_content(Some(prompt_val));
    if let Some(mut notice) = parse_task_notice(&text) {
        notice.id = uuid.to_owned();
        notice.mid_turn = Some(true);
        notice.at = at;
        return TranscriptLineResult::Entries {
            entries: vec![ConversationEntry {
                kind: Some(conversation_entry::Kind::Notice(notice)),
            }],
            branch: None,
        };
    }
    let origin_kind = obj
        .get("origin")
        .and_then(Value::as_object)
        .and_then(|o| o.get("kind"))
        .and_then(Value::as_str);
    if origin_kind != Some("human") || text.is_empty() {
        return TranscriptLineResult::Ignored;
    }
    TranscriptLineResult::Entries {
        entries: vec![ConversationEntry {
            kind: Some(conversation_entry::Kind::Message(MessageEntry {
                id: uuid.to_owned(),
                kind: MessageKind::User as i32,
                text,
                at,
                usage: None,
                continues: false,
                ask: None,
            })),
        }],
        branch: None,
    }
}

pub(crate) fn cut_output(text: &str) -> (String, u32) {
    if text.is_empty() {
        return (String::new(), 0);
    }
    let trimmed = text.strip_suffix('\n').unwrap_or(text);
    let lines: Vec<&str> = trimmed.split('\n').collect();
    let line_count = lines.len() as u32;
    let joined = lines
        .iter()
        .take(TOOL_OUTPUT_MAX_LINES)
        .copied()
        .collect::<Vec<_>>()
        .join("\n");
    (truncate_chars(&joined, TOOL_OUTPUT_MAX_CHARS), line_count)
}

pub(crate) fn kept_hunks(all: Vec<ToolHunk>) -> (Vec<ToolHunk>, u32, u32) {
    let mut added = 0u32;
    let mut removed = 0u32;
    let mut budget = TOOL_OUTPUT_MAX_LINES;
    let mut hunks = Vec::new();
    for hunk in all {
        for line in &hunk.lines {
            if line.starts_with('+') {
                added = added.saturating_add(1);
            } else if line.starts_with('-') {
                removed = removed.saturating_add(1);
            }
        }
        if budget > 0 {
            let lines: Vec<String> = hunk
                .lines
                .into_iter()
                .take(budget)
                .map(|l| truncate_chars(&l, TOOL_OUTPUT_MAX_CHARS))
                .collect();
            budget = budget.saturating_sub(lines.len());
            hunks.push(ToolHunk {
                old_start: hunk.old_start,
                new_start: hunk.new_start,
                lines,
            });
        }
    }
    (hunks, added, removed)
}

pub(crate) fn first_string_value(input: &Map<String, Value>) -> Option<&str> {
    input.values().find_map(Value::as_str)
}

pub(crate) fn input_lines(input: &Map<String, Value>) -> Vec<ToolInputPair> {
    input
        .iter()
        .take(INPUT_MAX_KEYS)
        .map(|(k, v)| {
            let raw = match v {
                Value::String(s) => s.clone(),
                other => serde_json::to_string(other).unwrap_or_default(),
            };
            ToolInputPair {
                key: truncate_chars(k, 256),
                value: truncate_chars(&raw, INPUT_VALUE_MAX_CHARS),
            }
        })
        .collect()
}

pub(crate) fn tool_kind_for_name(name: &str) -> ToolKind {
    match name {
        "Bash" => ToolKind::Command,
        "Read" | "NotebookRead" => ToolKind::File,
        "Edit" | "MultiEdit" | "Write" | "NotebookEdit" => ToolKind::Edit,
        "Grep" | "Glob" | "WebSearch" => ToolKind::Search,
        "Agent" | "Task" => ToolKind::Agent,
        _ => ToolKind::Other,
    }
}

pub(crate) fn subject_key_for_name(name: &str) -> Option<&'static str> {
    match name {
        "Bash" => Some("command"),
        "Read" | "Edit" | "MultiEdit" | "Write" => Some("file_path"),
        "NotebookRead" | "NotebookEdit" => Some("notebook_path"),
        "Grep" | "Glob" => Some("pattern"),
        "WebSearch" => Some("query"),
        "Agent" | "Task" | "Monitor" => Some("description"),
        _ => None,
    }
}

/// Parses one question item shared by Claude `AskUserQuestion` and Codex `request_user_input`.
pub(crate) fn parse_ask_question(obj: &Map<String, Value>) -> Option<AskQuestion> {
    let question = obj.get("question")?.as_str()?;
    let header = obj
        .get("header")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(|s| truncate_chars(s, 256));
    let mut options = Vec::new();
    if let Some(options_arr) = obj.get("options").and_then(Value::as_array) {
        for opt in options_arr.iter().take(16) {
            let opt_obj = opt.as_object()?;
            let label = opt_obj.get("label")?.as_str()?;
            let description = opt_obj
                .get("description")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(|s| truncate_chars(s, 4096));
            options.push(AskOption {
                label: truncate_chars(label, 512),
                description,
                keys: Vec::new(),
            });
        }
    }
    let multiple = obj
        .get("multiSelect")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    Some(AskQuestion {
        header,
        question: truncate_chars(question, 4096),
        options,
        multiple,
    })
}

pub(crate) fn parse_ask_input(input: &Map<String, Value>) -> Option<ConversationAsk> {
    let questions_arr = input.get("questions")?.as_array()?;
    let mut shown = Vec::new();
    for raw in questions_arr.iter().take(ASK_MAX_QUESTIONS) {
        let obj = raw.as_object()?;
        // Claude's AskUserQuestion requires an options array on each question.
        obj.get("options").and_then(Value::as_array)?;
        shown.push(parse_ask_question(obj)?);
    }
    let first = shown.first()?.clone();
    if shown.len() == 1 && !first.multiple {
        return Some(ConversationAsk {
            header: first.header,
            question: first.question,
            options: first.options,
            several: false,
            questions: Vec::new(),
            start: Vec::new(),
            next: Vec::new(),
            submit: Vec::new(),
        });
    }
    let submit = if shown.len() == 1 {
        vec!["enter".to_owned()]
    } else {
        vec!["1".to_owned()]
    };
    Some(ConversationAsk {
        header: first.header,
        question: first.question,
        options: first.options,
        several: true,
        questions: shown,
        start: Vec::new(),
        next: vec!["tab".to_owned()],
        submit,
    })
}

pub(crate) fn parse_plan_status(s: &str) -> Option<PlanTaskStatus> {
    match s {
        "pending" => Some(PlanTaskStatus::Pending),
        "in_progress" => Some(PlanTaskStatus::InProgress),
        "completed" => Some(PlanTaskStatus::Completed),
        _ => None,
    }
}

pub(crate) fn parse_claude_todo_plan(
    id: String,
    input: &Map<String, Value>,
    at: Option<String>,
) -> Option<ConversationEntry> {
    let todos = input.get("todos")?.as_array()?;
    let mut tasks = Vec::new();
    for (index, item) in todos.iter().take(PLAN_MAX_TASKS).enumerate() {
        let obj = item.as_object()?;
        let content = obj.get("content")?.as_str()?;
        let status = parse_plan_status(obj.get("status")?.as_str()?)?;
        let active = obj
            .get("activeForm")
            .and_then(Value::as_str)
            .map(|s| truncate_chars(s, PLAN_TASK_MAX_CHARS));
        tasks.push(PlanTask {
            key: (index + 1).to_string(),
            text: Some(truncate_chars(content, PLAN_TASK_MAX_CHARS)),
            active,
            status: status as i32,
        });
    }
    Some(ConversationEntry {
        kind: Some(conversation_entry::Kind::Plan(PlanEntry {
            id,
            replace: true,
            tasks,
            at,
        })),
    })
}

pub(crate) fn parse_claude_plan_result(
    id: String,
    content: &str,
    tool_use_result: Option<&Value>,
    at: Option<String>,
) -> Option<ConversationEntry> {
    let obj = tool_use_result?.as_object()?;
    if let Some(task) = obj.get("task").and_then(Value::as_object)
        && let (Some(key), Some(subject)) = (
            task.get("id")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty() && s.len() <= 64),
            task.get("subject").and_then(Value::as_str),
        )
        && content.starts_with(&format!("Task #{key} created"))
    {
        return Some(ConversationEntry {
            kind: Some(conversation_entry::Kind::Plan(PlanEntry {
                id,
                replace: false,
                tasks: vec![PlanTask {
                    key: key.to_owned(),
                    text: Some(truncate_chars(subject, PLAN_TASK_MAX_CHARS)),
                    active: None,
                    status: PlanTaskStatus::Pending as i32,
                }],
                at,
            })),
        });
    }
    if obj.get("success").and_then(Value::as_bool) == Some(true)
        && let Some(key) = obj
            .get("taskId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty() && s.len() <= 64)
        && let Some(to) = obj
            .get("statusChange")
            .and_then(Value::as_object)
            .and_then(|s| s.get("to"))
            .and_then(Value::as_str)
            .and_then(parse_plan_status)
        && content.starts_with(&format!("Updated task #{key}"))
    {
        return Some(ConversationEntry {
            kind: Some(conversation_entry::Kind::Plan(PlanEntry {
                id,
                replace: false,
                tasks: vec![PlanTask {
                    key: key.to_owned(),
                    text: None,
                    active: None,
                    status: to as i32,
                }],
                at,
            })),
        });
    }
    None
}

pub(crate) fn to_nested_entry(entry: ConversationEntry, parent: &str) -> Option<ConversationEntry> {
    match entry.kind? {
        conversation_entry::Kind::ToolCall(mut call) => {
            call.usage = None;
            call.parent = Some(parent.to_owned());
            Some(ConversationEntry {
                kind: Some(conversation_entry::Kind::ToolCall(call)),
            })
        }
        conversation_entry::Kind::ToolResult(mut res) => {
            res.hunks.clear();
            res.has_hunks = false;
            let non_empty: Vec<&str> = res
                .text
                .split('\n')
                .filter(|l| !l.trim().is_empty())
                .collect();
            let chosen = if res.status == ToolResultStatus::Failed as i32 {
                non_empty.first().copied().unwrap_or("")
            } else {
                non_empty.last().copied().unwrap_or("")
            };
            res.text = truncate_chars(chosen.trim(), NESTED_LINE_MAX_CHARS);
            res.parent = Some(parent.to_owned());
            Some(ConversationEntry {
                kind: Some(conversation_entry::Kind::ToolResult(res)),
            })
        }
        _ => None,
    }
}

/// Parses one Claude Code JSONL transcript line.
/// When `parent` is `Some(tool_use_id)`, parses a subagent sidechain transcript line.
pub fn parse_claude_line(line: &str, parent: Option<&str>) -> TranscriptLineResult {
    let Ok(Value::Object(record)) = serde_json::from_str::<Value>(line) else {
        return TranscriptLineResult::Malformed;
    };
    let Some(rec_type) = record.get("type").and_then(Value::as_str) else {
        return TranscriptLineResult::Malformed;
    };
    let uuid = record
        .get("uuid")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    let parent_uuid = record
        .get("parentUuid")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    let is_sidechain = record
        .get("isSidechain")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let is_meta = record
        .get("isMeta")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let is_compact_summary = record
        .get("isCompactSummary")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let at = record
        .get("timestamp")
        .and_then(Value::as_str)
        .filter(|s| s.len() <= 64)
        .map(ToOwned::to_owned);
    let cwd = record.get("cwd").and_then(Value::as_str);

    if rec_type == "attachment" {
        return if parent.is_some() {
            TranscriptLineResult::Ignored
        } else {
            parse_queued_attachment(record.get("attachment"), uuid, is_sidechain, at)
        };
    }
    if IGNORED_CLAUDE_TYPES.contains(&rec_type) {
        return TranscriptLineResult::Ignored;
    }
    if rec_type != "user" && rec_type != "assistant" {
        return TranscriptLineResult::Unknown;
    }
    if (is_sidechain && parent.is_none()) || is_meta {
        return TranscriptLineResult::Ignored;
    }
    let Some(uuid) = uuid else {
        return TranscriptLineResult::Ignored;
    };

    let message = record.get("message").and_then(Value::as_object);
    let content = message.and_then(|m| m.get("content"));
    let tool_use_result = record.get("toolUseResult");

    let synthetic_text_block: Vec<Value>;
    let blocks: &[Value] = match content {
        Some(Value::String(s)) => {
            synthetic_text_block = vec![serde_json::json!({ "type": "text", "text": s })];
            &synthetic_text_block
        }
        Some(Value::Array(arr)) => arr.as_slice(),
        _ => &[],
    };

    let text_kind = if is_compact_summary {
        MessageKind::Compaction
    } else if rec_type == "user" {
        MessageKind::User
    } else {
        MessageKind::Assistant
    };

    let mut entries: Vec<ConversationEntry> = Vec::new();
    let mut text_parts: Vec<&str> = Vec::new();
    let mut text_index = 0usize;

    let flush_text =
        |entries: &mut Vec<ConversationEntry>, text_parts: &mut Vec<&str>, text_index: usize| {
            if text_parts.is_empty() {
                return;
            }
            let joined = text_parts.join("\n\n");
            text_parts.clear();
            let id = if entries.is_empty() {
                uuid.to_owned()
            } else {
                format!("{uuid}:{text_index}")
            };
            if text_kind == MessageKind::User
                && let Some(injected) = parse_injected_user_text(id.clone(), &joined, at.clone())
            {
                entries.push(injected);
                return;
            }
            if !joined.is_empty() {
                entries.push(ConversationEntry {
                    kind: Some(conversation_entry::Kind::Message(MessageEntry {
                        id,
                        kind: text_kind as i32,
                        text: joined,
                        at: at.clone(),
                        usage: None,
                        continues: false,
                        ask: None,
                    })),
                });
            }
        };

    for (index, raw_block) in blocks.iter().enumerate() {
        let Some(block) = raw_block.as_object() else {
            continue;
        };
        let Some(block_type) = block.get("type").and_then(Value::as_str) else {
            continue;
        };
        if block_type == "text" {
            if text_parts.is_empty() {
                text_index = index;
            }
            if let Some(t) = block
                .get("text")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                text_parts.push(t);
            }
            continue;
        }
        flush_text(&mut entries, &mut text_parts, text_index);
        let id = if entries.is_empty() {
            uuid.to_owned()
        } else {
            format!("{uuid}:{index}")
        };
        if rec_type == "assistant" && block_type == "thinking" {
            let thinking = block
                .get("thinking")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_owned();
            entries.push(ConversationEntry {
                kind: Some(conversation_entry::Kind::Thinking(ThinkingEntry {
                    id,
                    text: thinking,
                    at: at.clone(),
                    usage: None,
                    continues: false,
                })),
            });
        } else if rec_type == "assistant"
            && block_type == "tool_use"
            && let (Some(tu_id), Some(name)) = (
                block
                    .get("id")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty() && s.len() <= 256),
                block.get("name").and_then(Value::as_str),
            )
        {
            let empty_map = Map::new();
            let input_map = block
                .get("input")
                .and_then(Value::as_object)
                .unwrap_or(&empty_map);
            if name == "TodoWrite" {
                if let Some(plan) = parse_claude_todo_plan(id, input_map, at.clone()) {
                    entries.push(plan);
                }
            } else if !CLAUDE_PLAN_TOOLS.contains(&name) {
                entries.push(build_tool_call_entry(
                    id,
                    tu_id.to_owned(),
                    name,
                    input_map,
                    at.clone(),
                    cwd,
                ));
            }
        } else if rec_type == "user"
            && block_type == "tool_result"
            && let Some(tu_id) = block
                .get("tool_use_id")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty() && s.len() <= 256)
        {
            let content_str = text_of_content(block.get("content"));
            let is_error = block
                .get("is_error")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            if let Some(plan) =
                parse_claude_plan_result(id.clone(), &content_str, tool_use_result, at.clone())
            {
                entries.push(plan);
            } else {
                entries.push(build_tool_result_entry(
                    id,
                    tu_id.to_owned(),
                    &content_str,
                    is_error,
                    tool_use_result,
                    at.clone(),
                ));
            }
        }
    }
    flush_text(&mut entries, &mut text_parts, text_index);

    // Attach output token usage for assistant records carrying `message.id` and `usage.output_tokens`.
    if rec_type == "assistant"
        && let Some(msg) = message
        && let (Some(msg_id), Some(output_tokens)) = (
            msg.get("id")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty() && s.len() <= 256),
            msg.get("usage")
                .and_then(Value::as_object)
                .and_then(|u| u.get("output_tokens"))
                .and_then(Value::as_u64)
                .and_then(|v| u32::try_from(v).ok()),
        )
    {
        let usage = ConversationUsage {
            message: msg_id.to_owned(),
            output: output_tokens,
        };
        for entry in &mut entries {
            match entry.kind.as_mut() {
                Some(conversation_entry::Kind::Message(m))
                    if m.kind == MessageKind::Assistant as i32 =>
                {
                    m.usage = Some(usage.clone());
                }
                Some(conversation_entry::Kind::Thinking(t)) => {
                    t.usage = Some(usage.clone());
                }
                Some(conversation_entry::Kind::ToolCall(c)) => {
                    c.usage = Some(usage.clone());
                }
                _ => {}
            }
        }
    }

    let shown: Vec<ConversationEntry> = if let Some(parent_id) = parent {
        entries
            .into_iter()
            .filter_map(|e| to_nested_entry(e, parent_id))
            .collect()
    } else {
        entries
    };

    if shown.is_empty() {
        return TranscriptLineResult::Ignored;
    }

    let branch = if parent.is_none()
        && let Some(p_uuid) = parent_uuid
        && matches!(
            shown.first().and_then(|e| e.kind.as_ref()),
            Some(conversation_entry::Kind::Message(m)) if m.kind == MessageKind::User as i32
        ) {
        Some(p_uuid.to_owned())
    } else {
        None
    };

    TranscriptLineResult::Entries {
        entries: shown,
        branch,
    }
}

/// Extracts Claude Code's next-message suggestion from its terminal screen text (decision 0127).
pub fn claude_suggestion(screen: &str) -> Option<String> {
    let lines: Vec<&str> = screen.split('\n').collect();
    let is_rule = |line: &str| {
        let trimmed = line.trim();
        trimmed.chars().count() >= 8 && trimmed.chars().all(|c| c == '─')
    };
    let row = lines
        .iter()
        .rposition(|line| line.trim_start().starts_with('❯'))?;
    if row < 1 || row + 1 >= lines.len() {
        return None;
    }
    if !is_rule(lines[row - 1]) || !is_rule(lines[row + 1]) {
        return None;
    }
    let after_prompt = lines[row].trim_start().strip_prefix('❯')?.trim();
    if after_prompt.is_empty() {
        return None;
    }
    if after_prompt.starts_with("Try \"") && after_prompt.ends_with('"') {
        return None;
    }
    Some(truncate_chars(
        after_prompt,
        CONVERSATIONS_MAX_SUGGESTION_CHARS,
    ))
}
