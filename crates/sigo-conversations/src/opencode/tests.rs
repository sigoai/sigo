use std::path::PathBuf;

use rusqlite::Connection;
use tokio_util::sync::CancellationToken;

use super::*;
use crate::log::tests::TestDir;
use crate::log::{Change as LogChange, Log};
use crate::look::{List, Look};
use crate::model::{
    Entry, MessageKind, NoticeTone, PermissionEntry, PlanTaskStatus, ToolKind, ToolResultStatus,
};

const RECORDED: &str =
    include_str!("../../tests/fixtures/conversations/opencode/2.5.1/session.sql");
const SESSION: &str = "ses_d4527720dffeAXOGuP1s6HMB3q";

struct Data {
    home: TestDir,
    database: Connection,
}

impl Data {
    fn new() -> Self {
        let home = TestDir::new();
        let database = Connection::open(home.join("opencode.db")).unwrap();
        database.pragma_update(None, "journal_mode", "WAL").unwrap();
        database.execute_batch(RECORDED).unwrap();
        Self { home, database }
    }

    fn run(&self, sql: &str) {
        self.database.execute_batch(sql).unwrap();
    }

    fn find(&self, title: &str, records: &[&str]) -> Found {
        let paths = AdapterPaths {
            claude_home: PathBuf::new(),
            codex_home: PathBuf::new(),
            agy_home: PathBuf::new(),
            opencode_data: self.home.to_path_buf(),
            opencode_config: PathBuf::new(),
            reports: PathBuf::new(),
        };
        let terminal = TerminalFacts {
            title: title.to_owned(),
            records: records.iter().map(|id| (*id).to_owned()).collect(),
            cwd: "/work/app".into(),
            ..TerminalFacts::default()
        };
        find(&terminal, &paths, &CancellationToken::new())
    }

    fn log(&self) -> Log {
        let Found::Open(found) = self.find("OC | Probe notes", &[]) else {
            panic!("it is open");
        };
        assert_eq!(found.id.as_str(), SESSION);
        Log::open(found.source).unwrap()
    }
}

fn why(found: &Found) -> &'static str {
    match found {
        Found::Open(_) => "open",
        Found::NotStarted => "not started",
        Found::Unreadable(why) => why.text(),
    }
}

#[test]
fn the_title_of_the_terminal_says_which_session_it_shows() {
    let data = Data::new();
    assert_eq!(why(&data.find("OC | Probe notes", &[])), "open");
    assert_eq!(why(&data.find("OC | Something else", &[])), UNKNOWN);
    // A subagent has a session of its own.
    assert_eq!(why(&data.find("OC | Count files", &[])), UNKNOWN);
    assert_eq!(why(&data.find("OpenCode", &[])), "not started");

    data.run(
        "INSERT INTO session_v2 VALUES ('ses_other', NULL, 'Probe notes', '/work/other', NULL, NULL);
         INSERT INTO session_v2 VALUES ('ses_new', NULL, 'New session - 2026-12-28T04:00:00.000Z', '/work/app', NULL, NULL);
         INSERT INTO session_v2 VALUES ('ses_long', NULL, 'A title with many more words than a terminal has room for', '/work/app', NULL, NULL);",
    );
    assert_eq!(why(&data.find("OC | Probe notes", &[])), "open");
    assert_eq!(why(&data.find("OpenCode", &[])), "not started");
    assert_eq!(why(&data.find("OpenCode", &["ses_new"])), "open");
    let long = "OC | A title with many more words than a t\u{2026}";
    assert_eq!(why(&data.find(long, &[])), "open");

    data.run(
        "INSERT INTO session_v2 VALUES ('ses_twin', NULL, 'Probe notes', '/work/app', NULL, NULL);",
    );
    assert_eq!(why(&data.find("OC | Probe notes", &[])), SEVERAL);
    assert_eq!(why(&data.find("OC | Probe notes", &[SESSION])), "open");

    data.run("ALTER TABLE session_v2 RENAME COLUMN directory TO folder;");
    assert_eq!(
        why(&data.find("OC | Probe notes", &[])),
        Unreadable::NewerThanKnown.text()
    );
}

#[test]
fn a_recorded_session_reads_as_words_calls_and_results() {
    let data = Data::new();
    let log = data.log();
    let (mut calls, mut results, mut words) = (Vec::new(), Vec::new(), Vec::new());
    for entry in log.entries() {
        match entry {
            Entry::ToolCall(call) => {
                let several: Vec<bool> = call.ask.iter().map(|ask| ask.multiple).collect();
                calls.push((call.tool, call.text.as_str(), several));
            }
            Entry::ToolResult(result) => results.push((
                result.status,
                result.exit_code,
                (result.added, result.removed),
                result.background,
            )),
            Entry::Message(message) => words.push(message.text.as_str()),
            Entry::Notice(notice) if notice.tone == NoticeTone::Stopped => words.push("(stopped)"),
            Entry::Notice(notice) => {
                assert!(notice.tool_use_id.is_some());
                assert!(!notice.mid_turn);
                words.push(notice.result.as_deref().unwrap());
            }
            Entry::Thinking(thinking) => assert_eq!(thinking.text, "The folder may be empty."),
            other => panic!("{other:?}"),
        }
    }
    assert_eq!(
        calls,
        [
            (ToolKind::Command, "ls -a", vec![]),
            (ToolKind::Edit, "notes.txt", vec![]),
            (ToolKind::Edit, "notes.txt", vec![]),
            (ToolKind::File, "notes.txt", vec![]),
            (ToolKind::Command, "cat missing.txt", vec![]),
            (ToolKind::Other, "", vec![false, true]),
            (ToolKind::Agent, "Count files", vec![]),
        ]
    );
    let done = ToolResultStatus::Done;
    assert_eq!(
        results,
        [
            (done, None, (0, 0), false),
            (done, None, (2, 0), false),
            (done, None, (1, 1), false),
            (done, None, (0, 0), false),
            (ToolResultStatus::Failed, Some(1), (0, 0), false),
            (done, None, (0, 0), false),
            (done, None, (0, 0), true),
        ]
    );
    assert_eq!(
        words,
        [
            "TASK please",
            "I'll look around first.",
            "**Done.** The file `notes.txt` now ends in *three*.",
            "ASK me",
            "Thanks.",
            "LONG one",
            "This answer takes its time ",
            "(stopped)",
            "SUB go",
            "The helper is done.",
            "There is one file.",
            "Done.",
        ]
    );
}

