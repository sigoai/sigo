//! Codex: where its conversations, settings and limits are (ADR-0102).

mod commands;
mod history;
pub(crate) mod transcript;

use std::fs;
use std::io::{Read as _, Seek as _, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use crate::chat::ChatChoice;
use serde_json::Value;

use self::history::{codex_base_history, find_rollout, read_first_line};
use self::transcript::{
    CodexLineParser, codex_permission_entry, codex_permission_mode, codex_session_meta,
};
use crate::adapter::{
    Adapter, AdapterPaths, Change, Choices, Conversation, Found, Past, PermissionReport, Setting,
    Settings, TerminalFacts, Unreadable, VersionRange, names_a_file,
};
use crate::claude::transcript::parse_todo_plan;
use crate::hooks::{codex_permission_path, codex_plan_path, read_permission_report};
use crate::keys::{Completes, KeyFacts, OwnWords, Refusal};
use crate::limits::{Reading, Window, seconds};
use crate::log::Source;
use crate::look::{Field, ScreenFacts};
use crate::model::PlanEntry;
use crate::paint::Screen;
use crate::proc_files::open_files_for_pid;
use crate::words;
use crate::{CODEX_APP, CODEX_CHAT_LABEL};
use sigo_types::id::CliSessionId;
use sigo_types::time::{UnixMs, format_rfc3339_millis};

pub(crate) static ADAPTER: Adapter = Adapter {
    app: CODEX_APP,
    name: "Codex",
    versions: VersionRange {
        from: [0, 174, 0],
        below: [1, 0, 0],
    },
    screen: ScreenFacts {
        field: Field::Marked,
        // It marks its field with the second one at Ultra effort.
        marks: &['\u{203a}', '\u{bb}'],
        examples: &[],
        suggests: false,
        command_box: None,
    },
    keys: KeyFacts {
        focus: Some("shift+left"),
        own_words: OwnWords::Anywhere,
        refusal: Refusal::Message,
        stop: None,
        hands_back: false,
        completes: Completes::Anything,
    },
    find,
    past,
    commands: commands::list,
    places: commands::places,
    settings: |_, paths| {
        Box::new(CodexSettings {
            catalog: paths.codex_home.join("models_cache.json"),
            now: None,
        })
    },
    limits,
    limits_every: None,
    folder: Some(|line| line.pointer("/payload/cwd")?.as_str()),
    permission_mode: codex_permission_mode,
    asks_silently: false,
};

/// The rollout its process holds open; what the hook wrote is second best.
fn find(
    terminal: &TerminalFacts,
    paths: &AdapterPaths,
    _: &tokio_util::sync::CancellationToken,
) -> Found {
    let sessions = fs::canonicalize(paths.codex_home.join("sessions")).ok();
    let open = terminal
        .pid
        .and_then(|pid| open_files_for_pid(pid).ok())
        .unwrap_or_default();
    let token = terminal.label(CODEX_CHAT_LABEL);
    let permission = token.and_then(|token| codex_permission_path(&paths.reports, token));
    let plan = token.and_then(|token| codex_plan_path(&paths.reports, token));
    let rollout = sessions
        .and_then(|sessions| newest_rollout(open, &sessions))
        .or_else(|| reported_rollout(permission.as_deref()?));
    let Some(path) = rollout else {
        return if terminal.pid.is_none() || runs_without_daemon(&terminal.argv) {
            Found::NotStarted
        } else {
            Found::Unreadable(Unreadable::Because(
                "Codex runs in its daemon mode, where Sigo cannot tell which conversation this is. Start it from Sigo, or run codex --no-daemon.",
            ))
        };
    };
    let head = read_first_line(&path).unwrap_or_default();
    if head.is_empty() {
        return Found::NotStarted;
    }
    let Some(meta) = codex_session_meta(&head) else {
        return Found::Unreadable(Unreadable::Because(
            "Sigo could not read this conversation of Codex.",
        ));
    };
    if meta
        .version
        .as_deref()
        .is_some_and(|version| !ADAPTER.versions.contains(version))
    {
        return Found::Unreadable(Unreadable::NewerThanKnown);
    }
    let mut watch = vec![path.clone()];
    watch.extend(permission.clone());
    watch.extend(plan.clone());
    let plan = plan.and_then(|report| reported_plan(&report, &path));
    Found::Open(Box::new(Conversation {
        id: meta.id,
        started_at: 0,
        source: source(path),
        permission: permission.map(|path| PermissionReport {
            path,
            read: |path, session, _| read_permission_report(path, session, codex_permission_entry),
        }),
        plan,
        subagents: None,
        watch,
    }))
}

fn source(path: PathBuf) -> Source {
    Source {
        path,
        parser: Box::new(|| {
            let mut parser = CodexLineParser::new();
            Box::new(move |line| parser.parse(line))
        }),
        first_line_counts: true,
        before: Some(|path| codex_base_history(path, 0)),
        table: None,
    }
}

fn past(paths: &AdapterPaths, id: &CliSessionId) -> Option<Past> {
    names_a_file(id).then_some(())?;
    let sessions = paths.codex_home.join("sessions");
    Some(Past {
        source: source(find_rollout(&sessions, id.as_str())?),
        subagents: None,
    })
}

/// The newest plan, when this conversation made it: after `/new` the file still has the one of the conversation before.
fn reported_plan(report: &Path, rollout: &Path) -> Option<PlanEntry> {
    let made = fs::metadata(report).ok()?.modified().ok()?;
    let report: Value = serde_json::from_str(&fs::read_to_string(report).ok()?).ok()?;
    let from = Path::new(report.get("transcript_path")?.as_str()?);
    if from.file_name() != rollout.file_name() {
        return None;
    }
    parse_todo_plan(
        "codex-plan".to_owned(),
        report.pointer("/tool_input/plan")?,
        Some(format_rfc3339_millis(UnixMs(words::system_ms(made)))),
    )
}

fn reported_rollout(report: &Path) -> Option<PathBuf> {
    let report: Value = serde_json::from_str(&fs::read_to_string(report).ok()?).ok()?;
    let path = report.get("transcript_path")?.as_str()?;
    path.starts_with('/').then(|| PathBuf::from(path))
}

/// Sigo's launch flag, on Codex itself or inside the login shell that Sigo starts it with.
fn runs_without_daemon(argv: &[String]) -> bool {
    argv.iter().any(|arg| arg == "--no-daemon")
        || (argv.get(3).is_some_and(|arg| arg == "sigo-agent")
            && argv.get(4).is_some_and(|command| {
                command
                    .split_whitespace()
                    .any(|word| word.trim_matches(['\'', '"']) == "--no-daemon")
            }))
}

fn is_rollout(path: &Path) -> bool {
    path.extension().is_some_and(|ext| ext == "jsonl")
        && path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.starts_with("rollout-"))
}

