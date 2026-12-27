use super::{
    CliSessionId, Map, PERMISSION_MAX_FILES, PermissionEntry, PermissionFile, PermissionFileChange,
    TOOL_OUTPUT_MAX_CHARS, TOOL_OUTPUT_MAX_LINES, ToolHunk, Value, cut_ellipsis,
    parse_mcp_tool_name, truncate_chars,
};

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

/// Computes diff hunks turning `old_text` into `new_text`.
pub(crate) fn text_change_hunks(old_text: Option<&str>, new_text: &str) -> Vec<ToolHunk> {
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
    let start = before
        .iter()
        .zip(&after)
        .take_while(|(old, new)| old == new)
        .count();
    let before_rest = before.get(start..).unwrap_or_default();
    let after_rest = after.get(start..).unwrap_or_default();
    let end = before_rest
        .iter()
        .rev()
        .zip(after_rest.iter().rev())
        .take_while(|(old, new)| old == new)
        .count();
    if start == before.len() && start == after.len() {
        return Vec::new();
    }
    let from = start.saturating_sub(3);
    let before_changed_end = before.len() - end;
    let mut lines = Vec::new();
    for line in before.get(from..start).unwrap_or_default() {
        lines.push(format!(" {line}"));
    }
    for line in before.get(start..before_changed_end).unwrap_or_default() {
        lines.push(format!("-{line}"));
    }
    for line in after.get(start..after.len() - end).unwrap_or_default() {
        lines.push(format!("+{line}"));
    }
    let after_end = (before_changed_end + 3).min(before.len());
    for line in before
        .get(before_changed_end..after_end)
        .unwrap_or_default()
    {
        lines.push(format!(" {line}"));
    }
    vec![ToolHunk {
        old_start: u32::try_from(from + 1).unwrap_or(u32::MAX),
        new_start: u32::try_from(from + 1).unwrap_or(u32::MAX),
        lines,
    }]
}

fn claude_change_file(path: String, before: Option<&str>, after: &str) -> PermissionFile {
    let lines: Vec<String> = text_change_hunks(before, after)
        .into_iter()
        .flat_map(|h| h.lines)
        .take(TOOL_OUTPUT_MAX_LINES)
        .map(|line| truncate_chars(&line, TOOL_OUTPUT_MAX_CHARS))
        .collect();
    PermissionFile {
        path,
        change: if before.is_none() {
            PermissionFileChange::Add
        } else {
            PermissionFileChange::Update
        },
        lines,
        ..Default::default()
    }
}

/// Converts a Claude Code `PermissionRequest` hook report into a `PermissionEntry` (decision 0141).
pub(crate) fn claude_permission_entry(
    json: &Value,
    session_id: &CliSessionId,
    at_ms: i64,
) -> Option<PermissionEntry> {
    let obj = json.as_object()?;
    if obj.get("hook_event_name").and_then(Value::as_str) != Some("PermissionRequest") {
        return None;
    }
    let rep_session = obj.get("session_id").and_then(Value::as_str)?;
    if rep_session.is_empty() || rep_session.len() > 256 || rep_session != session_id.as_str() {
        return None;
    }
    let tool = obj.get("tool_name").and_then(Value::as_str)?;
    if tool.len() > 256 || tool == "AskUserQuestion" || tool == "ExitPlanMode" {
        return None;
    }
    let empty_map = Map::new();
    let input = match obj.get("tool_input") {
        None => &empty_map,
        Some(Value::Object(map)) => map,
        Some(_) => return None,
    };
    let cwd = match obj.get("cwd") {
        None => None,
        Some(Value::String(s)) if s.len() <= 4096 => Some(s.as_str()),
        Some(_) => return None,
    };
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
    let id = format!("claude-permission-{at_ms}");
    let file_path = input
        .get("file_path")
        .and_then(Value::as_str)
        .or_else(|| input.get("notebook_path").and_then(Value::as_str));

    if tool == "Bash" {
        let command = input
            .get("command")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())?;
        let question = input
            .get("description")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Run this command?");
        return Some(PermissionEntry {
            id,
            question: cut_ellipsis(question, 1024),
            command: Some(command.to_owned()),
            at: at_ms,
            ..Default::default()
        });
    }

    if matches!(tool, "Edit" | "MultiEdit" | "Write")
        && let Some(path) = file_path
    {
        let display_path = shown(path);
        let files = if tool == "Write" {
            let content = input.get("content").and_then(Value::as_str).unwrap_or("");
            vec![claude_change_file(display_path.clone(), None, content)]
        } else {
            let mut edits: Vec<(Option<&str>, &str)> = Vec::new();
            if tool == "MultiEdit"
                && let Some(arr) = input.get("edits").and_then(Value::as_array)
            {
                for item in arr.iter().take(PERMISSION_MAX_FILES) {
                    if let Some(edit_obj) = item.as_object() {
                        let old_s = edit_obj
                            .get("old_string")
                            .and_then(Value::as_str)
                            .unwrap_or("");
                        let new_s = edit_obj
                            .get("new_string")
                            .and_then(Value::as_str)
                            .unwrap_or("");
                        edits.push((Some(old_s), new_s));
                    }
                }
            }
            if edits.is_empty() {
                let old_s = input
                    .get("old_string")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let new_s = input
                    .get("new_string")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                edits.push((Some(old_s), new_s));
            }
            edits
                .into_iter()
                .take(PERMISSION_MAX_FILES)
                .map(|(before, after)| claude_change_file(display_path.clone(), before, after))
                .collect()
        };
        let verb = if tool == "Write" {
            "Write to"
        } else {
            "Make this edit to"
        };
        return Some(PermissionEntry {
            id,
            question: cut_ellipsis(&format!("{verb} {display_path}?"), 1024),
            at: at_ms,
            files,
            ..Default::default()
        });
    }

    let question = if let Some((server, mcp_tool)) = parse_mcp_tool_name(tool) {
        format!("Allow {server} to run {mcp_tool}?")
    } else if tool == "WebFetch"
        && let Some(url) = input.get("url").and_then(Value::as_str)
    {
        format!("Fetch {url}?")
    } else if let Some(path) = file_path {
        format!("Allow {tool} on {}?", shown(path))
    } else {
        format!("Allow {tool}?")
    };

    Some(PermissionEntry {
        id,
        question: cut_ellipsis(&question, 1024),
        at: at_ms,
        ..Default::default()
    })
}
