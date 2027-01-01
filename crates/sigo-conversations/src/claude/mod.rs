//! Claude Code: where its conversations, settings and limits are (ADR-0102).

use sigo_types::id::CliSessionId;
mod commands;
pub(crate) mod transcript;

use std::fs;
use std::io::{BufRead as _, BufReader, Read as _};
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

use self::transcript::{claude_permission_entry, claude_permission_mode, parse_claude_line};
use crate::adapter::{
    Adapter, AdapterPaths, Change, Choices, Conversation, Found, Past, PermissionReport, Setting,
    Settings, SubagentFile, TerminalFacts, Unreadable, VersionRange, names_a_file,
};
use crate::constants::truncate_chars;
use crate::hooks::{
    claude_limits_path, claude_permission_path, claude_status_path, read_permission_report,
};
use crate::keys::{Completes, KeyFacts, OwnWords, Refusal};
use crate::limits::{Reading, Window};
use crate::log::{Line, Source};
use crate::look::{Field, ScreenFacts};
use crate::paint::Screen;
use crate::words;
use crate::{CLAUDE_CHAT_LABEL, CLAUDE_CODE_APP};

pub(crate) static ADAPTER: Adapter = Adapter {
    app: CLAUDE_CODE_APP,
    name: "Claude Code",
    versions: VersionRange {
        from: [2, 1, 0],
        below: [3, 0, 0],
    },
    screen: ScreenFacts {
        field: Field::Marked,
        marks: &['\u{276f}', '>'],
        examples: &["Try \""],
        suggests: true,
        command_box: None,
    },
    keys: KeyFacts {
        focus: None,
        own_words: OwnWords::AfterChoices,
        refusal: Refusal::Tab,
        stop: None,
        hands_back: true,
        completes: Completes::Nothing,
    },
    find,
    past,
    commands: commands::list,
    places: commands::places,
    settings: |terminal, paths| {
        Box::new(ClaudeSettings {
            report: terminal
                .label(CLAUDE_CHAT_LABEL)
                .and_then(|token| claude_status_path(&paths.reports, token)),
        })
    },
    limits,
    limits_every: None,
    folder: Some(|line| line.get("cwd")?.as_str()),
    permission_mode: claude_permission_mode,
    asks_silently: false,
};

/// Exact mapping only (ADR-0012): `pid -> sessions/<pid>.json -> projects/*/<sessionId>.jsonl`.
fn find(
    terminal: &TerminalFacts,
    paths: &AdapterPaths,
    _: &tokio_util::sync::CancellationToken,
) -> Found {
    let session = match read_session_file(&paths.claude_home, terminal.pid) {
        Ok(Some(session)) => session,
        Ok(None) => return Found::NotStarted,
        Err(why) => return Found::Unreadable(Unreadable::Because(why)),
    };
    if session
        .version
        .as_deref()
        .is_some_and(|version| !ADAPTER.versions.contains(version))
    {
        return Found::Unreadable(Unreadable::NewerThanKnown);
    }
    let Ok(session_id) = session.id.parse() else {
        return Found::NotStarted;
    };
    let Some(path) = find_transcript(&paths.claude_home, &session_id) else {
        return Found::NotStarted;
    };
    let permission = terminal
        .label(CLAUDE_CHAT_LABEL)
        .and_then(|token| claude_permission_path(&paths.reports, token));
    let mut watch = vec![path.clone(), path.with_extension(""), session.path];
    watch.extend(permission.clone());
    watch.extend(
        terminal
            .label(CLAUDE_CHAT_LABEL)
            .and_then(|token| claude_status_path(&paths.reports, token)),
    );
    Found::Open(Box::new(Conversation {
        id: session_id,
        started_at: session.started_at,
        source: source(path),
        permission: permission.map(|path| PermissionReport {
            path,
            read: |path, session, _| read_permission_report(path, session, claude_permission_entry),
        }),
        plan: None,
        subagents: Some(list_subagents),
        watch,
    }))
}

