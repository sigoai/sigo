//! What an agent works on and where, for a list of agents (design decision 0261): `ChatService.ReadAgentWork` as a
//! client calls it, on the files that Claude Code writes.

mod common;

use std::fs;
use std::path::Path;

use common::{Service, terminal, the_terminal};
use sigo_conversations::{CLAUDE_CODE_APP, CODEX_APP, TerminalFacts};
use sigo_protocol::chat::v1::{ChatAgentWork, ChatServiceReadAgentWorkRequest};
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

async fn work(service: &Service) -> Vec<ChatAgentWork> {
    let request = ChatServiceReadAgentWorkRequest {
        terminals: vec![the_terminal()],
    };
    let answer = service
        .client
        .read_agent_work(&request, RpcCallOptions::default())
        .await
        .unwrap();
    answer.agents
}

async fn asked(service: &Service) -> Vec<String> {
    let agents = work(service).await.into_iter();
    agents.map(|agent| agent.asked).collect()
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
    let request = ChatServiceReadAgentWorkRequest {
        terminals: vec![the_terminal(); 65],
    };
    let answer = service
        .client
        .read_agent_work(&request, RpcCallOptions::default())
        .await;
    assert!(answer.is_err());
}

#[tokio::test]
async fn a_command_counts_when_the_person_wrote_something_after_it() {
    let service = Service::new(Some(agent()));
    let command = |name: &str, args: &str| {
        format!(r#""<command-name>/{name}</command-name>\n<command-args>{args}</command-args>""#)
    };
    write(
        &service,
        &[
            line(1, "user", &command("goal", "Ship the desktop app")),
            line(2, "user", &command("model", "")),
            line(3, "user", r#""<bash-input>git status -s</bash-input>""#),
        ],
    );
    assert_eq!(asked(&service).await, ["/goal Ship the desktop app"]);
}

/// Its process holds no file open then, and its screen has the words.
#[tokio::test]
async fn codex_in_its_daemon_mode_is_read_from_its_screen() {
    let service = Service::new(Some(TerminalFacts {
        pid: Some(42),
        ..terminal(CODEX_APP, Path::new("codex"), "/repo".into())
    }));
    service.shows("\u{203a} Ask Codex to do anything\n");
    assert_eq!(asked(&service).await, [""]);
    service.shows(
        "\u{203a} Look at the build\n\n\u{2022} It is green.\n  \u{203a} not a message\n\n\
         \u{203a} main has new code, so make\n  another release\n\n\u{2022} On it.\n\n\
         \u{203a} Ask Codex to do anything\n\n  gpt-5 high\n",
    );
    assert_eq!(
        asked(&service).await,
        ["main has new code, so make another release"]
    );
}

/// Its terminal and its process stay in the folder where they started.
#[tokio::test]
async fn an_agent_that_went_to_a_worktree_has_the_branch_of_it() {
    let service = Service::new(Some(agent()));
    let repo = service.home.join("repo");
    let tree = repo.join(".worktrees/fix-pay");
    let git = repo.join(".git/worktrees/fix-pay");
    fs::create_dir_all(tree.join("src")).unwrap();
    fs::create_dir_all(&git).unwrap();
    fs::write(repo.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
    fs::write(git.join("HEAD"), "ref: refs/heads/fix/pay\n").unwrap();
    fs::write(tree.join(".git"), format!("gitdir: {}\n", git.display())).unwrap();
    let at = |id: usize, folder: &Path| {
        let cwd = folder.display();
        format!(
            r#"{{"type":"user","uuid":"u{id}","cwd":"{cwd}","gitBranch":"main","message":{{"role":"user","content":"Fix it"}}}}"#
        )
    };
    let branch = async || work(&service).await.remove(0).branch;

    write(&service, &[at(1, &repo)]);
    assert_eq!(branch().await, "main");
    // What it writes about the branch can be late.
    write(&service, &[at(1, &repo), at(2, &tree.join("src"))]);
    assert_eq!(branch().await, "fix/pay");
    fs::write(git.join("HEAD"), "0f3c1d2e\n").unwrap();
    assert_eq!(branch().await, "fix-pay");
    // Not the branch of the folder around it.
    fs::remove_dir_all(&tree).unwrap();
    assert_eq!(branch().await, "");
}
