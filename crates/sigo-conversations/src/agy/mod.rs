//! Antigravity (`agy`): where its conversations, settings and limits are (ADR-0102).

mod commands;
pub(crate) mod resolve;
pub(crate) mod skills;
pub(crate) mod transcript;

use std::fs;
use std::io::{BufRead as _, BufReader, Read as _};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tokio_util::sync::CancellationToken;

use crate::chat::ChatChoice;
use serde_json::Value;

use self::resolve::{
    agy_transcript_path, detect_agy_version, find_agy_lock_for_pid, resolve_agy_binary, run_agy,
};
use self::transcript::AgyLineParser;
use crate::ANTIGRAVITY_APP;
use crate::adapter::{
    Adapter, AdapterPaths, Change, Choices, Conversation, Found, Setting, Settings, TerminalFacts,
    Unreadable, VersionRange,
};
use crate::constants::truncate_chars;
use crate::keys::{Completes, KeyFacts, OwnWords, Refusal};
use crate::limits::{Reading, Window};
use crate::log::{Line, Source};
use crate::look::{Field, ScreenFacts};
use crate::model::{Entry, MessageKind};
use crate::paint::Screen;
use crate::words;

const FIRST_PROMPT_MAX_BYTES: u64 = 4 * 1024 * 1024;
const FIRST_PROMPT_MAX_CHARS: usize = 80;

/// The first line the user wrote in the Antigravity session that `pid` runs, short enough for a name.
pub async fn agy_first_prompt(agy_home: &Path, pid: Option<u32>) -> Option<String> {
    let pid = pid?;
    let home = agy_home.to_owned();
    crate::worker::run(&CancellationToken::new(), move |_| first_prompt(&home, pid))
        .await
        .flatten()
}

fn first_prompt(agy_home: &Path, pid: u32) -> Option<String> {
    let id = find_agy_lock_for_pid(pid, agy_home).ok()??;
    let conversation_id = id.parse().ok()?;
    let full = agy_transcript_path(agy_home, &conversation_id);
    if let Some(prompt) = first_prompt_from_transcript(&full) {
        return Some(prompt);
    }
    let compact = full.with_file_name("transcript.jsonl");
    first_prompt_from_transcript(&compact)
}

fn first_prompt_from_transcript(path: &Path) -> Option<String> {
    let transcript = fs::File::open(path).ok()?;
    let mut parser = AgyLineParser::default();
    BufReader::new(transcript.take(FIRST_PROMPT_MAX_BYTES))
        .lines()
        .map_while(Result::ok)
        .find_map(|line| {
            let Line::Entries { entries, .. } = parser.parse(&line) else {
                return None;
            };
            entries.into_iter().find_map(|entry| match entry {
                Entry::Message(message) if message.kind == MessageKind::User => {
                    let first = message
                        .text
                        .lines()
                        .map(str::trim)
                        .find(|line| !line.is_empty())?;
                    Some(truncate_chars(first, FIRST_PROMPT_MAX_CHARS))
                }
                _ => None,
            })
        })
}

pub(crate) static ADAPTER: Adapter = Adapter {
    app: ANTIGRAVITY_APP,
    name: "Antigravity",
    versions: VersionRange {
        from: [1, 5, 32],
        below: [1, 7, 0],
    },
    screen: ScreenFacts {
        field: Field::Marked,
        marks: &['>', '\u{276f}'],
        examples: &[],
        suggests: false,
        command_box: Some(("Requesting permission for:", "Run this command?")),
    },
    keys: KeyFacts {
        focus: None,
        own_words: OwnWords::OpensField,
        refusal: Refusal::Tab,
        stop: Some("esc"),
        hands_back: false,
        completes: Completes::Nothing,
    },
    find,
    past: |_, _| None,
    commands: commands::list,
    places: commands::places,
    settings: |terminal, paths| {
        Box::new(AgySettings {
            file: paths.agy_home.join("settings.json"),
            binary: resolve_agy_binary(&terminal.argv),
            catalog: None,
            now: None,
        })
    },
    limits,
    limits_every: Some(Duration::from_mins(5)),
    folder: None,
    permission_mode: |_| None,
    asks_silently: true,
};