fn source(path: PathBuf) -> Source {
    Source {
        path,
        parser: Box::new(|| Box::new(|line| parse_claude_line(line, None))),
        first_line_counts: false,
        before: None,
        table: None,
    }
}

fn past(paths: &AdapterPaths, id: &CliSessionId) -> Option<Past> {
    names_a_file(id).then_some(())?;
    Some(Past {
        source: source(find_transcript(&paths.claude_home, id)?),
        subagents: Some(list_subagents),
    })
}

/// A subagent's transcript, in the conversation of the call that started it.
pub(crate) fn subagent_source(file: &SubagentFile) -> Source {
    let parent = file.tool_use_id.to_string();
    Source {
        path: file.path.clone(),
        parser: Box::new(move || {
            let parent = parent.clone();
            Box::new(move |line| parse_claude_line(line, Some(&parent)))
        }),
        first_line_counts: false,
        before: None,
        table: None,
    }
}

struct SessionFile {
    path: PathBuf,
    id: String,
    version: Option<String>,
    started_at: i64,
}

/// Reads `<claude_home>/sessions/<pid>.json`; none before the process has a session.
fn read_session_file(
    claude_home: &Path,
    pid: Option<u32>,
) -> Result<Option<SessionFile>, &'static str> {
    const UNREADABLE: &str = "Sigo could not read this session of Claude Code.";
    let Some(pid) = pid else {
        return Ok(None);
    };
    let path = claude_home.join("sessions").join(format!("{pid}.json"));
    let raw = match fs::read_to_string(&path) {
        Ok(raw) => raw,
        Err(err)
            if matches!(
                err.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
            ) =>
        {
            return Ok(None);
        }
        Err(_) => return Err(UNREADABLE),
    };
    let session: Map<String, Value> = serde_json::from_str(&raw).map_err(|_| UNREADABLE)?;
    let text = |key: &str| session.get(key).and_then(Value::as_str);
    let id = text("sessionId")
        .filter(|id| {
            (8..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
        })
        .ok_or(UNREADABLE)?;
    Ok(Some(SessionFile {
        path,
        id: id.to_owned(),
        version: text("version").map(ToOwned::to_owned),
        started_at: session
            .get("startedAt")
            .and_then(Value::as_i64)
            .unwrap_or(0),
    }))
}

fn find_transcript(claude_home: &Path, session_id: &CliSessionId) -> Option<PathBuf> {
    fs::read_dir(claude_home.join("projects"))
        .ok()?
        .flatten()
        .map(|project| project.path().join(format!("{session_id}.jsonl")))
        .find(|path| path.is_file())
}

/// How much of a transcript is read to find its first prompt.
const FIRST_PROMPT_MAX_BYTES: u64 = 4 * 1024 * 1024;
const FIRST_PROMPT_MAX_CHARS: usize = 80;

/// The first line the user wrote in the session that `pid` runs, short enough for a name.
pub async fn claude_first_prompt(claude_home: &Path, pid: Option<u32>) -> Option<String> {
    let pid = pid?;
    let home = claude_home.to_owned();
    crate::worker::run(&tokio_util::sync::CancellationToken::new(), move |_| {
        first_prompt(&home, pid)
    })
    .await
    .flatten()
}

fn first_prompt(claude_home: &Path, pid: u32) -> Option<String> {
    let session = read_session_file(claude_home, Some(pid)).ok()??;
    let transcript =
        fs::File::open(find_transcript(claude_home, &session.id.parse().ok()?)?).ok()?;
    BufReader::new(transcript.take(FIRST_PROMPT_MAX_BYTES))
        .lines()
        .map_while(Result::ok)
        .find_map(|line| {
            let Line::Entries { entries, .. } = parse_claude_line(&line, None) else {
                return None;
            };
            entries.iter().find_map(|entry| {
                let first = entry
                    .asked()?
                    .lines()
                    .map(str::trim)
                    .find(|line| !line.is_empty())?;
                Some(truncate_chars(first, FIRST_PROMPT_MAX_CHARS))
            })
        })
}

