use super::discovery::*;
use super::entries::*;
use super::parse::*;
use super::*;

#[test]
fn parses_codex_rollout_items_and_turn_aborted() {
    let mut parser = CodexLineParser::new();
    let meta = r#"{"type":"session_meta","payload":{"id":"s1","cwd":"/work/app","cli_version":"0.175.0"}}"#;
    assert!(matches!(parser.parse(meta), TranscriptLineResult::Ignored));

    let user = r#"{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"UserMessage","id":"u1","content":[{"type":"text","text":"Refactor"}]}}}"#;
    let TranscriptLineResult::Entries { entries, .. } = parser.parse(user) else {
        panic!("expected user message");
    };
    assert_eq!(entries.len(), 1);

    let cmd = r#"{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"CommandExecution","id":"c1","command":["/bin/zsh","-lc","cargo test"],"status":"completed","aggregated_output":"ok\n","exit_code":0}}}"#;
    let TranscriptLineResult::Entries { entries, .. } = parser.parse(cmd) else {
        panic!("expected command entries");
    };
    assert_eq!(entries.len(), 2);

    let stop = r#"{"type":"event_msg","payload":{"type":"turn_aborted","turn_id":"turn1","reason":"interrupted"}}"#;
    let TranscriptLineResult::Entries { entries, .. } = parser.parse(stop) else {
        panic!("expected stopped notice");
    };
    match entries[0].kind.as_ref() {
        Some(conversation_entry::Kind::Notice(n)) => {
            assert_eq!(n.id, "turn1:stopped");
            assert_eq!(n.text, "Stopped");
            assert_eq!(n.tone, NoticeTone::Stopped as i32);
        }
        other => panic!("expected Stopped notice, got {other:?}"),
    }
}

#[test]
fn parses_codex_permission_hook_report() {
    let json = serde_json::json!({
        "hook_event_name": "PermissionRequest",
        "session_id": "sess-1",
        "tool_name": "Bash",
        "tool_input": {
            "command": "curl https://example.com",
            "description": "network-access example.com"
        }
    });
    let entry = codex_permission_entry(&json, "sess-1", 1_700_000_000_000).unwrap();
    match entry.kind {
        Some(conversation_entry::Kind::Permission(p)) => {
            assert_eq!(p.question, "Allow network access to example.com?");
            assert_eq!(p.options[0].text, "Yes, just this once");
            assert_eq!(p.command.as_deref(), Some("curl https://example.com"));
        }
        other => panic!("expected Permission, got {other:?}"),
    }
}

#[test]
fn rejects_non_uuid_codex_token_for_path_safety() {
    let reports = Path::new("/tmp/codex-chat");
    assert!(codex_report_path(reports, "../escape").is_none());
    assert!(codex_report_path(reports, "019b0000-0000-7000-8000-000000000012").is_some());
}

#[test]
fn parses_codex_apply_patch_permission_with_files_and_mcp_permission() {
    let patch = serde_json::json!({
        "hook_event_name": "PermissionRequest",
        "session_id": "sess-1",
        "cwd": "/work/repo",
        "tool_name": "apply_patch",
        "tool_input": {
            "command": "*** Begin Patch\n*** Update File: src/lib.rs\n@@\n-old\n+new1\n+new2\n*** Add File: src/extra.rs\n+hello\n*** End Patch"
        }
    });
    let entry = codex_permission_entry(&patch, "sess-1", 1_700_000_000_000).unwrap();
    match entry.kind {
        Some(conversation_entry::Kind::Permission(p)) => {
            assert_eq!(p.question, "Would you like to make the following edits?");
            assert!(p.has_files);
            assert_eq!(p.files.len(), 2);
            assert_eq!(p.files[0].path, "src/lib.rs");
            assert_eq!(p.files[0].change, PermissionFileChange::Update as i32);
            assert_eq!(p.files[0].lines, vec!["@@", "-old", "+new1", "+new2"]);
            assert_eq!(p.files[1].path, "src/extra.rs");
            assert_eq!(p.files[1].change, PermissionFileChange::Add as i32);
            assert_eq!(p.files[1].lines, vec!["+hello"]);
        }
        other => panic!("expected Permission, got {other:?}"),
    }

    let mcp = serde_json::json!({
        "hook_event_name": "PermissionRequest",
        "session_id": "sess-1",
        "tool_name": "mcp__github__list_prs",
        "tool_input": { "repo": "sigo" }
    });
    let entry = codex_permission_entry(&mcp, "sess-1", 1_700_000_000_000).unwrap();
    match entry.kind {
        Some(conversation_entry::Kind::Permission(p)) => {
            assert_eq!(p.question, "Allow github to run list_prs?");
            assert_eq!(p.options.len(), 1);
            assert_eq!(p.escape.as_deref(), Some("Cancel"));
        }
        other => panic!("expected Permission, got {other:?}"),
    }
}

