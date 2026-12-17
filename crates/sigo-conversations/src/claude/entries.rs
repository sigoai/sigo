use super::parse::*;
use super::*;

pub(crate) fn build_tool_call_entry(
    id: String,
    tool_use_id: String,
    name: &str,
    input: &Map<String, Value>,
    at: Option<String>,
    cwd: Option<&str>,
) -> ConversationEntry {
    let tool = tool_kind_for_name(name);
    let subject = subject_key_for_name(name)
        .and_then(|k| input.get(k))
        .and_then(Value::as_str)
        .or_else(|| {
            if subject_key_for_name(name).is_none() {
                first_string_value(input)
            } else {
                None
            }
        });
    let rel = |value: &str| -> String {
        if let Some(c) = cwd
            && let Some(rest) = value.strip_prefix(c).and_then(|r| r.strip_prefix('/'))
        {
            return rest.to_owned();
        }
        value.to_owned()
    };
    let use_relative = matches!(tool, ToolKind::File | ToolKind::Edit) || name == "Glob";
    let text = subject
        .map(|s| {
            let shown = if use_relative { rel(s) } else { s.to_owned() };
            truncate_chars(&shown, TOOL_OUTPUT_MAX_CHARS)
        })
        .unwrap_or_default();
    let scope = if tool == ToolKind::Search {
        input
            .get("path")
            .and_then(Value::as_str)
            .map(|s| truncate_chars(&rel(s), 4096))
    } else {
        None
    };
    let file = if matches!(tool, ToolKind::File | ToolKind::Edit) {
        subject
            .filter(|s| s.starts_with('/') && s.len() <= 4096)
            .map(ToOwned::to_owned)
    } else {
        None
    };
    let (input_pairs, has_input) = if tool == ToolKind::Other {
        (input_lines(input), true)
    } else {
        (Vec::new(), false)
    };
    let description = if tool == ToolKind::Command {
        input
            .get("description")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(|s| truncate_chars(s, 256))
    } else {
        None
    };
    let agent_type = if tool == ToolKind::Agent {
        input
            .get("subagent_type")
            .and_then(Value::as_str)
            .map(|s| truncate_chars(s, 256))
    } else {
        None
    };
    let ask = if name == "AskUserQuestion" {
        parse_ask_input(input)
    } else {
        None
    };

    ConversationEntry {
        kind: Some(conversation_entry::Kind::ToolCall(ToolCallEntry {
            id,
            tool_use_id,
            tool: tool as i32,
            name: truncate_chars(name, 256),
            text,
            scope,
            file,
            input: input_pairs,
            has_input,
            description,
            agent_type,
            ask,
            parent: None,
            at,
            usage: None,
        })),
    }
}

