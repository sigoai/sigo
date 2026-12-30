use super::*;
use crate::hooks::prepare_agent_chat_hook;
use crate::log::tests::TestDir;
use crate::log::{Change as LogChange, Line, Log};
use crate::model::{Entry, MessageKind, NoticeTone, ToolKind, ToolResultStatus};
use std::fmt::Write as _;
use std::io::Write as _;
use tokio_util::sync::CancellationToken;

/// Recorded from Pi 1.5.2 with a model that only pretends, without personal data.
const TASK: &str = include_str!("../../tests/fixtures/conversations/pi/1.5.2/task.jsonl");

fn paths(home: &Path) -> AdapterPaths {
    AdapterPaths {
        claude_home: home.join("claude"),
        codex_home: home.join("codex"),
        agy_home: home.join("agy"),
        opencode_data: home.join("opencode"),
        opencode_config: home.join("opencode-config"),
        reports: home.join("reports"),
    }
}

fn report(pid: u32, version: &str, file: Option<&Path>) -> String {
    serde_json::json!({
        "version": version,
        "pid": pid,
        "id": "01a2bad6-2af8-7750-8f21-0fdea5dca778",
        "file": file,
        "model": { "id": "probe/large", "name": "Probe large" },
        "level": "low",
        "levels": ["off", "low", "high"],
        "models": [
            { "id": "probe/large", "name": "Probe large" },
            { "id": "probe/tiny", "name": "Probe tiny" },
        ],
        "commands": [{ "name": "skill:tidy", "description": "Tidy up", "source": "skill" }],
    })
    .to_string()
}

fn log(text: &str) -> (TestDir, Log) {
    let dir = TestDir::new();
    let path = dir.join("session.jsonl");
    std::fs::write(&path, text).unwrap();
    let log = Log::open(Source {
        path,
        parser: Box::new(|| {
            let mut parser = PiLineParser::default();
            Box::new(move |line| parser.parse(line))
        }),
        first_line_counts: true,
        before: None,
        table: None,
    });
    (dir, log.unwrap())
}

#[test]
fn only_the_pi_that_wrote_the_report_has_its_conversation() {
    let home = TestDir::new();
    let paths = paths(&home);
    let hook = prepare_agent_chat_hook("pi", &paths.reports, &home, &paths.claude_home).unwrap();
    assert_eq!(hook.args.first().map(String::as_str), Some("-e"));
    assert_eq!(
        std::fs::read_to_string(&hook.args[1]).unwrap(),
        REPORT_EXTENSION
    );

    let mut terminal = TerminalFacts {
        pid: Some(42),
        ..TerminalFacts::default()
    };
    let find =
        |terminal: &TerminalFacts| (ADAPTER.find)(terminal, &paths, &CancellationToken::new());
    let because = |found| match found {
        Found::Unreadable(why) => why.text(),
        Found::NotStarted => "not started",
        Found::Open(_) => "open",
    };
    assert_eq!(because(find(&terminal)), NOT_FROM_SIGO);
    terminal
        .labels
        .insert(hook.label_key.to_owned(), hook.label_value);
    assert_eq!(because(find(&terminal)), "not started");

    let file = home.join("session.jsonl");
    let says = |text: String| {
        std::fs::write(report_path(&terminal, &paths).unwrap(), text).unwrap();
        find(&terminal)
    };
    assert_eq!(
        because(says(report(41, "1.5.2", Some(&file)))),
        NOT_FROM_SIGO
    );
    assert_eq!(because(says(report(42, "1.5.2", None))), NOT_SAVED);
    assert_eq!(
        because(says(report(42, "2.0.0", Some(&file)))),
        Unreadable::NewerThanKnown.text()
    );
    let Found::Open(found) = says(report(42, "1.12.0", Some(&file))) else {
        panic!("it is open");
    };
    assert_eq!(found.source.path, file);
    assert_eq!(found.id.as_str(), "01a2bad6-2af8-7750-8f21-0fdea5dca778");
}

#[test]
fn settings_come_from_the_report_and_only_known_ones_are_typed() {
    let home = TestDir::new();
    let path = home.join("report.json");
    std::fs::write(&path, report(42, "1.5.2", None)).unwrap();
    let mut settings = PiSettings(Some(path));
    let now = settings.now(&Screen::default());
    let values: Vec<&str> = now.iter().map(|setting| setting.value.as_str()).collect();
    assert_eq!(values, ["Probe large", "Low"]);
    let mut change = |setting, choice| settings.change(setting, choice, &CancellationToken::new());
    let typed = |text: &str| Some(Change::Type(text.to_owned()));
    assert_eq!(change("model", "probe/tiny"), typed("/model probe/tiny"));
    assert_eq!(change("effort", "high"), typed("/thinking high"));
    assert_eq!(change("effort", "max"), None);
    assert_eq!(change("model", "other/one"), None);
}