/// The lock its process holds names the conversation. It is asked for every time, because `/clear`
/// and `/resume` change it.
fn find(terminal: &TerminalFacts, paths: &AdapterPaths, stops: &CancellationToken) -> Found {
    let Some(pid) = terminal.pid else {
        return Found::NotStarted;
    };
    if !detect_agy_version(&terminal.argv, stops)
        .is_some_and(|version| ADAPTER.versions.contains(&version))
    {
        return Found::Unreadable(Unreadable::NewerThanKnown);
    }
    let Ok(Some(id)) = find_agy_lock_for_pid(pid, &paths.agy_home) else {
        return Found::NotStarted;
    };
    let Ok(conversation_id) = id.parse() else {
        return Found::NotStarted;
    };
    let path = agy_transcript_path(&paths.agy_home, &conversation_id);
    Found::Open(Box::new(Conversation {
        id: conversation_id,
        started_at: 0,
        source: Source {
            path: path.clone(),
            parser: Box::new(|| {
                let mut parser = AgyLineParser::default();
                Box::new(move |line| parser.parse(line))
            }),
            first_line_counts: false,
            before: None,
            table: None,
        },
        permission: None,
        plan: None,
        subagents: None,
        watch: vec![path, paths.agy_home.join("presence")],
    }))
}

const LEVELS: &[&str] = &["none", "low", "medium", "high", "xhigh", "max"];

struct AgySettings {
    file: PathBuf,
    binary: Option<PathBuf>,
    /// What `agy models` printed.
    catalog: Option<Vec<Model>>,
    /// The model and the level the screen showed last. A dialog hides the line that says it.
    now: Option<(String, String)>,
}

/// One model with one level: `gemini-4-neon-high` is `Gemini 4 Neon (High)`.
#[derive(Debug, Clone, PartialEq)]
struct Model {
    slug: String,
    name: String,
    level: String,
}

/// `Gemini 4 Neon (High)` is the model `Gemini 4 Neon` at `high`.
fn split_level(name: &str) -> (&str, String) {
    name.rsplit_once(" (")
        .and_then(|(model, level)| {
            let level = level.strip_suffix(')')?.to_lowercase();
            LEVELS.contains(&level.as_str()).then_some((model, level))
        })
        .unwrap_or((name, String::new()))
}

fn read_models(printed: &str) -> Vec<Model> {
    printed
        .lines()
        .filter_map(|line| {
            // Up to 1.5 the columns are padded with spaces, since 1.6 a tab stands between them.
            let line = line.trim();
            let (slug, name) = line.split_once('\t').or_else(|| line.split_once("  "))?;
            let plain = !slug.is_empty()
                && slug
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'));
            let (name, level) = split_level(name.trim());
            plain.then(|| Model {
                slug: slug.to_owned(),
                name: name.to_owned(),
                level,
            })
        })
        .collect()
}

/// `auto · Gemini Neon · high`, the end of the line under the message field.
fn read_model_line(screen: &Screen) -> Option<(String, String)> {
    let texts = screen.texts();
    let line = texts.iter().rfind(|line| !line.trim().is_empty())?;
    let mut parts = line.trim().rsplit(" \u{b7} ");
    let level = parts.next()?;
    let model = parts.next()?;
    LEVELS
        .contains(&level)
        .then(|| (model.trim().to_owned(), level.to_owned()))
}

impl AgySettings {
    fn catalog(&mut self, stops: &CancellationToken) -> Vec<Model> {
        if self.catalog.is_none() {
            self.catalog = self
                .binary
                .as_deref()
                .and_then(|binary| run_agy(binary, &["models"], Duration::from_secs(10), stops))
                .map(|printed| read_models(&printed))
                .filter(|models| !models.is_empty());
        }
        self.catalog.clone().unwrap_or_default()
    }

    /// The levels of one model, the lowest first.
    fn levels(models: &[Model], name: &str) -> Vec<Model> {
        let mut levels: Vec<Model> = models
            .iter()
            .filter(|model| model.name == name)
            .cloned()
            .collect();
        levels.sort_by_key(|model| LEVELS.iter().position(|level| *level == model.level));
        levels
    }
}

impl Settings for AgySettings {
    fn now(&mut self, screen: &Screen) -> Vec<Setting> {
        if let Some(now) = read_model_line(screen) {
            self.now = Some(now);
        } else if self.now.is_none() {
            // An older version does not say it on the screen.
            self.now = fs::read_to_string(&self.file)
                .ok()
                .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                .and_then(|settings| {
                    let (model, level) = split_level(settings.get("model")?.as_str()?);
                    Some((model.to_owned(), level))
                });
        }
        let (model, level) = self.now.clone().unwrap_or_default();
        vec![
            Setting {
                id: "model",
                value: model,
            },
            Setting {
                id: "effort",
                value: words::effort(&level),
            },
        ]
    }

