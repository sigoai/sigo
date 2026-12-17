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

pub(crate) fn parse_mcp_tool_name(tool: &str) -> Option<(&str, &str)> {
    let rest = tool.strip_prefix("mcp__")?;
    let sep = rest.find("__")?;
    let server = &rest[..sep];
    let name = &rest[sep + 2..];
    (!server.is_empty() && !name.is_empty()).then_some((server, name))
}

pub(crate) fn claude_change_file(
    path: String,
    before: Option<&str>,
    after: &str,
) -> PermissionFile {
    let lines: Vec<String> = text_change_hunks(before, after)
        .into_iter()
        .flat_map(|h| h.lines)
        .take(TOOL_OUTPUT_MAX_LINES)
        .map(|line| truncate_chars(&line, TOOL_OUTPUT_MAX_CHARS))
        .collect();
    PermissionFile {
        path,
        change: if before.is_none() {
            PermissionFileChange::Add as i32
        } else {
            PermissionFileChange::Update as i32
        },
        move_to: None,
        lines,
    }
}

/// Converts a Claude Code `PermissionRequest` hook report into a `PermissionEntry` (decision 0141).
pub fn claude_permission_entry(
    json: &Value,
    session_id: &str,
    at_ms: i64,
) -> Option<ConversationEntry> {
    let obj = json.as_object()?;
    if obj.get("hook_event_name").and_then(Value::as_str) != Some("PermissionRequest") {
        return None;
    }
    let rep_session = obj.get("session_id").and_then(Value::as_str)?;
    if rep_session.is_empty() || rep_session.len() > 256 || rep_session != session_id {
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
    let options = vec![PermissionOption {
        key: "1".to_owned(),
        text: "Yes".to_owned(),
    }];
    let at = Some(format_rfc3339_millis(UnixMs(at_ms)));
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
        return Some(ConversationEntry {
            kind: Some(conversation_entry::Kind::Permission(PermissionEntry {
                id: id.clone(),
                tool_use_id: id,
                question: cut_ellipsis(question, 1024),
                options,
                escape: Some("No".to_owned()),
                command: Some(cut_ellipsis(command, 4096)),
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
        return Some(ConversationEntry {
            kind: Some(conversation_entry::Kind::Permission(PermissionEntry {
                id: id.clone(),
                tool_use_id: id,
                question: cut_ellipsis(&format!("{verb} {display_path}?"), 1024),
                options,
                escape: Some("No".to_owned()),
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

    Some(ConversationEntry {
        kind: Some(conversation_entry::Kind::Permission(PermissionEntry {
            id: id.clone(),
            tool_use_id: id,
            question: cut_ellipsis(&question, 1024),
            options,
            escape: Some("No".to_owned()),
            command: None,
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

/// Reads a Claude Code `PermissionRequest` report file at `path`, dated by mtime.
pub fn read_claude_permission(path: &Path, session_id: &str) -> Option<(ConversationEntry, i64)> {
    let raw = fs::read_to_string(path).ok()?;
    let meta = fs::metadata(path).ok()?;
    let mtime_ms = meta
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_millis() as i64;
    let json: Value = serde_json::from_str(&raw).ok()?;
    let entry = claude_permission_entry(&json, session_id, mtime_ms)?;
    Some((entry, mtime_ms))
}