#[test]
fn a_recorded_turn_reads_as_words_calls_and_results() {
    let (_dir, log) = log(TASK);
    let mut calls = Vec::new();
    let mut results = Vec::new();
    let mut words = Vec::new();
    for entry in log.entries() {
        match entry {
            Entry::ToolCall(call) => calls.push((call.tool, call.text.as_str())),
            Entry::ToolResult(result) => results.push((
                result.status,
                result.exit_code,
                result.added,
                result.removed,
                result.text.as_str(),
            )),
            Entry::Message(message) => words.push(message.text.as_str()),
            Entry::Command(command) => words.push(command.text.as_str()),
            Entry::Notice(notice) => {
                assert_eq!(notice.tone, NoticeTone::Stopped);
                words.push("(stopped)");
            }
            _ => {}
        }
    }
    let (done, failed) = (ToolResultStatus::Done, ToolResultStatus::Failed);
    assert_eq!(
        calls,
        [
            (ToolKind::Command, "ls -a"),
            (ToolKind::Edit, "notes.txt"),
            (ToolKind::Edit, "notes.txt"),
            (ToolKind::File, "notes.txt"),
            (ToolKind::Command, "cat missing.txt"),
        ]
    );
    assert_eq!(
        results,
        [
            (done, None, 0, 0, ".\n.."),
            (done, None, 2, 0, "Successfully wrote to notes.txt"),
            (
                done,
                None,
                1,
                1,
                "Successfully replaced 1 block(s) in notes.txt."
            ),
            (done, None, 0, 0, "one\nthree"),
            (
                failed,
                Some(1),
                0,
                0,
                "cat: missing.txt: No such file or directory"
            ),
        ]
    );
    assert_eq!(
        words,
        [
            "TASK please",
            "I'll look around first.",
            "**Done.** The file `notes.txt` now ends in *three*.",
            "!echo hi",
            "LONG two",
            "This answer takes its ",
            "(stopped)",
        ]
    );
}

