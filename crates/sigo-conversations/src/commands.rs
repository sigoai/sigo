//! Claude Code slash command discovery for the Chat composer `/` menu.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::Read as _;
use std::path::Path;

use sigo_protocol::conversations::v1::ConversationCommand;

use crate::claude::read_claude_session_file;

/// Max commands offered in the `/` menu.
pub(crate) const CONVERSATIONS_MAX_COMMANDS: usize = 400;
/// Max characters for command description.
pub(crate) const CONVERSATION_COMMAND_DESCRIPTION_CHARS: usize = 300;

/// Validated slash command name (`^\w[\w:.-]{0,127}$`).
pub(crate) fn is_valid_command_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    if bytes.is_empty() || bytes.len() > 128 {
        return false;
    }
    let is_word = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
    let Some((&first, rest)) = bytes.split_first() else {
        return false;
    };
    if !is_word(first) {
        return false;
    }
    rest.iter()
        .all(|&b| is_word(b) || matches!(b, b':' | b'.' | b'-'))
}

const HEAD_BYTES: usize = 8 * 1024;

const CLAUDE_BUILT_IN_COMMANDS: &[(&str, &str, bool)] = &[
    ("clear", "Start a new conversation", false),
    (
        "compact",
        "Summarize the conversation to free up context",
        false,
    ),
    ("init", "Write a CLAUDE.md about this codebase", false),
    ("review", "Review a pull request", false),
    (
        "security-review",
        "Check the changes on this branch for security issues",
        false,
    ),
    ("pr-comments", "Read the comments on a pull request", false),
    ("model", "Choose the model", true),
    ("resume", "Resume an earlier conversation", true),
    (
        "rewind",
        "Go back to an earlier point in the conversation",
        true,
    ),
    ("context", "Show how much context is used", true),
    ("cost", "Show what this conversation cost", true),
    ("status", "Show version, model and account", true),
    ("config", "Open settings", true),
    ("permissions", "Manage tool permissions", true),
    ("memory", "Edit memory files", true),
    ("agents", "Manage subagents", true),
    ("mcp", "Manage MCP servers", true),
    ("hooks", "Manage hooks", true),
    ("doctor", "Check the installation", true),
    ("help", "Show help", true),
];

/// Lists Claude Code's built-in commands followed by user commands/skills (project first, then `~/.claude`).
pub(crate) fn list_claude_commands(
    claude_home: &Path,
    pid: Option<u32>,
) -> Vec<ConversationCommand> {
    let mut result: Vec<ConversationCommand> = CLAUDE_BUILT_IN_COMMANDS
        .iter()
        .map(|&(name, desc, terminal)| ConversationCommand {
            name: name.to_owned(),
            description: desc.to_owned(),
            terminal,
            hint: None,
        })
        .collect();
    let mut names: HashSet<String> = result.iter().map(|c| c.name.clone()).collect();

    let project_dir = read_claude_session_file(claude_home, pid)
        .ok()
        .and_then(|s| s.cwd)
        .map(|cwd| Path::new(&cwd).join(".claude"));

    let mut folders = Vec::new();
    if let Some(proj) = project_dir {
        folders.push(proj);
    }
    folders.push(claude_home.to_path_buf());

    let mut own = Vec::new();
    for folder in folders {
        let mut found = command_files(&folder);
        found.extend(skill_files(&folder));
        for cmd in found {
            if names.insert(cmd.name.clone()) {
                own.push(cmd);
            }
        }
    }
    own.sort_by(|a, b| a.name.cmp(&b.name));
    result.extend(own);
    result.truncate(CONVERSATIONS_MAX_COMMANDS);
    result
}

fn read_head(path: &Path) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let mut buf = vec![0u8; HEAD_BYTES];
    let n = file.read(&mut buf).ok()?;
    buf.truncate(n);
    Some(String::from_utf8_lossy(&buf).into_owned())
}

fn collect_md_files(dir: &Path, out: &mut Vec<std::path::PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if out.len() >= CONVERSATIONS_MAX_COMMANDS {
            break;
        }
        let path = entry.path();
        if path.is_dir() {
            collect_md_files(&path, out);
        } else if path.extension().and_then(|e| e.to_str()) == Some("md") {
            out.push(path);
        }
    }
}

fn command_files(folder: &Path) -> Vec<ConversationCommand> {
    let dir = folder.join("commands");
    let mut paths = Vec::new();
    collect_md_files(&dir, &mut paths);
    let mut out = Vec::new();
    for path in paths.into_iter().take(CONVERSATIONS_MAX_COMMANDS) {
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if let Some(head) = read_head(&path)
            && let Some(cmd) = to_command(stem, &head)
        {
            out.push(cmd);
        }
    }
    out
}

