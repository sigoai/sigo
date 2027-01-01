//! Pi: what the extension that Sigo starts it with says about its conversation (ADR-0102).
//!
//! Pi hides its arguments and closes its session file after each write, so nothing outside of it tells which conversation
//! a terminal shows.

mod commands;
pub(crate) mod transcript;

use std::path::{Path, PathBuf};

use serde_json::Value;

use self::transcript::PiLineParser;
use crate::adapter::{
    Adapter, AdapterPaths, Change, Choices, Conversation, Found, Setting, Settings, TerminalFacts,
    Unreadable, VersionRange,
};
use crate::chat::ChatChoice;
use crate::hooks::is_valid_chat_token;
use crate::keys::{Completes, KeyFacts, OwnWords, Refusal};
use crate::log::Source;
use crate::look::{Field, ScreenFacts};
use crate::paint::Screen;
use crate::words;
use crate::{PI_APP, PI_CHAT_LABEL};

/// Pi loads it with `-e`, which changes none of the person's settings.
pub(crate) const REPORT_EXTENSION: &str = include_str!("report.js");

const NOT_FROM_SIGO: &str = "Sigo can only show a conversation of Pi that was started from Sigo. You can answer and write here as always.";
const NOT_SAVED: &str = "Pi does not save this conversation, so Sigo cannot show it.";

pub(crate) static ADAPTER: Adapter = Adapter {
    app: PI_APP,
    name: "Pi",
    versions: VersionRange {
        from: [1, 5, 2],
        below: [2, 0, 0],
    },
    screen: ScreenFacts {
        field: Field::BetweenRules,
        marks: &['\u{2192}'],
        examples: &[],
        suggests: false,
        command_box: None,
    },
    keys: KeyFacts {
        focus: None,
        own_words: OwnWords::Anywhere,
        refusal: Refusal::Message,
        stop: None,
        hands_back: false,
        completes: Completes::Nothing,
    },
    find,
    past: |_, _| None,
    commands: commands::list,
    places: |_, paths| vec![paths.reports.clone()],
    settings: |terminal, paths| Box::new(PiSettings(report_path(terminal, paths))),
    limits: |_, _, _, _| None,
    limits_every: None,
    folder: None,
    permission_mode: |_| None,
    asks_silently: false,
};

/// The extension of one launch. It writes its report next to itself.
pub(crate) fn extension_path(reports: &Path, token: &str) -> Option<PathBuf> {
    is_valid_chat_token(token).then(|| reports.join(format!("pi-{token}.js")))
}

fn report_path(terminal: &TerminalFacts, paths: &AdapterPaths) -> Option<PathBuf> {
    let extension = extension_path(&paths.reports, terminal.label(PI_CHAT_LABEL)?)?;
    Some(extension.with_extension("json"))
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

fn read_report(terminal: &TerminalFacts, paths: &AdapterPaths) -> Option<Value> {
    read_json(&report_path(terminal, paths)?)
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn find(
    terminal: &TerminalFacts,
    paths: &AdapterPaths,
    _: &tokio_util::sync::CancellationToken,
) -> Found {
    let Some(report) = report_path(terminal, paths) else {
        return Found::Unreadable(Unreadable::Because(NOT_FROM_SIGO));
    };
    let Some(says) = read_json(&report) else {
        return Found::NotStarted;
    };
    // Another Pi that somebody started later in the same terminal.
    if says.get("pid").and_then(Value::as_u64) != terminal.pid.map(u64::from) {
        return Found::Unreadable(Unreadable::Because(NOT_FROM_SIGO));
    }
    if !ADAPTER.versions.contains(text(&says, "version")) {
        return Found::Unreadable(Unreadable::NewerThanKnown);
    }
    let Ok(id) = text(&says, "id").parse() else {
        return Found::NotStarted;
    };
    let path = PathBuf::from(text(&says, "file"));
    if !path.is_absolute() {
        return Found::Unreadable(Unreadable::Because(NOT_SAVED));
    }
    Found::Open(Box::new(Conversation {
        id,
        started_at: 0,
        source: Source {
            path: path.clone(),
            parser: Box::new(|| {
                let mut parser = PiLineParser::default();
                Box::new(move |line| parser.parse(line))
            }),
            first_line_counts: true,
            before: None,
            table: None,
        },
        permission: None,
        plan: None,
        subagents: None,
        watch: vec![path, report],
    }))
}

/// Reads the report of its terminal.
struct PiSettings(Option<PathBuf>);

impl PiSettings {
    fn report(&self) -> Value {
        self.0.as_deref().and_then(read_json).unwrap_or_default()
    }

    /// The levels of the model in use; none when it does not think.
    fn levels(report: &Value) -> Vec<&str> {
        let levels = report.get("levels").and_then(Value::as_array);
        let levels: Vec<&str> = levels
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        if levels.len() > 1 { levels } else { Vec::new() }
    }
}

impl Settings for PiSettings {
    fn now(&mut self, _: &Screen) -> Vec<Setting> {
        let report = self.report();
        let model = report.get("model").map_or("", |model| text(model, "name"));
        let level = if Self::levels(&report).is_empty() {
            ""
        } else {
            text(&report, "level")
        };
        vec![
            Setting {
                id: "model",
                value: model.to_owned(),
            },
            Setting {
                id: "effort",
                value: words::effort(level),
            },
        ]
    }

    fn choices(&mut self, setting: &str, _: &tokio_util::sync::CancellationToken) -> Choices {
        let report = self.report();
        if setting == "effort" {
            let now = text(&report, "level");
            let choice = |level: &str| ChatChoice {
                id: level.to_owned(),
                label: words::effort(level),
                description: String::new(),
                current: level == now,
            };
            let levels = Self::levels(&report).into_iter().map(choice).collect();
            return Choices::Known(levels, "/thinking");
        }
        let now = report.get("model").map_or("", |model| text(model, "id"));
        let models = report.get("models").and_then(Value::as_array);
        let choice = |model: &Value| {
            let id = text(model, "id");
            ChatChoice {
                id: id.to_owned(),
                label: text(model, "name").to_owned(),
                // The same model of two providers has one name.
                description: id
                    .split_once('/')
                    .map_or("", |(provider, _)| provider)
                    .to_owned(),
                current: id == now,
            }
        };
        Choices::Known(models.into_iter().flatten().map(choice).collect(), "/model")
    }

    fn change(
        &mut self,
        setting: &str,
        choice: &str,
        stops: &tokio_util::sync::CancellationToken,
    ) -> Option<Change> {
        let Choices::Known(known, command) = self.choices(setting, stops) else {
            return None;
        };
        // Pi opens its own list for a name it does not know.
        known
            .iter()
            .any(|known| known.id == choice)
            .then(|| Change::Type(format!("{command} {choice}")))
    }
}

#[cfg(test)]
mod tests;