/// The subagents the conversation itself started: `<session>/subagents/agent-*.meta.json` names
/// the call, and the transcript stands beside it.
fn list_subagents(transcript: &Path) -> Vec<SubagentFile> {
    let dir = transcript.with_extension("").join("subagents");
    let Ok(files) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    files
        .flatten()
        .filter_map(|file| {
            let name = file.file_name().into_string().ok()?;
            let agent = name.strip_suffix(".meta.json")?;
            if !agent.starts_with("agent-") {
                return None;
            }
            let meta: Map<String, Value> =
                serde_json::from_str(&fs::read_to_string(file.path()).ok()?).ok()?;
            let depth = meta.get("spawnDepth").and_then(Value::as_i64).unwrap_or(1);
            let tool_use_id = meta
                .get("toolUseId")
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty())?;
            if depth > 1 {
                return None;
            }
            Some(SubagentFile {
                tool_use_id: tool_use_id.parse().ok()?,
                path: dir.join(format!("{agent}.jsonl")),
            })
        })
        .collect()
}

/// What Claude Code passes to its status line; the launch settings save it (`hooks.rs`).
fn read_status(path: &Path) -> Option<Value> {
    serde_json::from_str(&fs::read_to_string(path).ok()?).ok()
}

struct ClaudeSettings {
    report: Option<PathBuf>,
}

impl Settings for ClaudeSettings {
    fn now(&mut self, _screen: &Screen) -> Vec<Setting> {
        let status = self.report.as_deref().and_then(read_status);
        let text = |pointer: &str| {
            status
                .as_ref()
                .and_then(|status| status.pointer(pointer))
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned()
        };
        vec![
            Setting {
                id: "model",
                value: text("/model/display_name"),
            },
            Setting {
                id: "effort",
                value: words::effort(&text("/effort/level")),
            },
        ]
    }

    fn choices(&mut self, setting: &str, _: &tokio_util::sync::CancellationToken) -> Choices {
        Choices::OnScreen(if setting == "effort" {
            "/effort"
        } else {
            "/model"
        })
    }

    /// Its typed commands would make the choice the default of new sessions, so its own list is
    /// used, where `s` takes a row for this session only.
    fn change(
        &mut self,
        setting: &str,
        choice: &str,
        _: &tokio_util::sync::CancellationToken,
    ) -> Option<Change> {
        match setting {
            "model" => Some(Change::Pick {
                command: "/model",
                row: choice.to_owned(),
            }),
            "effort" => Some(Change::Slide {
                command: "/effort",
                step: choice.to_owned(),
            }),
            _ => None,
        }
    }
}

fn limits(
    terminal: &TerminalFacts,
    paths: &AdapterPaths,
    _: &Path,
    _: &tokio_util::sync::CancellationToken,
) -> Option<Reading> {
    let own = terminal
        .label(CLAUDE_CHAT_LABEL)
        .and_then(|token| claude_status_path(&paths.reports, token))
        .and_then(|path| read_limits(&path));
    let newest = read_limits(&claude_limits_path(&paths.reports));
    match (own, newest) {
        // Every session writes both files, its own first. Other numbers are of another session.
        (Some(own), Some(newest)) if newest.at > own.at && newest.groups != own.groups => {
            Some(newest)
        }
        (Some(own), _) => Some(Reading { own: true, ..own }),
        // This one does not report itself: it was started by hand.
        (None, Some(newest)) => Some(Reading {
            from_another: true,
            ..newest
        }),
        (None, None) => None,
    }
}

