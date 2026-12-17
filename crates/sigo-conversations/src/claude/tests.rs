use super::discovery::*;
use super::parse::*;
use super::permission::*;
use super::*;
use crate::tail::TranscriptReader;

#[test]
fn parses_real_shape_claude_fixture_with_exact_entry_counts() {
    let fixture_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../contexts/conversations/test/fixtures/claude-real-shape.jsonl");
    let mut reader =
        TranscriptReader::new(fixture_path, Box::new(|line| parse_claude_line(line, None)));
    let delta = reader.read_delta().unwrap();
    assert!(!reader.is_unreadable());
    assert_eq!(delta.entries.len(), 81);

    let mut user = 0;
    let mut assistant = 0;
    let mut thinking = 0;
    let mut tool_call = 0;
    let mut tool_result = 0;
    for entry in &delta.entries {
        match entry.kind.as_ref() {
            Some(conversation_entry::Kind::Message(m)) if m.kind == MessageKind::User as i32 => {
                user += 1
            }
            Some(conversation_entry::Kind::Message(m))
                if m.kind == MessageKind::Assistant as i32 =>
            {
                assistant += 1
            }
            Some(conversation_entry::Kind::Thinking(_)) => thinking += 1,
            Some(conversation_entry::Kind::ToolCall(_)) => tool_call += 1,
            Some(conversation_entry::Kind::ToolResult(_)) => tool_result += 1,
            _ => {}
        }
    }
    assert_eq!(
        [user, assistant, thinking, tool_call, tool_result],
        [1, 4, 20, 28, 28]
    );
}

#[test]
fn parses_claude_suggestion_between_box_rules() {
    let rule = "─".repeat(40);
    let screen = format!("hello\n{rule}\n❯\u{00a0}run the tests\n{rule}\n");
    assert_eq!(claude_suggestion(&screen).as_deref(), Some("run the tests"));

    let example = format!("{rule}\n❯ Try \"fix lint errors\"\n{rule}\n");
    assert_eq!(claude_suggestion(&example), None);
}

#[test]
fn parses_claude_interrupted_stop_and_injected_commands() {
    let stop_line = r#"{"type":"user","uuid":"stop1","isSidechain":false,"message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user]"}]}}"#;
    let TranscriptLineResult::Entries { entries, .. } = parse_claude_line(stop_line, None) else {
        panic!("expected notice");
    };
    assert_eq!(entries.len(), 1);
    match entries[0].kind.as_ref() {
        Some(conversation_entry::Kind::Notice(n)) => {
            assert_eq!(n.text, "Stopped");
            assert_eq!(n.tone, NoticeTone::Stopped as i32);
        }
        other => panic!("expected Stopped notice, got {other:?}"),
    }
}

#[test]
fn rejects_out_of_range_claude_version() {
    assert!(supported_claude_version("2.1.341"));
    assert!(!supported_claude_version("2.0.9"));
    assert!(!supported_claude_version("3.0.0"));
}

#[test]
fn parses_multi_question_ask_user_question_with_navigation_keys() {
    let input = serde_json::json!({
        "questions": [
            {
                "header": "Database",
                "question": "Which DB?",
                "multiSelect": true,
                "options": [
                    { "label": "SQLite", "description": "Embedded" },
                    { "label": "Postgres" }
                ]
            },
            {
                "header": "Region",
                "question": "Where?",
                "options": [{ "label": "us-east" }]
            }
        ]
    });
    let ask = parse_ask_input(input.as_object().unwrap()).unwrap();
    assert_eq!(ask.header.as_deref(), Some("Database"));
    assert_eq!(ask.questions.len(), 2);
    assert!(ask.questions[0].multiple);
    assert_eq!(ask.questions[0].options.len(), 2);
    assert_eq!(ask.questions[0].options[0].label, "SQLite");
    assert_eq!(
        ask.questions[0].options[0].description.as_deref(),
        Some("Embedded")
    );
    assert_eq!(ask.next, vec!["tab"]);
    assert_eq!(ask.submit, vec!["1"]);
}

#[test]
fn parses_claude_permission_entries_for_bash_edit_write_mcp_webfetch_and_ignores_exit_plan() {
    let bash = serde_json::json!({
        "hook_event_name": "PermissionRequest",
        "session_id": "s1",
        "tool_name": "Bash",
        "tool_input": { "command": "rm -rf /tmp/x", "description": "Remove temp" }
    });
    let entry = claude_permission_entry(&bash, "s1", 1_700_000_000_000).unwrap();
    match entry.kind {
        Some(conversation_entry::Kind::Permission(p)) => {
            assert_eq!(p.question, "Remove temp");
            assert_eq!(p.command.as_deref(), Some("rm -rf /tmp/x"));
            assert_eq!(p.options.len(), 1);
            assert_eq!(p.escape.as_deref(), Some("No"));
            assert!(!p.has_files);
        }
        other => panic!("expected Permission, got {other:?}"),
    }

    let edit = serde_json::json!({
        "hook_event_name": "PermissionRequest",
        "session_id": "s1",
        "cwd": "/repo",
        "tool_name": "Edit",
        "tool_input": {
            "file_path": "/repo/src/app.rs",
            "old_string": "let a = 1;",
            "new_string": "let a = 2;\nlet b = 3;"
        }
    });
    let entry = claude_permission_entry(&edit, "s1", 1_700_000_000_000).unwrap();
    match entry.kind {
        Some(conversation_entry::Kind::Permission(p)) => {
            assert_eq!(p.question, "Make this edit to src/app.rs?");
            assert!(p.has_files);
            assert_eq!(p.files.len(), 1);
            assert_eq!(p.files[0].path, "src/app.rs");
            assert_eq!(p.files[0].change, PermissionFileChange::Update as i32);
            assert!(p.files[0].lines.iter().any(|l| l == "-let a = 1;"));
            assert!(p.files[0].lines.iter().any(|l| l == "+let a = 2;"));
        }
        other => panic!("expected Permission, got {other:?}"),
    }

    let mcp = serde_json::json!({
        "hook_event_name": "PermissionRequest",
        "session_id": "s1",
        "tool_name": "mcp__linear__create_issue",
        "tool_input": { "title": "Fix bug" }
    });
    let entry = claude_permission_entry(&mcp, "s1", 1_700_000_000_000).unwrap();
    match entry.kind {
        Some(conversation_entry::Kind::Permission(p)) => {
            assert_eq!(p.question, "Allow linear to run create_issue?");
        }
        other => panic!("expected Permission, got {other:?}"),
    }

    let exit_plan = serde_json::json!({
        "hook_event_name": "PermissionRequest",
        "session_id": "s1",
        "tool_name": "ExitPlanMode",
        "tool_input": {}
    });
    assert!(claude_permission_entry(&exit_plan, "s1", 1_700_000_000_000).is_none());
}