    fn choices(&mut self, setting: &str, stops: &CancellationToken) -> Choices {
        let models = self.catalog(stops);
        let (now, level) = self.now.clone().unwrap_or_default();
        let choices = if setting == "model" {
            let mut choices: Vec<ChatChoice> = Vec::new();
            for model in &models {
                if !choices.iter().any(|choice| choice.id == model.name) {
                    choices.push(ChatChoice {
                        id: model.name.clone(),
                        label: model.name.clone(),
                        description: String::new(),
                        current: model.name == now,
                    });
                }
            }
            choices
        } else {
            Self::levels(&models, &now)
                .into_iter()
                .filter(|model| !model.level.is_empty())
                .map(|model| ChatChoice {
                    label: words::effort(&model.level),
                    description: String::new(),
                    current: model.level == level,
                    id: model.level,
                })
                .collect()
        };
        Choices::Known(choices, "/model")
    }

    fn change(&mut self, setting: &str, choice: &str, stops: &CancellationToken) -> Option<Change> {
        if setting == "effort" {
            return LEVELS
                .contains(&choice)
                .then(|| Change::Type(format!("/effort {choice}")));
        }
        let level = self.now.as_ref().map(|(_, level)| level.clone());
        let models = Self::levels(&self.catalog(stops), choice);
        // The level stays when the new model has it.
        let model = models
            .iter()
            .find(|model| Some(&model.level) == level.as_ref())
            .or_else(|| models.first())?;
        (setting == "model").then(|| Change::Type(format!("/model {}", model.slug)))
    }
}

/// Set when asking for the limits cost a model turn, which it must never do again.
static ASKING_COSTS: AtomicBool = AtomicBool::new(false);

fn limits(
    terminal: &TerminalFacts,
    _: &AdapterPaths,
    _: &Path,
    stops: &CancellationToken,
) -> Option<Reading> {
    if ASKING_COSTS.load(Ordering::Relaxed) {
        return None;
    }
    let binary = resolve_agy_binary(&terminal.argv)?;
    let args = [
        "-p",
        "/usage",
        "--output-format",
        "json",
        "--print-timeout",
        "20s",
    ];
    let printed = run_agy(&binary, &args, Duration::from_secs(30), stops)?;
    match read_usage(&printed) {
        Usage::Cost => {
            ASKING_COSTS.store(true, Ordering::Relaxed);
            None
        }
        Usage::Groups(groups) if !groups.is_empty() => Some(Reading {
            at: words::system_ms(std::time::SystemTime::now()),
            groups,
            ..Reading::default()
        }),
        Usage::Groups(_) => None,
    }
}

#[derive(Debug, PartialEq)]
enum Usage {
    /// It was sent to a model as a message.
    Cost,
    Groups(Vec<(String, Vec<Window>)>),
}

