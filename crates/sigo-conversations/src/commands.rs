//! The `/` list of an agent: what every agent's lister uses (ADR-0099). How an agent's list is read is in its own
//! `commands.rs`.

use sigo_protocol::chat::v1::{ChatCommand, ChatCommandKind, ChatCommandSource};

use crate::claude::transcript::cut_ellipsis;
use crate::query::QueryFailed;

/// More than any agent has; it bounds what one answer can grow to.
const MAX_COMMANDS: usize = 2000;
const DESCRIPTION_CHARS: usize = 300;
const HINT_CHARS: usize = 200;
const NAME_CHARS: usize = 128;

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
    let fits = name.chars().count() <= NAME_CHARS
        && !name.contains(|c: char| c.is_whitespace() || c.is_control());
    fits.then(|| ChatCommand {
        name,
        description: cut_ellipsis(&one_line(description), DESCRIPTION_CHARS),
        hint: cut_ellipsis(&one_line(hint), HINT_CHARS),
        kind: kind as i32,
        source: source as i32,
    })
}

/// An agent's own commands from a table that Sigo keeps, without their mark.
pub(crate) fn built_in(table: &[(&str, &str)]) -> Vec<ChatCommand> {
    table
        .iter()
        .filter_map(|(name, description)| {
            entry(
                format!("/{name}"),
                description,
                "",
                ChatCommandKind::Command,
                ChatCommandSource::Builtin,
            )
        })
        .collect()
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