#[test]
fn parses_codex_plan_mode_request_user_input_and_async_agent_questions() {
    let mut parser = CodexLineParser::new();
    let req_line = r#"{"type":"response_item","payload":{"type":"function_call","name":"request_user_input","call_id":"call-1","arguments":"{\"questions\":[{\"header\":\"Scope\",\"question\":\"Which package?\",\"options\":[{\"label\":\"Web\"},{\"label\":\"Mobile\"}]}]}"}}"#;
    let TranscriptLineResult::Entries { entries, .. } = parser.parse(req_line) else {
        panic!("expected tool_call for request_user_input");
    };
    assert_eq!(entries.len(), 1);
    match entries[0].kind.as_ref() {
        Some(conversation_entry::Kind::ToolCall(tc)) => {
            assert_eq!(tc.tool_use_id, "call-1");
            let ask = tc.ask.as_ref().expect("ask payload");
            assert_eq!(ask.header.as_deref(), Some("Scope"));
            assert_eq!(ask.options.len(), 2);
            assert_eq!(ask.options[0].label, "Web");
        }
        other => panic!("expected ToolCall, got {other:?}"),
    }

    let out_line = r#"{"type":"response_item","payload":{"type":"function_call_output","call_id":"call-1","output":"ok"}}"#;
    let TranscriptLineResult::Entries { entries, .. } = parser.parse(out_line) else {
        panic!("expected tool_result for call-1");
    };
    assert_eq!(entries.len(), 1);

    let async_q = r#"{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"AgentMessage","id":"a1","content":[{"type":"Text","text":"Need your choice"}],"questions":[{"title":"Pick one?","options":["Alpha","Beta"]}]}}}"#;
    let TranscriptLineResult::Entries { entries, .. } = parser.parse(async_q) else {
        panic!("expected agent message with ask");
    };
    match entries[0].kind.as_ref() {
        Some(conversation_entry::Kind::Message(m)) => {
            let ask = m.ask.as_ref().expect("message ask");
            assert_eq!(ask.question, "Pick one?");
            assert_eq!(ask.options[0].keys, vec!["shift+left", "1"]);
            assert_eq!(ask.options[1].keys, vec!["shift+left", "2"]);
        }
        other => panic!("expected Message, got {other:?}"),
    }

    let reply_line = r#"{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"UserMessage","id":"u2","content":[{"type":"text","text":"<send_user_message_question_reply>[{\"answer\":\"Alpha\"}]</send_user_message_question_reply>"}]}}}"#;
    let TranscriptLineResult::Entries { entries, .. } = parser.parse(reply_line) else {
        panic!("expected unwrapped user reply");
    };
    match entries[0].kind.as_ref() {
        Some(conversation_entry::Kind::Message(m)) => {
            assert_eq!(m.text, "Alpha");
        }
        other => panic!("expected Message, got {other:?}"),
    }
}