fn read_usage(printed: &str) -> Usage {
    let Some(report) = printed
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line.trim()).ok())
        .find(Value::is_object)
    else {
        return Usage::Groups(Vec::new());
    };
    let turned = report
        .get("num_turns")
        .and_then(Value::as_f64)
        .is_some_and(|turns| turns > 0.0);
    let talked = report
        .get("conversation_id")
        .and_then(Value::as_str)
        .is_some_and(|id| !id.is_empty());
    if turned || talked {
        return Usage::Cost;
    }
    let array =
        |value: Option<&Value>| value.and_then(Value::as_array).cloned().unwrap_or_default();
    let window = |bucket: &Value| {
        if bucket.get("disabled").and_then(Value::as_bool) == Some(true) {
            return None;
        }
        let left = bucket.get("remaining_fraction")?.as_f64()?;
        Some(Window {
            minutes: match bucket.get("window").and_then(Value::as_str) {
                Some("5h") => 300,
                Some("weekly") => 10_080,
                _ => 0,
            },
            used: ((1.0 - left) * 100.0).round(),
            resets_at: words::at_ms(bucket.get("reset_time").and_then(Value::as_str)),
        })
    };
    Usage::Groups(
        array(report.pointer("/command/data/groups"))
            .iter()
            .filter_map(|group| {
                let windows: Vec<Window> = array(group.get("buckets"))
                    .iter()
                    .filter_map(window)
                    .collect();
                let name = group
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                (!windows.is_empty()).then(|| (name.to_owned(), windows))
            })
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_change_keeps_the_level_where_the_model_has_it() {
        let printed = include_str!("../../tests/fixtures/conversations/agy/1.5.32/models.txt");
        let mut settings = AgySettings {
            file: PathBuf::new(),
            binary: None,
            catalog: Some(read_models(printed)),
            now: None,
        };
        let shown = settings.now(&Screen::parse(
            ">\r\n? for shortcuts      auto \u{b7} Gemini 4 Neon \u{b7} xhigh\r\n",
        ));
        assert_eq!(
            shown.iter().map(|s| s.value.as_str()).collect::<Vec<_>>(),
            ["Gemini 4 Neon", "Extra high"]
        );
        let Choices::Known(levels, _) = settings.choices("effort", &CancellationToken::new())
        else {
            panic!("they are known");
        };
        assert_eq!(
            levels.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
            ["low", "medium", "high", "xhigh"]
        );
        let typed = |text: &str| Some(Change::Type(text.to_owned()));
        assert_eq!(
            settings.change("model", "Gemini 4 Hydrogen", &CancellationToken::new()),
            typed("/model gemini-4-hydrogen-xhigh")
        );
        assert_eq!(
            settings.change("model", "Gemini 4 Carbon", &CancellationToken::new()),
            typed("/model gemini-4-carbon-low")
        );
        assert_eq!(
            settings.change("model", "Nothing", &CancellationToken::new()),
            None
        );
        assert_eq!(
            settings.change("effort", "low", &CancellationToken::new()),
            typed("/effort low")
        );
        assert_eq!(
            settings.change("effort", "low; x", &CancellationToken::new()),
            None
        );
    }

    #[test]
    fn a_tab_between_the_columns_is_read_too() {
        let printed = include_str!("../../tests/fixtures/conversations/agy/1.6.4/models.txt");
        let mut settings = AgySettings {
            file: PathBuf::new(),
            binary: None,
            catalog: Some(read_models(printed)),
            now: None,
        };
        settings.now(&Screen::parse(
            ">\r\n? for shortcuts      auto \u{b7} Gemini Neon \u{b7} high\r\n",
        ));
        let mut current = |setting| {
            let Choices::Known(choices, _) = settings.choices(setting, &CancellationToken::new())
            else {
                panic!("they are known");
            };
            let current = choices.iter().find(|choice| choice.current);
            (choices.len(), current.map(|choice| choice.id.clone()))
        };
        assert_eq!(current("model"), (8, Some("Gemini Neon".to_owned())));
        assert_eq!(current("effort"), (4, Some("high".to_owned())));
    }

    #[test]
    fn usage_that_cost_a_turn_is_told_apart() {
        let report = r#"{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini","buckets":[{"window":"5h","remaining_fraction":0.72,"reset_time":"2026-12-25T10:00:00Z"},{"window":"weekly","disabled":true,"remaining_fraction":0.1}]}]}},"num_turns":0}"#;
        assert_eq!(
            read_usage(report),
            Usage::Groups(vec![(
                "Gemini".to_owned(),
                vec![Window {
                    minutes: 300,
                    used: 28.0,
                    resets_at: 1_798_192_800_000,
                }]
            )])
        );
        assert_eq!(
            read_usage(&report.replace("\"num_turns\":0", "\"num_turns\":1")),
            Usage::Cost
        );
        assert_eq!(read_usage("nothing"), Usage::Groups(Vec::new()));
    }

    #[test]
    fn extracts_first_user_prompt_from_agy_transcript() {
        let dir = std::env::temp_dir().join(format!("sigo-agy-prompt-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("transcript_full.jsonl");
        fs::write(
            &file,
            concat!(
                r#"{"type":"SYSTEM_MESSAGE","step_index":0,"content":"system"}"#,
                "\n",
                r#"{"type":"USER_INPUT","step_index":1,"content":"<USER_REQUEST>\nFix Antigravity tab title fallback\nSecond line ignored\n</USER_REQUEST>"}"#,
                "\n",
                r#"{"type":"USER_INPUT","step_index":2,"content":"<USER_REQUEST>\nLater message\n</USER_REQUEST>"}"#,
                "\n"
            ),
        )
        .unwrap();
        assert_eq!(
            first_prompt_from_transcript(&file).as_deref(),
            Some("Fix Antigravity tab title fallback")
        );
        let _ = fs::remove_dir_all(&dir);
    }
}
