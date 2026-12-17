use super::discovery::{DECLINE_TEXT, NETWORK_PREFIX};
use super::*;

pub(crate) fn cut_ellipsis(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        text.to_owned()
    } else {
        let mut s: String = text.chars().take(max.saturating_sub(1)).collect();
        s.push('\u{2026}');
        s
    }
}

/// Parses Codex's Plan-mode `request_user_input` `response_item` calls and outputs (decision 0141).
pub(crate) fn codex_question_record(
    payload: Option<&Value>,
    at: Option<String>,
    asking: &mut HashSet<String>,
) -> TranscriptLineResult {
    let Some(obj) = payload.and_then(Value::as_object) else {
        return TranscriptLineResult::Ignored;
    };
    let Some(kind) = obj.get("type").and_then(Value::as_str) else {
        return TranscriptLineResult::Ignored;
    };
    if kind == "function_call_output" {
        let Some(call_id) = obj
            .get("call_id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty() && s.len() <= 256)
        else {
            return TranscriptLineResult::Ignored;
        };
        if !asking.remove(call_id) {
            return TranscriptLineResult::Ignored;
        }
        return TranscriptLineResult::Entries {
            entries: vec![ConversationEntry {
                kind: Some(conversation_entry::Kind::ToolResult(ToolResultEntry {
                    id: format!("{call_id}:output"),
                    tool_use_id: call_id.to_owned(),
                    status: ToolResultStatus::Done as i32,
                    text: String::new(),
                    line_count: 0,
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
            }],
            branch: None,
        };
    }
    if kind != "function_call"
        || obj.get("name").and_then(Value::as_str) != Some("request_user_input")
    {
        return TranscriptLineResult::Ignored;
    }
    let Some(call_id) = obj
        .get("call_id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && s.len() <= 256)
    else {
        return TranscriptLineResult::Ignored;
    };
    let Some(raw_args) = obj
        .get("arguments")
        .and_then(Value::as_str)
        .filter(|s| s.len() <= 256 * 1024)
    else {
        return TranscriptLineResult::Ignored;
    };
    let Ok(Value::Object(args_obj)) = serde_json::from_str::<Value>(raw_args) else {
        return TranscriptLineResult::Malformed;
    };
    let Some(raw_questions) = args_obj
        .get("questions")
        .and_then(Value::as_array)
        .filter(|arr| !arr.is_empty())
    else {
        return TranscriptLineResult::Malformed;
    };
    let mut questions = Vec::new();
    for raw_q in raw_questions.iter().take(ASK_MAX_QUESTIONS) {
        let Some(q_obj) = raw_q.as_object() else {
            return TranscriptLineResult::Malformed;
        };
        let Some(parsed) = parse_ask_question(q_obj) else {
            return TranscriptLineResult::Malformed;
        };
        questions.push(parsed);
    }
    let Some(first) = questions.first().cloned() else {
        return TranscriptLineResult::Malformed;
    };
    asking.insert(call_id.to_owned());
    let several = questions.len() > 1;
    let ask = ConversationAsk {
        header: first.header,
        question: first.question.clone(),
        options: first.options,
        several,
        questions: if several { questions } else { Vec::new() },
        start: Vec::new(),
        next: Vec::new(),
        submit: Vec::new(),
    };
    TranscriptLineResult::Entries {
        entries: vec![ConversationEntry {
            kind: Some(conversation_entry::Kind::ToolCall(ToolCallEntry {
                id: call_id.to_owned(),
                tool_use_id: call_id.to_owned(),
                tool: ToolKind::Other as i32,
                name: "request_user_input".to_owned(),
                text: truncate_chars(&first.question, TOOL_OUTPUT_MAX_CHARS),
                scope: None,
                file: None,
                input: Vec::new(),
                has_input: false,
                description: None,
                agent_type: None,
                ask: Some(ask),
                parent: None,
                at,
                usage: None,
            })),
        }],
        branch: None,
    }
}

/// Parses Codex async `AgentMessage.questions` into `ConversationAsk` with `shift+left` keys (decision 0131).
pub(crate) fn parse_codex_async_questions(raw: Option<&Value>) -> Option<ConversationAsk> {
    let arr = raw?.as_array()?;
    let first = arr.first()?.as_object()?;
    let title = first.get("title")?.as_str()?;
    if title.trim().is_empty() {
        return None;
    }
    let raw_options: Vec<&str> = first
        .get("options")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .take(16)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let several = arr.len() > 1 || raw_options.len() > 9;
    let options = raw_options
        .into_iter()
        .enumerate()
        .map(|(index, label)| AskOption {
            label: truncate_chars(label, 512),
            description: None,
            keys: if several {
                Vec::new()
            } else {
                vec!["shift+left".to_owned(), (index + 1).to_string()]
            },
        })
        .collect();
    Some(ConversationAsk {
        header: None,
        question: truncate_chars(title, 4096),
        options,
        several,
        questions: Vec::new(),
        start: Vec::new(),
        next: Vec::new(),
        submit: Vec::new(),
    })
}

/// Unwraps Codex's `<send_user_message_question_reply>` JSON array into plain lines (decision 0131).
pub(crate) fn unwrap_question_reply(text: &str) -> Option<String> {
    let trimmed = text.trim();
    let inner = trimmed
        .strip_prefix("<send_user_message_question_reply>")?
        .strip_suffix("</send_user_message_question_reply>")?;
    let arr = serde_json::from_str::<Value>(inner)
        .ok()?
        .as_array()?
        .clone();
    if arr.is_empty() {
        return None;
    }
    let mut answers = Vec::with_capacity(arr.len());
    for item in &arr {
        let answer = item.as_object()?.get("answer")?.as_str()?;
        answers.push(answer);
    }
    Some(answers.join("\n"))
}

pub(crate) fn parse_mcp_tool_name(tool: &str) -> Option<(&str, &str)> {
    let rest = tool.strip_prefix("mcp__")?;
    let sep = rest.find("__")?;
    let server = &rest[..sep];
    let name = &rest[sep + 2..];
    (!server.is_empty() && !name.is_empty()).then_some((server, name))
}

/// Extracts touched files from Codex's `*** Begin Patch` text (decision 0141).
pub fn codex_patch_files(patch: &str, cwd: Option<&str>) -> Vec<PermissionFile> {
    let shown = |path: &str| -> String {
        let rel = if let Some(c) = cwd
            && let Some(rest) = path.strip_prefix(c).and_then(|r| r.strip_prefix('/'))
        {
            rest
        } else {
            path
        };
        cut_ellipsis(rel, 4096)
    };
    let mut files: Vec<PermissionFile> = Vec::new();
    let mut budget = TOOL_OUTPUT_MAX_LINES;
    for line in patch.split('\n') {
        if let Some(rest) = line.strip_prefix("*** Add File: ") {
            files.push(PermissionFile {
                path: shown(rest.trim()),
                change: PermissionFileChange::Add as i32,
                move_to: None,
                lines: Vec::new(),
            });
            continue;
        }
        if let Some(rest) = line.strip_prefix("*** Delete File: ") {
            files.push(PermissionFile {
                path: shown(rest.trim()),
                change: PermissionFileChange::Delete as i32,
                move_to: None,
                lines: Vec::new(),
            });
            continue;
        }
        if let Some(rest) = line.strip_prefix("*** Update File: ") {
            files.push(PermissionFile {
                path: shown(rest.trim()),
                change: PermissionFileChange::Update as i32,
                move_to: None,
                lines: Vec::new(),
            });
            continue;
        }
        let Some(file) = files.last_mut() else {
            continue;
        };
        if let Some(rest) = line.strip_prefix("*** Move to: ") {
            let trimmed = rest.trim();
            if !trimmed.is_empty() {
                file.move_to = Some(shown(trimmed));
            }
        } else if budget > 0 && (line.starts_with(['+', '-', ' ']) || line.starts_with("@@")) {
            file.lines.push(truncate_chars(line, TOOL_OUTPUT_MAX_CHARS));
            budget -= 1;
        }
    }
    files.truncate(PERMISSION_MAX_FILES);
    files
}

/// Converts a Codex PermissionRequest hook JSON report into a `PermissionEntry`.
pub fn codex_permission_entry(
    json: &Value,
    session_id: &str,
    at_ms: i64,
) -> Option<ConversationEntry> {
    let obj = json.as_object()?;
    if obj.get("hook_event_name").and_then(Value::as_str) != Some("PermissionRequest") {
        return None;
    }
    if obj.get("session_id").and_then(Value::as_str) != Some(session_id) {
        return None;
    }
    let tool = obj.get("tool_name").and_then(Value::as_str)?;
    if tool.len() > 256 {
        return None;
    }
    let cwd = match obj.get("cwd") {
        None => None,
        Some(Value::String(s)) if s.len() <= 4096 => Some(s.as_str()),
        Some(_) => return None,
    };
    let id = format!("codex-permission-{at_ms}");
    let at = Some(format_rfc3339_millis(UnixMs(at_ms)));

    if tool == "apply_patch" {
        let patch = obj
            .get("tool_input")
            .and_then(Value::as_object)
            .and_then(|m| m.get("command"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())?;
        let files = codex_patch_files(patch, cwd);
        if files.is_empty() {
            return None;
        }
        return Some(ConversationEntry {
            kind: Some(conversation_entry::Kind::Permission(PermissionEntry {
                id: id.clone(),
                tool_use_id: id,
                question: "Would you like to make the following edits?".to_owned(),
                options: vec![
                    PermissionOption {
                        key: "1".to_owned(),
                        text: "Yes, proceed".to_owned(),
                    },
                    PermissionOption {
                        key: "2".to_owned(),
                        text: "Yes, and don't ask again for these files".to_owned(),
                    },
                    PermissionOption {
                        key: "3".to_owned(),
                        text: DECLINE_TEXT.to_owned(),
                    },
                ],
                escape: None,
                command: None,
                hunks: Vec::new(),
                has_hunks: false,
                added: None,
                removed: None,
                at,
                files,
                has_files: true,
            })),
        });
    }

    if let Some((server, mcp_tool)) = parse_mcp_tool_name(tool) {
        return Some(ConversationEntry {
            kind: Some(conversation_entry::Kind::Permission(PermissionEntry {
                id: id.clone(),
                tool_use_id: id,
                question: cut_ellipsis(&format!("Allow {server} to run {mcp_tool}?"), 1024),
                options: vec![PermissionOption {
                    key: "1".to_owned(),
                    text: "Allow".to_owned(),
                }],
                escape: Some("Cancel".to_owned()),
                command: None,
                hunks: Vec::new(),
                has_hunks: false,
                added: None,
                removed: None,
                at,
                files: Vec::new(),
                has_files: false,
            })),
        });
    }

    if tool != "Bash" {
        return None;
    }
    let tool_input = obj.get("tool_input")?.as_object()?;
    let command = tool_input
        .get("command")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())?;
    let description = tool_input.get("description").and_then(Value::as_str);
    let network = description.and_then(|d| d.strip_prefix(NETWORK_PREFIX));
    let question = if let Some(target) = network {
        format!("Allow network access to {target}?")
    } else {
        description
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Run this command?")
            .to_owned()
    };
    let options = if network.is_some() {
        vec![
            PermissionOption {
                key: "1".to_owned(),
                text: "Yes, just this once".to_owned(),
            },
            PermissionOption {
                key: "2".to_owned(),
                text: "Yes, and allow this host for this conversation".to_owned(),
            },
            PermissionOption {
                key: "3".to_owned(),
                text: "Yes, and allow this host in the future".to_owned(),
            },
        ]
    } else {
        vec![PermissionOption {
            key: "1".to_owned(),
            text: "Yes, proceed".to_owned(),
        }]
    };
    Some(ConversationEntry {
        kind: Some(conversation_entry::Kind::Permission(PermissionEntry {
            id: id.clone(),
            tool_use_id: id,
            question: cut_ellipsis(&question, 1024),
            options,
            escape: Some(DECLINE_TEXT.to_owned()),
            command: Some(cut_ellipsis(command, 4096)),
            hunks: Vec::new(),
            has_hunks: false,
            added: None,
            removed: None,
            at,
            files: Vec::new(),
            has_files: false,
        })),
    })
}

pub fn read_codex_permission(path: &Path, session_id: &str) -> Option<(ConversationEntry, i64)> {
    let raw = fs::read_to_string(path).ok()?;
    let meta = fs::metadata(path).ok()?;
    let mtime_ms = meta
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_millis() as i64;
    let json: Value = serde_json::from_str(&raw).ok()?;
    let entry = codex_permission_entry(&json, session_id, mtime_ms)?;
    Some((entry, mtime_ms))
}