fn read_limits(path: &Path) -> Option<Reading> {
    let at = fs::metadata(path).ok()?.modified().ok()?;
    let status = read_status(path)?;
    let limits = status.get("rate_limits")?;
    let window = |key: &str, minutes: u32| {
        let window = limits.get(key)?;
        Some(Window {
            minutes,
            used: window.get("used_percentage")?.as_f64()?,
            resets_at: window
                .get("resets_at")
                .and_then(Value::as_i64)
                .unwrap_or(0)
                .saturating_mul(1000),
        })
    };
    let windows: Vec<Window> = [window("five_hour", 300), window("seven_day", 10_080)]
        .into_iter()
        .flatten()
        .collect();
    (!windows.is_empty()).then(|| Reading {
        at: words::system_ms(at),
        groups: vec![(String::new(), windows)],
        ..Reading::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Entry, MessageKind};

    /// Status line inputs with nothing in them but numbers.
    #[test]
    fn a_limit_of_another_session_is_not_its_own() {
        const TOKEN: &str = "01234567-89ab-4def-8123-456789abcdef";
        let status = |used: u32| {
            format!(
                r#"{{"rate_limits":{{"five_hour":{{"used_percentage":{used},"resets_at":1798171200}},"seven_day":{{"used_percentage":41,"resets_at":1798761600}}}}}}"#
            )
        };
        let home = crate::log::tests::TestDir::new();
        let paths = AdapterPaths {
            claude_home: home.join("claude"),
            codex_home: home.join("codex"),
            agy_home: home.join("agy"),
            opencode_data: home.join("opencode"),
            opencode_config: home.join("opencode-config"),
            reports: home.to_path_buf(),
        };
        let mut terminal = TerminalFacts::default();
        let labels = &mut terminal.labels;
        labels.insert(CLAUDE_CHAT_LABEL.to_owned(), TOKEN.to_owned());
        let own_file = claude_status_path(&paths.reports, TOKEN).unwrap();
        let write = |path: &Path, used: u32, second: u64| {
            fs::write(path, status(used)).unwrap();
            let at = std::time::UNIX_EPOCH + std::time::Duration::from_secs(second);
            fs::File::open(path).unwrap().set_modified(at).unwrap();
        };
        let read = |used_up: u32| {
            let reading = limits(
                &terminal,
                &paths,
                Path::new(""),
                &tokio_util::sync::CancellationToken::new(),
            )
            .unwrap();
            assert_eq!(reading.groups[0].1[0].used, f64::from(used_up));
            reading.own
        };

        write(&own_file, 100, 1_000);
        write(&claude_limits_path(&paths.reports), 100, 1_001);
        assert!(read(100), "the session wrote both");
        write(&own_file, 30, 1_002);
        write(&claude_limits_path(&paths.reports), 100, 1_003);
        assert!(!read(100), "another session reported later");
        fs::remove_file(&own_file).unwrap();
        assert!(!read(100), "it reports nothing itself");
    }

    #[test]
    fn reads_every_line_of_a_real_transcript() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../contexts/conversations/test/fixtures/claude-real-shape.jsonl");
        let log = crate::log::Log::open(Source {
            path,
            parser: Box::new(|| {
                Box::new(|line| {
                    let parsed = parse_claude_line(line, None);
                    assert!(!matches!(parsed, Line::Malformed), "cannot read {line}");
                    parsed
                })
            }),
            first_line_counts: false,
            before: None,
            table: None,
        })
        .unwrap();
        let mut counts = [0; 5];
        for entry in log.entries() {
            let kind = match entry {
                Entry::Message(message) if message.kind == MessageKind::User => 0,
                Entry::Message(message) if message.kind == MessageKind::Assistant => 1,
                Entry::Thinking(_) => 2,
                Entry::ToolCall(_) => 3,
                Entry::ToolResult(_) => 4,
                _ => continue,
            };
            counts[kind] += 1;
        }
        let all = log.entries().len();
        assert_eq!((all, counts), (81, [1, 4, 20, 28, 28]));
    }

    #[tokio::test]
    async fn a_session_is_named_after_the_first_thing_the_user_wrote() {
        let home = crate::log::tests::TestDir::new();
        let session_id = "f0fe98ac-0000-4000-8000-000000000001";
        fs::create_dir_all(home.join("sessions")).unwrap();
        fs::create_dir_all(home.join("projects/-repo")).unwrap();
        fs::write(
            home.join("sessions/42.json"),
            format!(r#"{{"sessionId":"{session_id}","cwd":"/repo","version":"2.1.358"}}"#),
        )
        .unwrap();
        let user = |id: &str, content: &str| {
            format!(
                r#"{{"type":"user","uuid":"{id}","message":{{"role":"user","content":{content}}}}}"#
            )
        };
        let transcript = home.join(format!("projects/-repo/{session_id}.jsonl"));
        let command = user("u1", r#""<command-name>/clear</command-name>""#);
        fs::write(&transcript, &command).unwrap();
        assert_eq!(claude_first_prompt(&home, Some(42)).await, None);

        let long = "x".repeat(200);
        let lines = [
            command,
            r#"{"type":"mode","mode":"default"}"#.to_owned(),
            user("u2", &format!(r#""\n  What changed? \nMore: {long}""#)),
            user("u3", r#""And then?""#),
        ];
        fs::write(&transcript, lines.join("\n")).unwrap();
        assert_eq!(
            claude_first_prompt(&home, Some(42)).await.as_deref(),
            Some("What changed?")
        );
        assert_eq!(claude_first_prompt(&home, Some(43)).await, None);

        let goal = r#""<command-name>/goal</command-name>\n<command-args>Ship it</command-args>""#;
        fs::write(&transcript, user("u5", goal)).unwrap();
        assert_eq!(
            claude_first_prompt(&home, Some(42)).await.as_deref(),
            Some("/goal Ship it")
        );

        fs::write(&transcript, user("u4", &format!(r#""{long}""#))).unwrap();
        assert_eq!(
            claude_first_prompt(&home, Some(42))
                .await
                .map(|prompt| prompt.len()),
            Some(80)
        );
    }

    #[test]
    fn finds_the_conversation_of_a_process_or_says_why_not() {
        let home = crate::log::tests::TestDir::new();
        let paths = AdapterPaths {
            claude_home: home.to_path_buf(),
            codex_home: PathBuf::new(),
            agy_home: PathBuf::new(),
            opencode_data: PathBuf::new(),
            opencode_config: PathBuf::new(),
            reports: home.join("reports"),
        };
        let terminal = TerminalFacts {
            pid: Some(7),
            ..Default::default()
        };
        let id = "f0fe98ac-0000-4000-8000-000000000002";
        fs::create_dir_all(home.join("sessions")).unwrap();
        fs::create_dir_all(home.join("projects/-repo")).unwrap();
        assert!(matches!(
            find(
                &terminal,
                &paths,
                &tokio_util::sync::CancellationToken::new()
            ),
            Found::NotStarted
        ));
        let session = |version: &str| {
            fs::write(
                home.join("sessions/7.json"),
                format!(r#"{{"sessionId":"{id}","version":"{version}","startedAt":5}}"#),
            )
            .unwrap();
        };
        session("2.1.358");
        assert!(matches!(
            find(
                &terminal,
                &paths,
                &tokio_util::sync::CancellationToken::new()
            ),
            Found::NotStarted
        ));
        fs::write(home.join(format!("projects/-repo/{id}.jsonl")), "").unwrap();
        let Found::Open(found) = find(
            &terminal,
            &paths,
            &tokio_util::sync::CancellationToken::new(),
        ) else {
            panic!("the transcript is there");
        };
        assert_eq!((found.id.as_str(), found.started_at), (id, 5));
        session("3.0.0");
        assert!(matches!(
            find(
                &terminal,
                &paths,
                &tokio_util::sync::CancellationToken::new()
            ),
            Found::Unreadable(_)
        ));
    }
}