/// `rollout-<time>-<id>.jsonl`: the name sorts by when the conversation began. After `/new` the
/// process may still hold the one before. It also holds those of its subagents, which begin later.
fn newest_rollout(mut paths: Vec<PathBuf>, sessions: &Path) -> Option<PathBuf> {
    paths.retain(|path| path.starts_with(sessions) && is_rollout(path));
    paths.sort_by(|a, b| b.file_name().cmp(&a.file_name()));
    paths.into_iter().find(|path| !is_subagent(path))
}

fn is_subagent(rollout: &Path) -> bool {
    read_first_line(rollout)
        .and_then(|head| codex_session_meta(&head))
        .is_some_and(|meta| meta.subagent)
}

/// Codex keeps its model catalog here, with the levels each model takes.
struct CodexSettings {
    catalog: PathBuf,
    /// The model and the level the screen showed last. A menu can hide the line that says it.
    now: Option<(String, String)>,
}

struct Model {
    slug: String,
    name: String,
    description: String,
    levels: Vec<(String, String)>,
}

impl CodexSettings {
    fn models(&self) -> Vec<Model> {
        let catalog = fs::read_to_string(&self.catalog)
            .ok()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok());
        let text = |value: &Value, key: &str| {
            value
                .get(key)
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned()
        };
        let list = |value: &Value, key: &str| {
            value
                .get(key)
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default()
        };
        let mut models: Vec<(i64, Model)> = catalog
            .map(|catalog| list(&catalog, "models"))
            .unwrap_or_default()
            .iter()
            .filter(|model| text(model, "visibility") != "hide" && is_word(&text(model, "slug")))
            .map(|model| {
                let order = model.get("priority").and_then(Value::as_i64).unwrap_or(0);
                let levels = list(model, "supported_reasoning_levels")
                    .iter()
                    .map(|level| (text(level, "effort"), text(level, "description")))
                    .filter(|(level, _)| is_word(level))
                    .collect();
                let model = Model {
                    slug: text(model, "slug"),
                    name: text(model, "display_name"),
                    description: text(model, "description"),
                    levels,
                };
                (order, model)
            })
            .collect();
        models.sort_by_key(|(order, _)| *order);
        models.into_iter().map(|(_, model)| model).collect()
    }

    fn current<'a>(&self, models: &'a [Model]) -> Option<&'a Model> {
        let (name, _) = self.now.as_ref()?;
        models
            .iter()
            .find(|model| model.name == *name || model.slug == *name)
    }
}

