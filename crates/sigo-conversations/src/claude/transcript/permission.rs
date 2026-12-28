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

const PATH_MAX_CHARS: usize = 4096;
/// Stands above an edit with `replace_all`, which changes more places than it shows.
pub(crate) const EVERY_MATCH: &str = "@@ every match in the file @@";

/// Sets `cut` when it leaves something out.
pub(crate) fn change_file(
    path: String,
    before: Option<&str>,
    after: &str,
    cut: &mut bool,
) -> PermissionFile {
    let mut lines: Vec<String> = text_change_hunks(before, after)
        .into_iter()
        .flat_map(|h| h.lines)
        .collect();
    *cut |= lines.len() > TOOL_OUTPUT_MAX_LINES;
    lines.truncate(TOOL_OUTPUT_MAX_LINES);
    for line in &mut lines {
        let short = truncate_chars(line, TOOL_OUTPUT_MAX_CHARS);
        *cut |= short.len() < line.len();
        *line = short;
    }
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
        cut_ellipsis(rel, PATH_MAX_CHARS)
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
        let mut cut = path.chars().count() > PATH_MAX_CHARS;
        let mut change = |before: Option<&str>, after: &str| {
            change_file(display_path.clone(), before, after, &mut cut)
        };
        let files = if tool == "Write" {
            let content = input.get("content").and_then(Value::as_str);
            let file = change(None, content.unwrap_or(""));
            cut |= content.is_none();
            vec![file]
        } else {
            let edits: Vec<&Value> = match input.get("edits").and_then(Value::as_array) {
                Some(edits) if tool == "MultiEdit" => edits.iter().collect(),
                _ => obj.get("tool_input").into_iter().collect(),
            };
            let mut files = Vec::new();
            for edit in edits.iter().take(PERMISSION_MAX_FILES) {
                let text = |key: &str| edit.get(key).and_then(Value::as_str);
                let file = change(
                    Some(text("old_string").unwrap_or("")),
                    text("new_string").unwrap_or(""),
                );
                files.push(file);
            }
            for (edit, file) in edits.iter().zip(&mut files) {
                if edit.get("replace_all").and_then(Value::as_bool) == Some(true) {
                    file.lines.insert(0, EVERY_MATCH.to_owned());
                }
            }
            // An edit in a form that Sigo does not know is not shown.
            cut |= edits.len() > files.len()
                || edits.iter().any(|edit| {
                    ["old_string", "new_string"]
                        .iter()
                        .any(|key| !edit.get(key).is_some_and(Value::is_string))
                });
            files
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
            cut,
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