pub(crate) fn build_tool_result_entry(
    id: String,
    tool_use_id: String,
    content: &str,
    is_error: bool,
    tool_use_result: Option<&Value>,
    at: Option<String>,
) -> ConversationEntry {
    let result_obj = tool_use_result.and_then(Value::as_object);
    let interrupted = result_obj
        .and_then(|o| o.get("interrupted"))
        .and_then(Value::as_bool)
        == Some(true)
        || INTERRUPTED_PREFIXES.iter().any(|p| content.starts_with(p));
    let status = if interrupted {
        ToolResultStatus::Interrupted
    } else if is_error {
        ToolResultStatus::Failed
    } else {
        ToolResultStatus::Done
    };

    let make = |text: String, line_count: u32| ToolResultEntry {
        id: id.clone(),
        tool_use_id: tool_use_id.clone(),
        status: status as i32,
        text,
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
        at: at.clone(),
    };

    // 1. Structured file read result.
    if !is_error
        && let Some(file) = result_obj
            .and_then(|o| o.get("file"))
            .and_then(Value::as_object)
        && let (Some(file_content), Some(start_line), Some(total_lines)) = (
            file.get("content").and_then(Value::as_str),
            file.get("startLine")
                .and_then(Value::as_u64)
                .filter(|&v| v >= 1)
                .and_then(|v| u32::try_from(v).ok()),
            file.get("totalLines")
                .and_then(Value::as_u64)
                .and_then(|v| u32::try_from(v).ok()),
        )
    {
        let (cut_text, line_count) = cut_output(file_content);
        let mut entry = make(cut_text, line_count);
        entry.first_line = Some(start_line);
        entry.total_lines = Some(total_lines);
        return ConversationEntry {
            kind: Some(conversation_entry::Kind::ToolResult(entry)),
        };
    }

    // 2. Structured edit / create patch result.
    if !is_error
        && let Some(obj) = result_obj
        && let Some(patch_arr) = obj.get("structuredPatch").and_then(Value::as_array)
    {
        let mut parsed_hunks = Vec::new();
        let mut valid_patch = true;
        for h in patch_arr {
            let Some(hobj) = h.as_object() else {
                valid_patch = false;
                break;
            };
            let (Some(old_start), Some(new_start), Some(lines_arr)) = (
                hobj.get("oldStart")
                    .and_then(Value::as_u64)
                    .and_then(|v| u32::try_from(v).ok()),
                hobj.get("newStart")
                    .and_then(Value::as_u64)
                    .and_then(|v| u32::try_from(v).ok()),
                hobj.get("lines").and_then(Value::as_array),
            ) else {
                valid_patch = false;
                break;
            };
            let mut lines = Vec::with_capacity(lines_arr.len());
            for l in lines_arr {
                let Some(ls) = l.as_str() else {
                    valid_patch = false;
                    break;
                };
                lines.push(ls.to_owned());
            }
            if !valid_patch {
                break;
            }
            parsed_hunks.push(ToolHunk {
                old_start,
                new_start,
                lines,
            });
        }
        if valid_patch {
            if parsed_hunks.is_empty()
                && obj.get("type").and_then(Value::as_str) == Some("create")
                && let Some(created_content) = obj
                    .get("content")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
            {
                let (cut_text, _) = cut_output(created_content);
                parsed_hunks.push(ToolHunk {
                    old_start: 0,
                    new_start: 1,
                    lines: cut_text.split('\n').map(|l| format!("+{l}")).collect(),
                });
            }
            let (hunks, added, removed) = kept_hunks(parsed_hunks);
            let mut entry = make(String::new(), 0);
            entry.hunks = hunks;
            entry.has_hunks = true;
            entry.added = Some(added);
            entry.removed = Some(removed);
            return ConversationEntry {
                kind: Some(conversation_entry::Kind::ToolResult(entry)),
            };
        }
    }

    // 3. Agent result (`async_launched` or `completed`).
    if !is_error
        && let Some(obj) = result_obj
        && let (Some(agent_id), Some(agent_status)) = (
            obj.get("agentId").and_then(Value::as_str),
            obj.get("status").and_then(Value::as_str),
        )
    {
        if agent_status == "async_launched" {
            let mut entry = make(String::new(), 0);
            entry.background = Some(true);
            entry.task_id = Some(truncate_chars(agent_id, 256));
            return ConversationEntry {
                kind: Some(conversation_entry::Kind::ToolResult(entry)),
            };
        }
        if agent_status == "completed" {
            let report = obj
                .get("content")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|p| {
                            let po = p.as_object()?;
                            if po.get("type")?.as_str()? != "text" {
                                return None;
                            }
                            let t = po.get("text")?.as_str()?;
                            (!t.is_empty()).then_some(t)
                        })
                        .collect::<Vec<_>>()
                        .join("\n\n")
                })
                .filter(|s| !s.is_empty());
            let (cut_text, line_count) = cut_output(report.as_deref().unwrap_or(content));
            let mut entry = make(cut_text, line_count);
            entry.tool_count = obj
                .get("totalToolUseCount")
                .and_then(Value::as_u64)
                .and_then(|v| u32::try_from(v).ok());
            if let Some(dur) = obj.get("totalDurationMs").and_then(Value::as_u64) {
                entry.has_duration_ms = true;
                entry.duration_ms = dur;
            }
            return ConversationEntry {
                kind: Some(conversation_entry::Kind::ToolResult(entry)),
            };
        }
    }

    // 4. Background command or monitor task launch.
    if !is_error
        && !interrupted
        && let Some(obj) = result_obj
    {
        let bg_task_id = obj
            .get("backgroundTaskId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty() && s.len() <= 256)
            .or_else(|| {
                if obj.get("timeoutMs").and_then(Value::as_f64).is_some() {
                    obj.get("taskId")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty() && s.len() <= 256)
                } else {
                    None
                }
            });
        if let Some(task_id) = bg_task_id {
            let mut entry = make(String::new(), 0);
            entry.background = Some(true);
            entry.task_id = Some(task_id.to_owned());
            return ConversationEntry {
                kind: Some(conversation_entry::Kind::ToolResult(entry)),
            };
        }
    }

    // 5. Generic output / error with optional `Exit code N` prefix and `<tool_use_error>` wrapper.
    let (exit_code, rest) = if let Some(after) = content.strip_prefix("Exit code ") {
        let digits_len = after.bytes().take_while(|b| b.is_ascii_digit()).count();
        if digits_len > 0 {
            let parsed = after[..digits_len].parse::<i32>().ok();
            let after_digits = &after[digits_len..];
            let stripped = after_digits.strip_prefix('\n').unwrap_or(after_digits);
            (parsed, stripped)
        } else {
            (None, content)
        }
    } else {
        (None, content)
    };
    let cleaned = rest
        .strip_prefix("<tool_use_error>")
        .unwrap_or(rest)
        .strip_suffix("</tool_use_error>")
        .unwrap_or(rest.strip_prefix("<tool_use_error>").unwrap_or(rest));
    let (cut_text, line_count) = cut_output(cleaned);
    let mut entry = make(cut_text, line_count);
    entry.exit_code = exit_code;
    ConversationEntry {
        kind: Some(conversation_entry::Kind::ToolResult(entry)),
    }
}
