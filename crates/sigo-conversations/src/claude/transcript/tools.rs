use super::{
    ASK_MAX_QUESTIONS, AskOption, AskQuestion, Entry, INPUT_MAX_KEYS, INPUT_VALUE_MAX_CHARS,
    INTERRUPTED_PREFIXES, Map, PLAN_MAX_TASKS, PLAN_TASK_MAX_CHARS, PlanEntry, PlanTask,
    PlanTaskStatus, ProviderToolId, REFUSED, TOOL_OUTPUT_MAX_CHARS, TOOL_OUTPUT_MAX_LINES,
    ToolCallEntry, ToolHunk, ToolInputPair, ToolKind, ToolResultEntry, ToolResultStatus, Value,
    refusal_reason, truncate_chars,
};

pub(crate) fn cut_output(text: &str) -> (String, u32) {
    if text.is_empty() {
        return (String::new(), 0);
    }
    let trimmed = text.strip_suffix('\n').unwrap_or(text);
    let lines: Vec<&str> = trimmed.split('\n').collect();
    let line_count = u32::try_from(lines.len()).unwrap_or(u32::MAX);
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

fn tool_kind_for_name(name: &str) -> ToolKind {
    match name {
        "Bash" => ToolKind::Command,
        "Read" | "NotebookRead" => ToolKind::File,
        "Edit" | "MultiEdit" | "Write" | "NotebookEdit" => ToolKind::Edit,
        "Grep" | "Glob" | "WebSearch" => ToolKind::Search,
        "Agent" | "Task" => ToolKind::Agent,
        _ => ToolKind::Other,
    }
}

fn subject_key_for_name(name: &str) -> Option<&'static str> {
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
    let mut options = Vec::new();
    if let Some(options_arr) = obj.get("options").and_then(Value::as_array) {
        for opt in options_arr.iter().take(16) {
            // Some agents give an option only its words.
            let label = opt.as_str().or_else(|| opt.get("label")?.as_str())?;
            let description = opt
                .get("description")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(|s| truncate_chars(s, 4096));
            options.push(AskOption {
                label: truncate_chars(label, 512),
                description,
            });
        }
    }
    let multiple = ["multiSelect", "is_multi_select"]
        .iter()
        .any(|key| obj.get(*key).and_then(Value::as_bool) == Some(true));
    Some(AskQuestion {
        question: truncate_chars(question, 4096),
        options,
        multiple,
    })
}

pub(crate) fn parse_ask_input(input: &Map<String, Value>) -> Option<Vec<AskQuestion>> {
    let questions = input.get("questions")?.as_array()?;
    questions
        .iter()
        .take(ASK_MAX_QUESTIONS)
        .map(|raw| {
            let question = raw.as_object()?;
            // Claude's AskUserQuestion requires an options array on each question.
            question.get("options").and_then(Value::as_array)?;
            parse_ask_question(question)
        })
        .collect()
}

fn parse_plan_status(s: &str) -> Option<PlanTaskStatus> {
    match s {
        "pending" | "failed" => Some(PlanTaskStatus::Pending),
        "in_progress" => Some(PlanTaskStatus::InProgress),
        "completed" | "done" => Some(PlanTaskStatus::Completed),
        _ => None,
    }
}

