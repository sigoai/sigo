//! `OpenCode`: its database, and the title of its terminal, which says which session it shows (ADR-0102).

mod commands;
mod screen;
mod store;
mod transcript;

use std::path::Path;

pub(crate) use self::screen::look;
use self::store::{Records, Session, is_unknown_form, sessions};
use crate::OPENCODE_APP;
use crate::adapter::{
    Adapter, AdapterPaths, Change, Choices, Conversation, Found, PermissionReport, Setting,
    Settings, TerminalFacts, Unreadable, VersionRange,
};
use crate::keys::{Completes, KeyFacts, OwnWords, Refusal};
use crate::log::{Line, Source};
use crate::look::{Field, ScreenFacts};
use crate::paint::Screen;

const UNREADABLE: &str = "Sigo could not read this conversation.";
const SEVERAL: &str = "Several sessions of OpenCode have this title, so Sigo cannot tell which one this is. Rename it with /rename.";
const UNKNOWN: &str =
    "Sigo cannot tell which session of OpenCode this is. You can answer and write here as always.";
/// The title of the terminal on its first page, and in a session without a title.
const UNTITLED: &str = "OpenCode";

pub(crate) static ADAPTER: Adapter = Adapter {
    app: OPENCODE_APP,
    name: "OpenCode",
    // The form of the database decides, because nothing outside of the program tells the version that runs.
    versions: VersionRange {
        from: [2, 5, 0],
        below: [3, 0, 0],
    },
    screen: ScreenFacts {
        field: Field::BehindBar,
        marks: &[],
        examples: &[],
        suggests: false,
        command_box: None,
    },
    keys: KeyFacts {
        focus: None,
        own_words: OwnWords::OpensField,
        refusal: Refusal::Message,
        stop: Some("esc esc"),
        hands_back: false,
        completes: Completes::Files,
    },
    find,
    past: |_, _| None,
    commands: commands::list,
    places: commands::places,
    settings: |_, _| Box::new(OpenCodeSettings::default()),
    limits: |_, _, _, _| None,
    limits_every: None,
    folder: None,
    permission_mode: |_| None,
    asks_silently: false,
};

/// The title that `OpenCode` gives its terminal for a session.
fn terminal_title(session: &Session) -> String {
    let made_up = |title: &&str| {
        !title.starts_with("New session - ") && !title.starts_with("Child session - ")
    };
    match session.title.as_deref().filter(made_up) {
        None => UNTITLED.to_owned(),
        Some(title) if title.chars().count() > 40 => {
            format!(
                "OC | {}\u{2026}",
                title.chars().take(37).collect::<String>()
            )
        }
        Some(title) => format!("OC | {title}"),
    }
}

fn session_of<'a>(
    terminal: &TerminalFacts,
    sessions: &'a [Session],
) -> Result<Option<&'a Session>, &'static str> {
    let mut titled: Vec<&Session> = sessions
        .iter()
        .filter(|session| session.parent.is_none() && terminal_title(session) == terminal.title)
        .collect();
    // While a session works or waits, `OpenCode` reports its state under its id.
    let reported = |session: &&Session| terminal.records.contains(&session.id);
    if terminal.title == UNTITLED {
        titled.retain(reported);
        return Ok(titled.first().copied().filter(|_| titled.len() == 1));
    }
    if titled.len() > 1 {
        titled.retain(|session| Path::new(&session.directory) == terminal.cwd);
    }
    if titled.len() > 1 && titled.iter().any(reported) {
        titled.retain(reported);
    }
    match titled.as_slice() {
        [only] => Ok(Some(only)),
        [] => Err(UNKNOWN),
        _ => Err(SEVERAL),
    }
}

fn find(
    terminal: &TerminalFacts,
    paths: &AdapterPaths,
    _: &tokio_util::sync::CancellationToken,
) -> Found {
    let path = paths.opencode_data.join("opencode.db");
    if !path.is_file() {
        return Found::Unreadable(Unreadable::Because(UNKNOWN));
    }
    let sessions = match sessions(&path) {
        Ok(sessions) => sessions,
        Err(error) if is_unknown_form(&error) => {
            return Found::Unreadable(Unreadable::NewerThanKnown);
        }
        Err(_) => return Found::Unreadable(Unreadable::Because(UNREADABLE)),
    };
    let session = match session_of(terminal, &sessions) {
        Ok(Some(session)) => session,
        Ok(None) => return Found::NotStarted,
        Err(why) => return Found::Unreadable(Unreadable::Because(why)),
    };
    let Ok(id) = session.id.parse::<sigo_types::id::CliSessionId>() else {
        return Found::Unreadable(Unreadable::Because(UNREADABLE));
    };
    Found::Open(Box::new(Conversation {
        id: id.clone(),
        started_at: 0,
        source: Source {
            path: path.clone(),
            parser: Box::new(|| Box::new(|_| Line::Ignored)),
            first_line_counts: false,
            before: None,
            table: Some(Box::new(Records::new(path.clone(), id))),
        },
        permission: Some(PermissionReport {
            path: path.clone(),
            read: transcript::permission,
        }),
        plan: None,
        subagents: None,
        watch: vec![path.with_extension("db-wal"), path],
    }))
}

/// The line below the message field names the model. A dialog covers it, so the last one stays.
#[derive(Default)]
struct OpenCodeSettings {
    model: String,
}

impl Settings for OpenCodeSettings {
    fn now(&mut self, screen: &Screen) -> Vec<Setting> {
        if let Some(model) = screen::model(screen) {
            self.model = model;
        }
        vec![Setting {
            id: "model",
            value: self.model.clone(),
        }]
    }

    /// `OpenCode` has no command that takes a model, so the person chooses in its own list.
    fn choices(&mut self, _: &str, _: &tokio_util::sync::CancellationToken) -> Choices {
        Choices::Known(Vec::new(), "/models")
    }

    fn change(
        &mut self,
        _: &str,
        _: &str,
        _: &tokio_util::sync::CancellationToken,
    ) -> Option<Change> {
        None
    }
}

#[cfg(test)]
mod tests;
