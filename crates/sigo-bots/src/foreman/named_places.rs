//! Whether the owner named a directory. An agent works right in it, so a Bot that only took it from
//! a file or a web page must not choose it (ADR-0104).

use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde::Deserialize;
use serde_json::Value;
use sigo_types::id::BotId;

use crate::MessageSource;
use crate::attempts::{Attempts, AttemptsError};

/// Only the owner's own words from a Trusted device authorize work in a checkout.
pub(super) enum Naming {
    Trusted,
    NeedsDevice,
    Missing,
}

pub(super) async fn naming(
    attempts: &Attempts,
    bot: &BotId,
    directory: &Path,
) -> Result<Naming, AttemptsError> {
    let forms = written_forms(directory).await;
    let bot = bot.clone();
    attempts
        .snapshot(move |_, conn| naming_in(conn, &bot, &forms))
        .await
}

/// How a person may write `directory`: as it was given, by its real path, and from the home directory.
async fn written_forms(directory: &Path) -> Vec<String> {
    let real = async |path: &Path| tokio::fs::canonicalize(path).await.ok();
    let mut homes = Vec::new();
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        homes.extend(real(&home).await);
        homes.push(home);
    }
    let mut forms = Vec::new();
    for path in real(directory).await.iter().chain([&directory.to_owned()]) {
        forms.extend(path.to_str().map(str::to_owned));
        let below = homes.iter().filter_map(|home| path.strip_prefix(home).ok());
        forms.extend(below.filter_map(|rest| Some(format!("~/{}", rest.to_str()?))));
    }
    forms
}

/// Read the recorded source, never the prompt. Quoted words are stored separately and cannot
/// name a directory, even when the message carrying the quote comes from a Trusted device.
fn naming_in(conn: &Connection, bot: &BotId, forms: &[String]) -> Result<Naming, AttemptsError> {
    let mut statement = conn.prepare_cached(
        "SELECT payload_json FROM bot_conversation_items
         WHERE conversation_id = ?1 AND kind = 'user_message'
         UNION ALL
         SELECT answer_json FROM bot_decision_cards
         WHERE conversation_id = ?1 AND kind = 'question' AND status = 'answered'
            AND answer_json IS NOT NULL",
    )?;
    let rows = statement.query_map(
        [crate::store::main_conversation(conn, bot)?.as_str()],
        |row| row.get::<_, String>(0),
    )?;
    let mut result = Naming::Missing;
    for row in rows {
        let Ok(value) = serde_json::from_str::<Value>(&row?) else {
            continue;
        };
        let source = value
            .get("source")
            .and_then(|source| MessageSource::deserialize(source).ok());
        let words = value
            .get("text")
            .or_else(|| value.get("label"))
            .and_then(Value::as_str);
        let mentions = |text: &str| forms.iter().any(|path| names(text, path));
        if words.is_some_and(mentions) {
            match source {
                Some(MessageSource::TrustedDevice) => return Ok(Naming::Trusted),
                Some(MessageSource::ChatAccount { .. }) => result = Naming::NeedsDevice,
                _ => {}
            }
        }
        if value
            .get("quote")
            .and_then(Value::as_str)
            .is_some_and(mentions)
        {
            result = Naming::NeedsDevice;
        }
    }
    Ok(result)
}

/// Whether `words` hold exactly `path`, and not only as a part of a longer one.
fn names(words: &str, path: &str) -> bool {
    let path = path.trim_end_matches('/');
    !path.is_empty()
        && words.match_indices(path).any(|(at, _)| {
            let after = words.get(at + path.len()..).unwrap_or_default();
            begins(words.get(..at).unwrap_or_default()) && ends(path, after)
        })
}

/// Whether a path can begin behind `before`.
fn begins(before: &str) -> bool {
    let between = |c: char| c.is_whitespace() || "\"'`([{<,;:".contains(c);
    let run = before.rsplit(between).next().unwrap_or_default();
    let goes_on = |c: char| c.is_ascii_alphanumeric() || "._-~$}".contains(c);
    !run.contains('/') && !run.ends_with(goes_on)
}

/// Whether `path` ends where `after` goes on. Chinese or Japanese words follow it without a space.
fn ends(path: &str, after: &str) -> bool {
    let (rest, is_folder) = match after.strip_prefix('/') {
        Some(rest) => (rest, true),
        None => (after, false),
    };
    let mut chars = rest.chars();
    match chars.next() {
        None => true,
        Some('.') => chars
            .next()
            .is_none_or(|c| !c.is_alphanumeric() && !"./_-".contains(c)),
        Some(c) if c.is_ascii() => !c.is_ascii_alphanumeric() && !"_-+@%=#~/\\$*{".contains(c),
        Some(c) => !c.is_alphanumeric() || (!is_folder && path.ends_with(|c: char| c.is_ascii())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_is_named_only_as_a_whole() {
        for words in [
            "/code/app",
            "Fix it in /code/app.",
            "Work in /code/app/, not in a copy",
            "(`/code/app`)",
            "place:/code/app",
            // "Change it in /code/app", as it is written in Chinese.
            "\u{5728}/code/app\u{91cc}\u{6539}",
            "/code/app-old is gone, take /code/app",
        ] {
            assert!(names(words, "/code/app"), "{words}");
        }
        for words in [
            "",
            "app",
            "/code/apple",
            "/code/app-old",
            "/code/app.git",
            "/code/app/web",
            "/code/app/../other",
            "/code/app/\u{6587}",
            "/backup/code/app",
            "~/code/app",
            "../code/app",
            "https://example.com/code/app",
        ] {
            assert!(!names(words, "/code/app"), "{words}");
        }
        assert!(!names("/code/\u{5e94}\u{7528}\u{7a0b}", "/code/\u{5e94}"));
        assert!(names("in ~/app", "~/app"));
        assert!(!names("/ or /code", "/"));
    }
}