#[test]
fn a_rewind_takes_back_what_came_after_also_when_the_model_changed_before() {
    let line = |kind: &str, id: &str, after: &str, message: &str| {
        format!(
            r#"{{"type":"{kind}","id":"{id}","parentId":"{after}","timestamp":"2026-12-28T04:00:00.000Z"{message}}}"#
        ) + "\n"
    };
    let says = |role: &str, text: &str| {
        format!(r#","message":{{"role":"{role}","content":[{{"type":"text","text":"{text}"}}]}}"#)
    };
    let start = [
        line("message", "a", "", &says("user", "one")),
        line("message", "b", "a", &says("assistant", "first")),
        line("message", "c", "b", &says("user", "two")),
        line("message", "d", "c", &says("assistant", "second")),
    ];
    let (_dir, mut log) = log(&start.concat());
    let texts = |log: &Log| -> Vec<String> {
        let text = |entry: &Entry| match entry {
            Entry::Message(message) => message.text.clone(),
            other => panic!("{other:?}"),
        };
        log.entries().iter().map(text).collect()
    };
    assert_eq!(texts(&log), ["one", "first", "two", "second"]);
    let mut file = std::fs::OpenOptions::new()
        .append(true)
        .open(log.path())
        .unwrap();
    let more = [
        line("model_change", "m", "b", r#","provider":"p","modelId":"m""#),
        line("message", "e", "m", &says("user", "three")),
    ];
    file.write_all(more.concat().as_bytes()).unwrap();
    assert_eq!(log.read_new().unwrap(), LogChange::StartedOver);
    assert_eq!(texts(&log), ["one", "first", "three"]);
}

#[test]
fn a_skill_reads_as_it_was_typed_and_a_summary_as_a_shortened_conversation() {
    let mut parser = PiLineParser::default();
    let mut only = |line: Value| match parser.parse(&line.to_string()) {
        Line::Entries { entries, .. } => match entries.as_slice() {
            [Entry::Message(message)] => (message.kind, message.text.clone()),
            other => panic!("{other:?}"),
        },
        other => panic!("{other:?}"),
    };
    let skill = "<skill name=\"tidy\" location=\"/x/SKILL.md\">\nReferences are relative to /x.\n\nTidy up.\n</skill>\n\nthe docs";
    assert_eq!(
        only(serde_json::json!({
            "type": "message", "id": "a", "message": { "role": "user", "content": skill },
        })),
        (MessageKind::User, "/skill:tidy the docs".to_owned())
    );
    assert_eq!(
        only(
            serde_json::json!({ "type": "compaction", "id": "b", "parentId": "a", "summary": "Short" })
        ),
        (MessageKind::Compaction, "Short".to_owned())
    );
}

#[test]
fn plan_mode_and_todo_extensions_read_as_plans_and_respect_rewinds() {
    use crate::model::PlanTaskStatus;

    let lines = [
        serde_json::json!({
            "type": "session", "version": 3, "id": "s1", "timestamp": "2026-12-30T10:00:00Z", "cwd": "/work"
        }),
        serde_json::json!({
            "type": "message", "id": "m1", "parentId": null, "timestamp": "2026-12-30T10:00:01Z",
            "message": { "role": "user", "content": [{ "type": "text", "text": "Plan this" }] }
        }),
        serde_json::json!({
            "type": "custom", "id": "c1", "parentId": "m1", "timestamp": "2026-12-30T10:00:02Z",
            "customType": "plan-mode",
            "data": {
                "enabled": false,
                "executing": true,
                "todos": [
                    { "step": 1, "text": "Inspect files", "completed": true },
                    { "step": 2, "text": "Apply patch", "completed": false },
                    { "step": 3, "text": "Run tests", "completed": false }
                ]
            }
        }),
        // Pi official todo extension: call is hidden, details.todos on toolResult emits the plan.
        serde_json::json!({
            "type": "message", "id": "m2", "parentId": "c1", "timestamp": "2026-12-30T10:00:03Z",
            "message": {
                "role": "assistant",
                "content": [{ "type": "toolCall", "id": "call_todo", "name": "todo", "arguments": { "action": "add", "text": "Ship fix" } }]
            }
        }),
        serde_json::json!({
            "type": "message", "id": "m3", "parentId": "m2", "timestamp": "2026-12-30T10:00:04Z",
            "message": {
                "role": "toolResult", "toolCallId": "call_todo", "toolName": "todo", "isError": false,
                "content": [{ "type": "text", "text": "Added" }],
                "details": {
                    "action": "add",
                    "todos": [
                        { "id": 1, "text": "Write code", "done": true },
                        { "id": 2, "text": "Ship fix", "done": false }
                    ]
                }
            }
        }),
        // Community todowrite / update_plan tool call emits plan directly and skips its result.
        serde_json::json!({
            "type": "message", "id": "m4", "parentId": "m3", "timestamp": "2026-12-30T10:00:05Z",
            "message": {
                "role": "assistant",
                "content": [{ "type": "toolCall", "id": "call_plan", "name": "update_plan", "arguments": {
                    "plan": [
                        { "step": "Check logs", "status": "completed" },
                        { "step": "Fix bug", "status": "in_progress" }
                    ]
                } }]
            }
        }),
        serde_json::json!({
            "type": "message", "id": "m5", "parentId": "m4", "timestamp": "2026-12-30T10:00:06Z",
            "message": {
                "role": "toolResult", "toolCallId": "call_plan", "toolName": "update_plan", "isError": false,
                "content": [{ "type": "text", "text": "OK" }]
            }
        }),
    ];
    let mut text = String::new();
    for line in lines {
        writeln!(text, "{line}").unwrap();
    }
    let (_dir, log) = log(&text);
    let plans: Vec<_> = log
        .entries()
        .iter()
        .filter_map(|entry| match entry {
            Entry::Plan(plan) => Some(
                plan.tasks
                    .iter()
                    .map(|task| (task.text.as_deref().unwrap(), task.status))
                    .collect::<Vec<_>>(),
            ),
            Entry::ToolCall(call) => panic!("unexpected raw tool call: {call:?}"),
            Entry::ToolResult(result) => panic!("unexpected raw tool result: {result:?}"),
            _ => None,
        })
        .collect();
    assert_eq!(
        plans,
        vec![
            vec![
                ("Inspect files", PlanTaskStatus::Completed),
                ("Apply patch", PlanTaskStatus::InProgress),
                ("Run tests", PlanTaskStatus::Pending),
            ],
            vec![
                ("Write code", PlanTaskStatus::Completed),
                ("Ship fix", PlanTaskStatus::Pending),
            ],
            vec![
                ("Check logs", PlanTaskStatus::Completed),
                ("Fix bug", PlanTaskStatus::InProgress),
            ],
        ]
    );
}