/// It becomes part of a command, so it is one plain word.
fn is_word(text: &str) -> bool {
    !text.is_empty()
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

const LEVELS: &[&str] = &[
    "none",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
    "ultra",
    "persistent",
];

/// `GPT-6.3-Astra low · ~/work/app`, the line under the message field.
fn read_model_line(screen: &Screen) -> Option<(String, String)> {
    screen.texts().iter().rev().find_map(|line| {
        let (model, _) = line.trim().split_once(" \u{b7} ")?;
        let (name, level) = model.rsplit_once(' ')?;
        LEVELS
            .contains(&level)
            .then(|| (name.trim().to_owned(), level.to_owned()))
    })
}

impl Settings for CodexSettings {
    fn now(&mut self, screen: &Screen) -> Vec<Setting> {
        if let Some(now) = read_model_line(screen) {
            self.now = Some(now);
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

    fn choices(&mut self, setting: &str, _: &tokio_util::sync::CancellationToken) -> Choices {
        let models = self.models();
        let current = self.current(&models);
        let choices = if setting == "model" {
            models
                .iter()
                .map(|model| ChatChoice {
                    id: model.slug.clone(),
                    label: model.name.clone(),
                    description: model.description.clone(),
                    current: current.is_some_and(|now| now.slug == model.slug),
                })
                .collect()
        } else {
            let now = self.now.as_ref().map(|(_, level)| level.as_str());
            current
                .map(|model| model.levels.as_slice())
                .unwrap_or_default()
                .iter()
                .map(|(level, description)| ChatChoice {
                    id: level.clone(),
                    label: words::effort(level),
                    description: description.clone(),
                    current: now == Some(level),
                })
                .collect()
        };
        Choices::Known(choices, "/model")
    }

    fn change(
        &mut self,
        setting: &str,
        choice: &str,
        _: &tokio_util::sync::CancellationToken,
    ) -> Option<Change> {
        let models = self.models();
        let level = self.now.as_ref().map(|(_, level)| level.as_str());
        let (model, level) = match setting {
            "model" => {
                let model = models.iter().find(|model| model.slug == choice)?;
                // The level stays when the new model has it.
                let kept = model.levels.iter().find(|(l, _)| Some(l.as_str()) == level);
                (model, kept.map(|(level, _)| level.as_str()))
            }
            "effort" => {
                let model = self.current(&models)?;
                let (level, _) = model.levels.iter().find(|(level, _)| level == choice)?;
                (model, Some(level.as_str()))
            }
            _ => return None,
        };
        Some(Change::Type(match level {
            Some(level) => format!("/model {} --reasoning={level}", model.slug),
            None => format!("/model {}", model.slug),
        }))
    }
}

/// How many conversations are searched for limits when this one has none yet.
const LIMIT_FILES: usize = 8;
const LIMIT_TAIL_BYTES: u64 = 512 * 1024;

fn limits(
    _: &TerminalFacts,
    paths: &AdapterPaths,
    transcript: &Path,
    _: &tokio_util::sync::CancellationToken,
) -> Option<Reading> {
    let own = read_limits(transcript).map(|own| Reading { own: true, ..own });
    own.or_else(|| {
        recent_rollouts(&paths.codex_home.join("sessions"))
            .iter()
            .find_map(|path| read_limits(path))
    })
}

/// The rollouts written to last. A conversation stays in the folder of the day it began, so every
/// folder is looked at, but no file is opened.
fn recent_rollouts(sessions: &Path) -> Vec<PathBuf> {
    fn walk(dir: &Path, depth: usize, found: &mut Vec<(SystemTime, PathBuf)>) {
        for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
            let path = entry.path();
            if depth > 0 {
                walk(&path, depth - 1, found);
            } else if is_rollout(&path)
                && let Ok(at) = entry.metadata().and_then(|meta| meta.modified())
            {
                found.push((at, path));
            }
        }
    }
    let mut found = Vec::new();
    walk(sessions, 3, &mut found);
    found.sort_by(|a, b| b.cmp(a));
    found.truncate(LIMIT_FILES);
    found.into_iter().map(|(_, path)| path).collect()
}

fn read_limits(rollout: &Path) -> Option<Reading> {
    let mut file = fs::File::open(rollout).ok()?;
    let len = file.metadata().ok()?.len();
    file.seek(SeekFrom::Start(len.saturating_sub(LIMIT_TAIL_BYTES)))
        .ok()?;
    let mut tail = Vec::new();
    file.read_to_end(&mut tail).ok()?;
    String::from_utf8_lossy(&tail)
        .lines()
        .rev()
        .filter(|line| line.contains("\"token_count\""))
        .find_map(read_limit_line)
}

fn read_limit_line(line: &str) -> Option<Reading> {
    let line: Value = serde_json::from_str(line).ok()?;
    let limits = line.pointer("/payload/rate_limits")?;
    let windows: Vec<Window> = ["primary", "secondary"]
        .iter()
        .filter_map(|key| {
            let window = limits.get(*key)?;
            Some(Window {
                minutes: window
                    .get("window_minutes")
                    .and_then(Value::as_u64)
                    .and_then(|minutes| u32::try_from(minutes).ok())
                    .unwrap_or(0),
                used: window.get("used_percent")?.as_f64()?,
                resets_at: seconds(window.get("resets_at")),
            })
        })
        .collect();
    let has = |key: &str| {
        limits
            .pointer(key)
            .and_then(Value::as_bool)
            .unwrap_or(false)
    };
    (!windows.is_empty()).then(|| Reading {
        at: words::at_ms(line.get("timestamp").and_then(Value::as_str)),
        groups: vec![(String::new(), windows)],
        credits: has("/credits/has_credits") || has("/credits/unlimited"),
        from_another: false,
        own: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::log::tests::TestDir;

    #[test]
    fn knows_sigos_flag_on_codex_and_inside_the_login_shell() {
        let argv = |args: &[&str]| args.iter().map(|arg| (*arg).to_owned()).collect::<Vec<_>>();
        assert!(runs_without_daemon(&argv(&["codex", "--no-daemon"])));
        assert!(!runs_without_daemon(&argv(&["codex"])));
        assert!(!runs_without_daemon(&argv(&[
            "codex",
            "explain --no-daemon"
        ])));
        assert!(runs_without_daemon(&argv(&[
            "/bin/sh",
            "-c",
            "exec ...",
            "sigo-agent",
            "codex '--no-daemon' '-c' 'check_for_update_on_startup=false'",
        ])));
    }

    #[test]
    fn takes_the_newest_rollout_inside_the_sessions_folder() {
        let sessions = Path::new("/codex/sessions");
        let older = sessions.join("2026/12/17/rollout-2026-12-17T09-00-00-a.jsonl");
        let newer = sessions.join("2026/12/16/rollout-2026-12-17T10-30-00-b.jsonl");
        let picked = newest_rollout(
            vec![
                PathBuf::from("/tmp/rollout-2099-01-01T00-00-00-outside.jsonl"),
                newer.clone(),
                older,
                sessions.join("2026/12/17/not-a-rollout.jsonl"),
            ],
            sessions,
        );
        assert_eq!(picked, Some(newer));
    }

    #[test]
    fn passes_over_the_rollouts_of_subagents() {
        let sessions = TestDir::new();
        let write = |name: &str, source: &str| {
            let path = sessions.join(name);
            let head = format!(
                r#"{{"type":"session_meta","payload":{{"id":"{source}","thread_source":"{source}"}}}}"#
            );
            fs::write(&path, head + "\n").unwrap();
            path
        };
        let own = write("rollout-2026-12-28T08-59-24-a.jsonl", "user");
        let subagent = write("rollout-2026-12-28T09-03-36-b.jsonl", "subagent");
        assert_eq!(
            newest_rollout(vec![subagent, own.clone()], &sessions),
            Some(own)
        );
    }

    #[test]
    fn a_change_keeps_the_other_setting_where_the_model_has_it() {
        let dir = TestDir::new();
        let catalog = dir.join("models_cache.json");
        fs::write(
            &catalog,
            r#"{"models":[
                {"slug":"gpt-6-luna","display_name":"GPT-6-Luna","priority":9,"visibility":"list",
                 "supported_reasoning_levels":[{"effort":"low","description":"Fast"}]},
                {"slug":"gpt-6.3-astra","display_name":"GPT-6.3-Astra","priority":1,"visibility":"list",
                 "supported_reasoning_levels":[{"effort":"low"},{"effort":"high"}]},
                {"slug":"hidden","display_name":"Hidden","visibility":"hide"}]}"#,
        )
        .unwrap();
        let mut settings = CodexSettings { catalog, now: None };
        let shown = settings.now(&Screen::parse(
            "\u{203a} Ask Codex to do anything\r\n\r\n  GPT-6.3-Astra high \u{b7} ~/work/app\r\n",
        ));
        assert_eq!(
            shown.iter().map(|s| s.value.as_str()).collect::<Vec<_>>(),
            ["GPT-6.3-Astra", "High"]
        );
        let Choices::Known(models, _) =
            settings.choices("model", &tokio_util::sync::CancellationToken::new())
        else {
            panic!("the catalog names them");
        };
        assert_eq!(
            models
                .iter()
                .map(|c| (c.id.as_str(), c.current))
                .collect::<Vec<_>>(),
            [("gpt-6.3-astra", true), ("gpt-6-luna", false)]
        );
        let typed = |text: &str| Some(Change::Type(text.to_owned()));
        assert_eq!(
            settings.change("effort", "low", &tokio_util::sync::CancellationToken::new()),
            typed("/model gpt-6.3-astra --reasoning=low")
        );
        assert_eq!(
            settings.change(
                "model",
                "gpt-6-luna",
                &tokio_util::sync::CancellationToken::new()
            ),
            typed("/model gpt-6-luna")
        );
        assert_eq!(
            settings.change(
                "model",
                "gpt-6-luna; rm",
                &tokio_util::sync::CancellationToken::new()
            ),
            None
        );
        assert_eq!(
            settings.change("effort", "max", &tokio_util::sync::CancellationToken::new()),
            None
        );
    }

    #[test]
    fn a_plan_counts_in_the_conversation_that_made_it() {
        let dir = TestDir::new();
        let report = dir.join("plan.json");
        fs::write(
            &report,
            r#"{"hook_event_name":"PostToolUse","transcript_path":"/s/rollout-a.jsonl","tool_name":"update_plan","tool_input":{"plan":[{"step":"Read","status":"completed"},{"step":"Test","status":"in_progress"}]}}"#,
        )
        .unwrap();
        let plan = reported_plan(&report, Path::new("/s/rollout-a.jsonl")).unwrap();
        assert!(plan.replace && plan.at.is_some());
        let steps: Vec<_> = plan.tasks.iter().map(|task| task.text.as_deref()).collect();
        assert_eq!(steps, [Some("Read"), Some("Test")]);
        assert_eq!(
            reported_plan(&report, Path::new("/s/rollout-b.jsonl")),
            None
        );
    }

    /// Lines that Codex writes, without anything a person or a model said.
    #[test]
    fn a_limit_of_another_session_is_not_its_own() {
        const BEGAN: &str = r#"{"timestamp":"2026-12-25T01:00:00.000Z","type":"event_msg","payload":{"type":"task_started","model_context_window":258400}}"#;
        const USED_UP: &str = r#"{"timestamp":"2026-12-25T01:02:03.004Z","type":"event_msg","payload":{"type":"token_count","info":null,"rate_limits":{"limit_id":"codex","primary":{"used_percent":100.0,"window_minutes":300,"resets_at":1798171200},"secondary":{"used_percent":41.0,"window_minutes":10080,"resets_at":1798761600},"credits":{"has_credits":false,"unlimited":false}}}}"#;
        let home = TestDir::new();
        let sessions = home.join("sessions/2026/12/25");
        fs::create_dir_all(&sessions).unwrap();
        let other = sessions.join("rollout-2026-12-25T01-00-00-a.jsonl");
        let mine = sessions.join("rollout-2026-12-25T01-01-00-b.jsonl");
        fs::write(&other, format!("{BEGAN}\n{USED_UP}\n")).unwrap();
        fs::write(&mine, format!("{BEGAN}\n")).unwrap();
        let paths = AdapterPaths {
            claude_home: home.join("claude"),
            codex_home: home.to_path_buf(),
            agy_home: home.join("agy"),
            opencode_data: home.join("opencode"),
            opencode_config: home.join("opencode-config"),
            reports: home.join("reports"),
        };
        let read = || {
            let reading = limits(
                &TerminalFacts::default(),
                &paths,
                &mine,
                &tokio_util::sync::CancellationToken::new(),
            )
            .unwrap();
            crate::limits::to_chat(&reading, 1_798_160_600_000)
        };
        let borrowed = read();
        assert!(borrowed.used_up, "it is still shown");
        assert!(!borrowed.own);

        fs::write(&mine, format!("{BEGAN}\n{USED_UP}\n")).unwrap();
        let own = read();
        assert!(own.used_up && own.own);
    }

    #[test]
    fn a_used_up_window_with_credits_is_read_with_them() {
        let reading = read_limit_line(
            r#"{"timestamp":"2026-12-25T01:02:03.004Z","type":"event_msg","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":100.0,"window_minutes":10080,"resets_at":1798761600},"secondary":null,"credits":{"has_credits":true,"unlimited":false}}}}"#,
        )
        .unwrap();
        assert!(reading.credits);
        assert_eq!(reading.at, 1_798_160_523_004);
        let (_, windows) = &reading.groups[0];
        assert_eq!(
            windows.as_slice(),
            [Window {
                minutes: 10_080,
                used: 100.0,
                resets_at: 1_798_761_600_000,
            }]
        );
    }
}
