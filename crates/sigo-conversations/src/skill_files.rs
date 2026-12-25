//! Skills and commands as an agent keeps them on disk: a folder with a `SKILL.md`, and Markdown with front matter.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Read as _;
use std::path::Path;

use sigo_protocol::chat::v1::{ChatCommand, ChatCommandKind, ChatCommandSource};

use crate::commands::entry;

const HEAD_BYTES: usize = 8 * 1024;

/// The skills in `<folder>/<name>/SKILL.md`, their names with `mark`.
pub(crate) fn skills_in(folder: &Path, mark: char, source: ChatCommandSource) -> Vec<ChatCommand> {
    let Ok(entries) = fs::read_dir(folder) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|skill| {
            let head = read_head(&skill.path().join("SKILL.md"))?;
            let (fields, _) = front_matter(&head);
            if fields.get("user-invocable").map(String::as_str) == Some("false") {
                return None;
            }
            let folder = skill.file_name();
            let name = fields
                .get("name")
                .filter(|name| !name.is_empty())
                .map_or(folder.to_str()?, String::as_str);
            markdown_entry(
                &format!("{mark}{name}"),
                &head,
                ChatCommandKind::Skill,
                source,
            )
        })
        .collect()
}

/// An entry with the description and hint of its Markdown file.
pub(crate) fn markdown_entry(
    name: &str,
    head: &str,
    kind: ChatCommandKind,
    source: ChatCommandSource,
) -> Option<ChatCommand> {
    let (fields, body) = front_matter(head);
    let first_line = body
        .lines()
        .map(|line| line.trim_start_matches('#').trim())
        .find(|line| !line.is_empty())
        .unwrap_or_default();
    let description = fields
        .get("description")
        .filter(|description| !description.is_empty())
        .map_or(first_line, String::as_str);
    let hint = fields
        .get("argument-hint")
        .map(String::as_str)
        .unwrap_or_default();
    entry(name.to_owned(), description, hint, kind, source)
}

/// The start of a file, enough for its front matter.
pub(crate) fn read_head(path: &Path) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let mut buf = vec![0u8; HEAD_BYTES];
    let n = file.read(&mut buf).ok()?;
    buf.truncate(n);
    Some(String::from_utf8_lossy(&buf).into_owned())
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
    fn a_skill_is_named_and_described_by_its_front_matter_or_its_folder_and_first_line() {
        let dir = crate::log::tests::TestDir::new();
        let write = |name: &str, text: &str| {
            fs::create_dir_all(dir.join(name)).unwrap();
            fs::write(dir.join(name).join("SKILL.md"), text).unwrap();
        };
        write("draw", "# Draw a picture\n");
        write(
            "folder",
            "---\nname: ship\ndescription: >\n  Ship\n  it\nargument-hint: [file]\n---\nBody",
        );
        write("quiet", "---\nuser-invocable: false\n---\n");
        write("spaced", "---\nname: has space\n---\n");
        let mut list = skills_in(&dir, '$', ChatCommandSource::Personal);
        list.sort_by(|a, b| a.name.cmp(&b.name));
        let shown: Vec<_> = list
            .iter()
            .map(|c| (c.name.as_str(), c.description.as_str(), c.hint.as_str()))
            .collect();
        assert_eq!(
            shown,
            [
                ("$draw", "Draw a picture", ""),
                ("$ship", "Ship it", "[file]"),
            ]
        );
    }
}