/// The whole list of tasks: `content` in Claude Code and `OpenCode`, `step` in Codex,
/// `title` in Antigravity, `text` in Pi extensions.
pub(crate) fn parse_todo_plan(id: String, todos: &Value, at: Option<String>) -> Option<PlanEntry> {
    let todos = todos.as_array()?;
    let mut tasks = Vec::new();
    for (index, item) in todos.iter().take(PLAN_MAX_TASKS).enumerate() {
        let obj = item.as_object()?;
        let content = ["content", "step", "title", "text"]
            .into_iter()
            .find_map(|key| obj.get(key).and_then(Value::as_str))?;
        let status = if let Some(status) = obj.get("status").and_then(Value::as_str) {
            // OpenCode and Antigravity keep dropped steps in the list.
            if matches!(status, "cancelled" | "skipped") {
                continue;
            }
            parse_plan_status(status)?
        } else {
            let done = obj
                .get("done")
                .or_else(|| obj.get("completed"))
                .and_then(Value::as_bool)?;
            if done {
                PlanTaskStatus::Completed
            } else {
                PlanTaskStatus::Pending
            }
        };
        let active = obj
            .get("activeForm")
            .and_then(Value::as_str)
            .map(|s| truncate_chars(s, PLAN_TASK_MAX_CHARS));
        tasks.push(PlanTask {
            key: (index + 1).to_string(),
            text: Some(truncate_chars(content, PLAN_TASK_MAX_CHARS)),
            active,
            status,
        });
    }
    Some(PlanEntry {
        id,
        replace: true,
        tasks,
        at,
    })
}

pub(super) fn parse_claude_plan_result(
    id: String,
    content: &str,
    tool_use_result: Option<&Value>,
    at: Option<String>,
) -> Option<Entry> {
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
        return Some(Entry::Plan(PlanEntry {
            id,
            replace: false,
            tasks: vec![PlanTask {
                key: key.to_owned(),
                text: Some(truncate_chars(subject, PLAN_TASK_MAX_CHARS)),
                status: PlanTaskStatus::Pending,
                ..Default::default()
            }],
            at,
        }));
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
        return Some(Entry::Plan(PlanEntry {
            id,
            replace: false,
            tasks: vec![PlanTask {
                key: key.to_owned(),
                status: to,
                ..Default::default()
            }],
            at,
        }));
    }
    None
}

pub(super) fn build_tool_call_entry(
    id: String,
    tool_use_id: ProviderToolId,
    name: &str,
    input: &Map<String, Value>,
    at: Option<String>,
    cwd: Option<&str>,
) -> Entry {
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
    let input_pairs = if tool == ToolKind::Other {
        input_lines(input)
    } else {
        Vec::new()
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
        parse_ask_input(input).unwrap_or_default()
    } else {
        Vec::new()
    };

    Entry::ToolCall(ToolCallEntry {
        id,

        tool,
        name: truncate_chars(name, 256),
        text,
        scope,
        file,
        input: input_pairs,
        description,
        agent_type,
        ask,
        at,
        ..ToolCallEntry::new(tool_use_id)
    })
}

pub(super) fn build_tool_result_entry(
    id: &str,
    tool_use_id: ProviderToolId,
    content: &str,
    is_error: bool,
    tool_use_result: Option<&Value>,
    at: Option<&str>,
) -> Entry {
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
    let content = if content.starts_with(REFUSED) {
        refusal_reason(content)
    } else {
        content
    };

    let make = |text: String, line_count: u32| ToolResultEntry {
        id: id.to_owned(),

        status,
        text,
        line_count,
        at: at.map(ToOwned::to_owned),
        ..ToolResultEntry::new(tool_use_id)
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
        return Entry::ToolResult(entry);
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
            entry.added = added;
            entry.removed = removed;
            return Entry::ToolResult(entry);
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
            entry.background = true;
            entry.task_id = truncate_chars(agent_id, 256).parse().ok();
            return Entry::ToolResult(entry);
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
            entry.duration_ms = obj.get("totalDurationMs").and_then(Value::as_u64);
            return Entry::ToolResult(entry);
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
            entry.background = true;
            entry.task_id = task_id.parse().ok();
            return Entry::ToolResult(entry);
        }
    }

    // 5. Generic output / error with optional `Exit code N` prefix and `<tool_use_error>` wrapper.
    let (exit_code, rest) = if let Some(after) = content.strip_prefix("Exit code ") {
        let digits_len = after.bytes().take_while(u8::is_ascii_digit).count();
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
    Entry::ToolResult(entry)
}
