//! The `/` list of an agent: what every agent's lister uses (ADR-0099). How an agent's list is read is in its own
//! `commands.rs`.

use std::path::Path;

use sigo_protocol::chat::v1::{ChatCommand, ChatCommandKind, ChatCommandSource};

use crate::claude::transcript::cut_ellipsis;
use crate::query::QueryFailed;

/// More than any agent has; it bounds what one answer can grow to.
const MAX_COMMANDS: usize = 2000;
const DESCRIPTION_CHARS: usize = 300;
const HINT_CHARS: usize = 200;
const NAME_CHARS: usize = 128;
const MAX_ALIASES: usize = 16;

/// The list, or why it could not be read.
pub(crate) type Listed = Result<Vec<ChatCommand>, QueryFailed>;

/// One entry; none when `name` could not be typed as one word. `name` has its mark.
pub(crate) fn entry(
    name: String,
    description: &str,
    hint: &str,
    kind: ChatCommandKind,
    source: ChatCommandSource,
) -> Option<ChatCommand> {
    is_one_word(&name).then(|| ChatCommand {
        name,
        description: cut_ellipsis(&one_line(description), DESCRIPTION_CHARS),
        hint: cut_ellipsis(&one_line(hint), HINT_CHARS),
        kind: kind as i32,
        source: source as i32,
        aliases: Vec::new(),
    })
}

/// Other names of `command`, without their mark. They find it in the list.
pub(crate) fn also_named<'a>(command: &mut ChatCommand, names: impl IntoIterator<Item = &'a str>) {
    let names = names
        .into_iter()
        .map(|name| format!("/{}", name.trim_start_matches('/')))
        .filter(|name| is_one_word(name));
    command.aliases.extend(names);
    command.aliases.truncate(MAX_ALIASES);
}

fn is_one_word(name: &str) -> bool {
    name.chars().count() <= NAME_CHARS
        && !name.contains(|c: char| c.is_whitespace() || c.is_control())
}

/// An agent's own commands from the tables that Sigo keeps, without their mark: what each does, and what those take
/// that take words. One with a hint goes into the draft and does not run at once.
pub(crate) fn built_in(table: &[(&str, &str)], hints: &[(&str, &str)]) -> Vec<ChatCommand> {
    table
        .iter()
        .filter_map(|(name, description)| {
            let hint = hints.iter().find(|(takes, _)| takes == name);
            entry(
                format!("/{name}"),
                description,
                hint.map_or("", |(_, hint)| hint),
                ChatCommandKind::Command,
                ChatCommandSource::Builtin,
            )
        })
        .collect()
}

/// The terminal's folder and every one above it, up to the root of the repository.
pub(crate) fn levels(folder: &Path) -> impl Iterator<Item = &Path> {
    let mut inside = true;
    folder
        .ancestors()
        .take_while(move |level| std::mem::replace(&mut inside, !level.join(".git").exists()))
}

/// The first of equal names stays. Clients put the list in order.
pub(crate) fn without_doubles(mut list: Vec<ChatCommand>) -> Vec<ChatCommand> {
    let mut names = std::collections::HashSet::new();
    list.retain(|command| names.insert(command.name.clone()));
    list.truncate(MAX_COMMANDS);
    list
}

/// `raw` without line breaks and other control characters.
fn one_line(raw: &str) -> String {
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

/// A name in a second table that is not in the first one would do nothing.
#[cfg(test)]
pub(crate) fn assert_all_in<'a>(
    names: impl IntoIterator<Item = &'a str>,
    table: &[(&'static str, &'static str)],
) {
    for name in names {
        assert!(table.iter().any(|(known, _)| *known == name), "{name}");
    }
}
