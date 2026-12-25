//! The `/` list: an agent's own commands, then the person's commands and skills (ADR-0102).

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::Read as _;
use std::path::{Path, PathBuf};

use sigo_protocol::chat::v1::ChatCommand;

use crate::claude::transcript::cut_ellipsis;

const MAX_COMMANDS: usize = 400;
const DESCRIPTION_CHARS: usize = 300;
const HEAD_BYTES: usize = 8 * 1024;

/// `^\w[\w:.-]{0,127}$`
fn is_valid_command_name(name: &str) -> bool {
    let is_word = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
    name.len() <= 128
        && name.bytes().next().is_some_and(is_word)
        && name
            .bytes()
            .all(|b| is_word(b) || matches!(b, b':' | b'.' | b'-'))
}

/// `folders` hold `commands` and `skills`, the nearest first: its command hides one of the same
/// name further away. `skill_mark` starts the name of a skill.
pub(crate) fn list_commands(
    built_in: &[(&str, &str)],
    skill_mark: char,
    folders: &[PathBuf],
) -> Vec<ChatCommand> {
    let mut list: Vec<ChatCommand> = built_in
        .iter()
        .map(|(name, description)| ChatCommand {
            name: format!("/{name}"),
            description: (*description).to_owned(),
            hint: String::new(),
        })
        .collect();
    let mut names: HashSet<String> = list.iter().map(|command| command.name.clone()).collect();
    let mut own: Vec<ChatCommand> = folders
        .iter()
        .flat_map(|folder| {
            let mut found = command_files(folder);
            found.extend(skill_files(folder, skill_mark));
            found
        })
        .filter(|command| names.insert(command.name.clone()))
        .collect();
    own.sort_by(|a, b| a.name.cmp(&b.name));
    list.extend(own);
    list.truncate(MAX_COMMANDS);
    list
}

fn read_head(path: &Path) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let mut buf = vec![0u8; HEAD_BYTES];
    let n = file.read(&mut buf).ok()?;
    buf.truncate(n);
    Some(String::from_utf8_lossy(&buf).into_owned())
}

fn collect_md_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if out.len() >= MAX_COMMANDS {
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

fn command_files(folder: &Path) -> Vec<ChatCommand> {
    let dir = folder.join("commands");
    let mut paths = Vec::new();
    collect_md_files(&dir, &mut paths);
    let mut out = Vec::new();
    for path in paths.into_iter().take(MAX_COMMANDS) {
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if let Some(head) = read_head(&path)
            && let Some(cmd) = to_command('/', stem, &head)
        {
            out.push(cmd);
        }
    }
    out
}

fn skill_files(folder: &Path, mark: char) -> Vec<ChatCommand> {
    let dir = folder.join("skills");
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten().take(MAX_COMMANDS) {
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
        if let Some(cmd) = to_command(mark, name, &head) {
            out.push(cmd);
        }
    }
    out
}

fn to_command(mark: char, name: &str, head: &str) -> Option<ChatCommand> {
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
    let description = cut_ellipsis(&collapse_whitespace(raw), DESCRIPTION_CHARS);
    Some(ChatCommand {
        name: format!("{mark}{name}"),
        description,
        hint: fields.get("argument-hint").cloned().unwrap_or_default(),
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
    fn lists_the_persons_commands_and_skills_after_the_agents_own() {
        let dir = crate::log::tests::TestDir::new();
        let (near, far) = (dir.join("project"), dir.join("home"));
        let write = |path: PathBuf, text: &str| {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        };
        write(
            near.join("commands/ship.md"),
            "---\ndescription: Ship it\nargument-hint: [file]\n---\n",
        );
        write(far.join("commands/ship.md"), "Another one");
        write(far.join("skills/draw/SKILL.md"), "# Draw a picture\n");
        write(
            far.join("skills/quiet/SKILL.md"),
            "---\nuser-invocable: false\n---\n",
        );
        write(far.join("commands/has space.md"), "No");
        let list = list_commands(&[("model", "Choose the model")], '$', &[near, far]);
        let shown: Vec<_> = list
            .iter()
            .map(|c| (c.name.as_str(), c.description.as_str(), c.hint.as_str()))
            .collect();
        assert_eq!(
            shown,
            [
                ("/model", "Choose the model", ""),
                ("$draw", "Draw a picture", ""),
                ("/ship", "Ship it", "[file]"),
            ]
        );
    }
}