fn skill_files(folder: &Path) -> Vec<ConversationCommand> {
    let dir = folder.join("skills");
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten().take(CONVERSATIONS_MAX_COMMANDS) {
        let Some(dir_name) = entry.file_name().to_str().map(ToOwned::to_owned) else {
            continue;
        };
        let skill_path = entry.path().join("SKILL.md");
        let Some(head) = read_head(&skill_path) else {
            continue;
        };
        let (fields, _) = front_matter(&head);
        if fields.get("user-invocable").map(String::as_str) == Some("false") {
            continue;
        }
        let name = fields
            .get("name")
            .filter(|s| !s.is_empty())
            .map_or(dir_name.as_str(), String::as_str);
        if let Some(cmd) = to_command(name, &head) {
            out.push(cmd);
        }
    }
    out
}

fn to_command(name: &str, head: &str) -> Option<ConversationCommand> {
    if !is_valid_command_name(name) {
        return None;
    }
    let (fields, body) = front_matter(head);
    let first_line = body
        .lines()
        .map(|l| l.trim_start_matches('#').trim())
        .find(|l| !l.is_empty())
        .unwrap_or("");
    let raw = fields
        .get("description")
        .filter(|s| !s.is_empty())
        .map_or(first_line, String::as_str);
    let collapsed = collapse_whitespace(raw);
    let description = if collapsed.chars().count() > CONVERSATION_COMMAND_DESCRIPTION_CHARS {
        let mut s: String = collapsed
            .chars()
            .take(CONVERSATION_COMMAND_DESCRIPTION_CHARS - 1)
            .collect();
        s.push('…');
        s
    } else {
        collapsed
    };
    Some(ConversationCommand {
        name: name.to_owned(),
        description,
        terminal: false,
        hint: None,
    })
}

fn collapse_whitespace(raw: &str) -> String {
    let mut out = String::new();
    let mut in_space = true;
    for ch in raw.chars() {
        let is_ws = ch.is_whitespace() || (ch as u32) <= 0x1f || (ch as u32) == 0x7f;
        if is_ws {
            if !in_space {
                out.push(' ');
                in_space = true;
            }
        } else {
            out.push(ch);
            in_space = false;
        }
    }
    if out.ends_with(' ') {
        out.pop();
    }
    out
}

fn front_matter(head: &str) -> (HashMap<String, String>, &str) {
    let mut fields = HashMap::new();
    let after_open = if let Some(r) = head.strip_prefix("---\r\n") {
        r
    } else if let Some(r) = head.strip_prefix("---\n") {
        r
    } else {
        return (fields, head);
    };

    let mut end_idx = None;
    let mut body_start = after_open.len();
    let mut offset = 0usize;
    for line in after_open.split_inclusive('\n') {
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed == "---" {
            end_idx = Some(offset);
            body_start = offset + line.len();
            break;
        }
        offset += line.len();
    }
    let fm_slice = match end_idx {
        Some(idx) => &after_open[..idx],
        None => after_open,
    };
    let mut current_key: Option<String> = None;
    for line in fm_slice.lines() {
        if let Some((k, v)) = parse_fm_field(line) {
            current_key = Some(k.clone());
            let trimmed = v.trim();
            let val = if matches!(trimmed, ">" | "|" | ">-" | "|-" | ">+" | "|+") {
                String::new()
            } else {
                strip_quotes(trimmed).to_owned()
            };
            fields.insert(k, val);
        } else if let Some(ref key) = current_key
            && (line.starts_with(' ') || line.starts_with('\t'))
            && !line.trim().is_empty()
        {
            let entry = fields.entry(key.clone()).or_default();
            if !entry.is_empty() {
                entry.push(' ');
            }
            entry.push_str(line.trim());
        }
    }
    let body = if end_idx.is_some() {
        &after_open[body_start..]
    } else {
        ""
    };
    (fields, body)
}

fn parse_fm_field(line: &str) -> Option<(String, &str)> {
    let colon = line.find(':')?;
    let key = &line[..colon];
    if key.is_empty()
        || !key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return None;
    }
    Some((key.to_owned(), &line[colon + 1..]))
}

fn strip_quotes(s: &str) -> &str {
    if s.len() >= 2
        && ((s.starts_with('"') && s.ends_with('"')) || (s.starts_with('\'') && s.ends_with('\'')))
    {
        &s[1..s.len() - 1]
    } else {
        s
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_slash_command_names() {
        assert!(is_valid_command_name("compact"));
        assert!(is_valid_command_name("review:pr-1.2_ok"));
        assert!(!is_valid_command_name(""));
        assert!(!is_valid_command_name("-leading-dash"));
        assert!(!is_valid_command_name("has space"));
        assert!(!is_valid_command_name(&"a".repeat(129)));
    }
}
