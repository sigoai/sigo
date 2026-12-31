//! What the person last asked an agent, for a list of agents (design decision 0261): `ChatService.ReadLastAsked` as a
//! client calls it, on the files that Claude Code writes.

mod common;

use std::fs;
use std::path::Path;

use common::{Service, terminal, the_terminal};
use sigo_conversations::{CLAUDE_CODE_APP, TerminalFacts};
use sigo_protocol::chat::v1::ChatServiceReadLastAskedRequest;
use sigo_rpc::RpcCallOptions;

const SESSION: &str = "f0fe98ac-0000-4000-8000-000000000001";

fn agent() -> TerminalFacts {
    TerminalFacts {
        pid: Some(42),
        ..terminal(CLAUDE_CODE_APP, Path::new("claude"), "/repo".into())
    }
}

fn line(id: usize, role: &str, content: &str) -> String {
    format!(
        r#"{{"type":"{role}","uuid":"u{id}","message":{{"role":"{role}","content":{content}}}}}"#
    )
}

/// Claude Code runs as process 42 with this transcript.
fn write(service: &Service, lines: &[String]) {
    let home = service.home.join("claude");
    fs::create_dir_all(home.join("sessions")).unwrap();
    fs::create_dir_all(home.join("projects/-repo")).unwrap();
    fs::write(
        home.join("sessions/42.json"),
        format!(r#"{{"sessionId":"{SESSION}","cwd":"/repo"}}"#),
    )
    .unwrap();
    fs::write(
        home.join(format!("projects/-repo/{SESSION}.jsonl")),
        lines.join("\n") + "\n",
    )
    .unwrap();
}

async fn asked(service: &Service) -> Vec<String> {
    let request = ChatServiceReadLastAskedRequest {
        terminals: vec![the_terminal()],
    };
    let answer = service
        .client
        .read_last_asked(&request, RpcCallOptions::default())
        .await
        .unwrap();
    answer.asked
}

#[tokio::test]
async fn the_newest_message_of_the_person_counts_on_one_line() {
    let service = Service::new(Some(agent()));
    let tool = r#"[{"type":"tool_result","tool_use_id":"t1","content":"ok"}]"#;
    write(
        &service,
        &[
            line(1, "user", r#""What changed?""#),
            line(2, "assistant", r#"[{"type":"text","text":"Two files."}]"#),
            line(3, "user", r#""\n  Then run\n\n the   tests ""#),
            line(
                4,
                "assistant",
                r#"[{"type":"tool_use","id":"t1","name":"Bash","input":{}}]"#,
            ),
            line(5, "user", tool),
        ],
    );
    assert_eq!(asked(&service).await, ["Then run the tests"]);
}

#[tokio::test]
async fn a_message_before_much_work_is_found_and_a_long_one_is_cut() {
    let service = Service::new(Some(agent()));
    let mut lines = vec![line(1, "user", &format!(r#""{}""#, "x".repeat(900)))];
    let text = "y".repeat(100_000);
    // More than the part of the file that is read first.
    lines.extend((2..32).map(|id| {
        line(
            id,
            "assistant",
            &format!(r#"[{{"type":"text","text":"{text}"}}]"#),
        )
    }));
    write(&service, &lines);
    assert_eq!(asked(&service).await, ["x".repeat(240)]);
}

#[tokio::test]
async fn a_terminal_without_an_answer_has_an_empty_one() {
    let service = Service::new(None);
    assert_eq!(asked(&service).await, [""]);
    // The agent runs and nobody asked it anything.
    service.becomes(agent());
    assert_eq!(asked(&service).await, [""]);
    write(&service, &[line(1, "user", r#""What changed?""#)]);
    assert_eq!(asked(&service).await, ["What changed?"]);
    // Its files are on another machine, so the ones here with this process id are somebody else's.
    service.becomes(TerminalFacts {
        remote_machine: true,
        ..agent()
    });
    assert_eq!(asked(&service).await, [""]);
}

#[tokio::test]
async fn more_terminals_than_a_window_shows_are_refused() {
    let service = Service::new(Some(agent()));
    let request = ChatServiceReadLastAskedRequest {
        terminals: vec![the_terminal(); 65],
    };
    let answer = service
        .client
        .read_last_asked(&request, RpcCallOptions::default())
        .await;
    assert!(answer.is_err());
}