#[test]
fn records_change_in_place_and_an_undo_takes_messages_back() {
    let data = Data::new();
    let mut log = data.log();
    assert_eq!(log.read_new().unwrap(), LogChange::Nothing);
    let before = log.entries().len();

    data.run(&format!(
        "INSERT INTO session_message VALUES ('msg_u', '{SESSION}', 'user', 200, 1, '{{\"text\":\"more\"}}');
         INSERT INTO session_message VALUES ('msg_a', '{SESSION}', 'assistant', 201, 1, '{{\"content\":[]}}');
         INSERT INTO session_part VALUES ('msg_a', '{SESSION}', 0, 'text', '{{\"type\":\"text\",\"text\":\"\"}}');"
    ));
    assert_eq!(log.read_new().unwrap(), LogChange::Grew);
    assert_eq!(log.entries().len(), before + 1);

    data.run("UPDATE session_part SET data = '{\"type\":\"text\",\"text\":\"Yes\"}' WHERE message_id = 'msg_a';");
    assert_eq!(log.read_new().unwrap(), LogChange::Grew);
    assert!(matches!(
        log.entries().last(),
        Some(Entry::Message(message))
            if message.kind == MessageKind::Assistant && message.text == "Yes"
    ));

    data.run("UPDATE session_v2 SET revert = '{\"messageID\":\"msg_u\"}';");
    assert_eq!(log.read_new().unwrap(), LogChange::StartedOver);
    assert_eq!(log.entries().len(), before);
}

#[test]
fn a_finished_todo_call_is_the_plan_and_no_step() {
    let data = Data::new();
    let before = data.log().entries().len();
    data.run(&format!(
        "INSERT INTO session_message VALUES ('msg_plan', '{SESSION}', 'assistant', 200, 1, '{{\"content\":[]}}');"
    ));
    let todo = |ordinal: u32, status: &str| {
        data.run(&format!(
            r#"INSERT INTO session_part VALUES ('msg_plan', '{SESSION}', {ordinal}, 'tool', '{{"type":"tool","id":"call_{ordinal}","name":"todowrite","state":{{"status":"{status}","input":{{"todos":[{{"content":"Read","status":"completed"}},{{"content":"Rewrite","status":"cancelled"}},{{"content":"Test","status":"in_progress"}}]}},"content":[]}},"time":{{"created":5}}}}');"#
        ));
    };
    todo(0, "running");
    assert_eq!(data.log().entries().len(), before);
    todo(1, "completed");
    let log = data.log();
    assert_eq!(log.entries().len(), before + 1);
    let Some(Entry::Plan(plan)) = log.entries().last() else {
        panic!("it is a plan");
    };
    assert!(plan.replace);
    let tasks: Vec<_> = plan
        .tasks
        .iter()
        .map(|task| (task.text.as_deref().unwrap(), task.status))
        .collect();
    assert_eq!(
        tasks,
        [
            ("Read", PlanTaskStatus::Completed),
            ("Test", PlanTaskStatus::InProgress)
        ]
    );
}

#[test]
fn a_permission_is_the_one_open_call_that_the_screen_shows() {
    let data = Data::new();
    let waits = |ordinal: u32, name: &str, input: &str| {
        let part = format!(
            r#"{{"type":"tool","id":"call_{ordinal}","name":"{name}","state":{{"status":"running","input":{input},"metadata":{{}}}},"time":{{"created":5,"ran":7}}}}"#
        );
        data.run(&format!(
            "INSERT INTO session_part VALUES ('msg_wait', '{SESSION}', {ordinal}, 'tool', '{part}');"
        ));
    };
    data.run(&format!(
        "INSERT INTO session_message VALUES ('msg_wait', '{SESSION}', 'assistant', 200, 1, '{{\"content\":[]}}');"
    ));
    let asks = |command: &str, title: &str| -> Option<PermissionEntry> {
        let list = List {
            command: command.to_owned(),
            title: title.to_owned(),
            across: true,
            ..Default::default()
        };
        let session = SESSION.parse().unwrap();
        transcript::permission(&data.home.join("opencode.db"), &session, &Look::List(list))?.entry
    };

    waits(0, "shell", r#"{"command":"rm -r build"}"#);
    waits(
        1,
        "edit",
        r#"{"path":"/work/app/a.txt","oldString":"two","newString":"three"}"#,
    );
    let shell = asks("rm -r  build", "").unwrap();
    assert_eq!(
        (shell.command.as_deref(), shell.at),
        (Some("rm -r build"), 7)
    );
    // What a subagent asks for is no call of this session.
    assert_eq!(asks("rm -r", ""), None);
    assert_eq!(asks("", "Edit b.txt"), None);
    let edit = asks("", "Edit a.txt").unwrap();
    assert_eq!(edit.files[0].path, "a.txt");
    assert_eq!(edit.files[0].lines, ["-two", "+three"]);
    assert!(!edit.cut);

    // Two of the same could not be told apart.
    waits(2, "shell", r#"{"command":"rm -r build"}"#);
    assert_eq!(asks("rm -r build", ""), None);
}
