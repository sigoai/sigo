//! `ChatService.ReadCommands` as a client calls it, with a stand-in for the agent's program (SIGO-1304).

mod common;

use prost::Message as _;

use common::{FakeAgent, Folder, Service, find, recorded, terminal};
use sigo_conversations::{ANTIGRAVITY_APP, CLAUDE_CODE_APP, CODEX_APP, TerminalFacts};
use sigo_protocol::chat::v1::{
    ChatCommand, ChatCommandKind as Kind, ChatCommandSource as Source,
    ChatCommandsProblemReason as Reason,
};

const CLAUDE_ANSWER: &str = "claude/2.1.358/initialize_response.json";

fn shown(command: &ChatCommand) -> (Kind, Source, &str, &str) {
    (
        command.kind(),
        command.source(),
        command.description.as_str(),
        command.hint.as_str(),
    )
}

#[tokio::test]
async fn claude_code_reports_its_own_commands_and_every_skill() {
    let agent = FakeAgent::new("claude", 1, &recorded(CLAUDE_ANSWER));
    let project = Folder::new();
    let service = Service::new(Some(terminal(
        CLAUDE_CODE_APP,
        agent.path(),
        project.join(""),
    )));
    let list = service.read_commands().await;

    assert_eq!(list.problem, None);
    assert_eq!(
        shown(find(&list, "/design")),
        (
            Kind::Skill,
            Source::Project,
            "Sigo test fixture skill design. Replies with a fixed marker line.",
            ""
        )
    );
    assert_eq!(
        shown(find(&list, "/sigofx:hello")),
        (
            Kind::Skill,
            Source::Plugin,
            "Sigo test fixture skill hello. Replies with a fixed marker line.",
            ""
        )
    );
    assert_eq!(
        shown(find(&list, "/compact")),
        (
            Kind::Command,
            Source::Builtin,
            "Free up context by summarizing the conversation so far",
            "<optional custom summarization instructions>"
        )
    );
    // From the person's folder, and from their account.
    for name in ["/personal-skill-01", "/anthropic-skills:computer-use"] {
        assert_eq!(find(&list, name).source(), Source::Personal, "{name}");
    }
    // Its own, but a prompt that takes words: it must not run at once.
    for name in ["/dataviz", "/deep-research"] {
        let command = find(&list, name);
        assert_eq!(
            (command.kind(), command.source()),
            (Kind::Skill, Source::Builtin),
            "{name}"
        );
    }
    assert_eq!(
        find(&list, "/dataviz").description,
        "Chart and dashboard design guidance"
    );
}

#[tokio::test]
async fn sigo_adds_what_claude_code_does_not_report_and_hides_its_plumbing() {
    let agent = FakeAgent::new("claude", 1, &recorded(CLAUDE_ANSWER));
    let project = Folder::new();
    let service = Service::new(Some(terminal(
        CLAUDE_CODE_APP,
        agent.path(),
        project.join(""),
    )));
    let list = service.read_commands().await;
    for name in [
        "/resume",
        "/rewind",
        "/status",
        "/permissions",
        "/memory",
        "/hooks",
        "/help",
        "/exit",
    ] {
        let command = find(&list, name);
        assert_eq!(
            (command.kind(), command.source()),
            (Kind::Command, Source::Builtin),
            "{name}"
        );
    }
    let names: Vec<&str> = list.commands.iter().map(|c| c.name.as_str()).collect();
    // Plumbing, a command that is gone, and other names of `/usage`, `/code-review` and the plugin's skill.
    for name in [
        "/__remote-workflow",
        "/workflow-launch-exec",
        "/heapdump",
        "/pr-comments",
        "/cost",
        "/review",
        "/hello",
    ] {
        assert!(!names.contains(&name), "{name} is listed");
    }
    let mut once = names.clone();
    once.sort_unstable();
    once.dedup();
    assert_eq!(once.len(), names.len());
}

#[tokio::test]
async fn what_claude_code_reports_wins_over_what_sigo_adds() {
    let agent = FakeAgent::new(
        "claude",
        1,
        concat!(
            r#"{"type":"system","subtype":"init"}"#,
            "\n",
            r#"{"type":"control_response","response":{"response":{"commands":["#,
            r#"{"name":"status","description":"Its own words","argumentHint":"[now]","builtin":true},"#,
            r#"{"name":"leave","description":"Go","argumentHint":"","builtin":true,"aliases":["exit"]}"#,
            "]}}}\n"
        ),
    );
    let project = Folder::new();
    let service = Service::new(Some(terminal(
        CLAUDE_CODE_APP,
        agent.path(),
        project.join(""),
    )));
    let list = service.read_commands().await;
    assert_eq!(
        shown(find(&list, "/status")),
        (Kind::Command, Source::Builtin, "Its own words", "[now]")
    );
    assert!(!list.commands.iter().any(|c| c.name == "/exit"));
}

#[tokio::test]
async fn claude_code_is_asked_in_the_terminals_folder_without_side_effects() {
    let agent = FakeAgent::new("claude", 1, &recorded(CLAUDE_ANSWER));
    let project = Folder::new();
    let service = Service::new(Some(terminal(
        CLAUDE_CODE_APP,
        agent.path(),
        project.join(""),
    )));
    service.read_commands().await;

    assert_eq!(
        agent.noted("cwd").trim(),
        project.join("").to_str().unwrap().trim_end_matches('/')
    );
    let args = agent.noted("args");
    let args: Vec<&str> = args.lines().collect();
    for arg in [
        "-p",
        "--no-session-persistence",
        "--strict-mcp-config",
        r#"{"disableAllHooks":true}"#,
    ] {
        assert!(args.contains(&arg), "{arg} is missing in {args:?}");
    }
    let home = format!(
        "CLAUDE_CONFIG_DIR={}",
        service.home.join("claude").display()
    );
    assert!(agent.noted("env").lines().any(|line| line == home));
    // Nothing for the model: one question about itself.
    let asked = agent.noted("asked");
    assert_eq!(asked.lines().count(), 1);
    assert!(asked.contains(r#""subtype":"initialize""#));
    assert_eq!(agent.runs(), 1);
    assert!(agent.leaves_nothing().await);
}

#[tokio::test]
async fn a_list_that_cannot_be_read_says_so_and_is_not_an_empty_one() {
    let project = Folder::new();
    let fails = FakeAgent::that_fails("claude");
    let strange = FakeAgent::new(
        "claude",
        1,
        "{\"type\":\"control_response\",\"response\":{\"account\":\"somebody\"}}\n",
    );
    for agent in [fails, strange] {
        let service = Service::new(Some(terminal(
            CLAUDE_CODE_APP,
            agent.path(),
            project.join(""),
        )));
        let list = service.read_commands().await;
        let problem = list.problem.unwrap();
        assert_eq!(
            (problem.reason(), problem.text.as_str()),
            (Reason::Failed, "Claude Code did not list them.")
        );
        assert_eq!(list.commands, []);
        assert!(agent.leaves_nothing().await);
    }

    let empty = FakeAgent::new(
        "claude",
        1,
        "{\"type\":\"control_response\",\"response\":{\"response\":{\"commands\":[]}}}\n",
    );
    let service = Service::new(Some(terminal(
        CLAUDE_CODE_APP,
        empty.path(),
        project.join(""),
    )));
    assert_eq!(service.read_commands().await.problem, None);
}

#[tokio::test]
async fn a_terminal_without_a_list_is_unsupported_or_gone() {
    let remote = TerminalFacts::remote(Some(CLAUDE_CODE_APP.to_owned()));
    let shell = TerminalFacts {
        live: true,
        app: Some("shell".to_owned()),
        ..TerminalFacts::default()
    };
    for (terminal, reason) in [
        (Some(remote), Reason::Unsupported),
        (Some(shell), Reason::Unsupported),
        (Some(TerminalFacts::default()), Reason::Unsupported),
        (None, Reason::Failed),
    ] {
        let list = Service::new(terminal).read_commands().await;
        let problem = list.problem.unwrap();
        assert_eq!(problem.reason(), reason);
        assert_ne!(problem.text, "");
    }
}

/// Until SIGO-1306 and SIGO-1307 read what these agents know themselves.
#[tokio::test]
async fn codex_and_antigravity_say_what_an_entry_is_and_where_it_comes_from() {
    let project = Folder::new();
    let write = |path: std::path::PathBuf, text: &str| {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    };
    write(project.join(".agents/skills/draw/SKILL.md"), "# Draw\n");
    write(
        project.join(".codex/commands/ship.md"),
        "---\ndescription: Ship it\nargument-hint: [file]\n---\n",
    );
    let nowhere = std::path::Path::new("/nowhere/agent");
    let codex = Service::new(Some(terminal(CODEX_APP, nowhere, project.join(""))));
    write(codex.home.join("codex/skills/draw/SKILL.md"), "Another\n");
    write(codex.home.join("codex/skills/mine/SKILL.md"), "Mine\n");
    let list = codex.read_commands().await;
    for (name, expected) in [
        ("$draw", (Kind::Skill, Source::Project, "Draw", "")),
        (
            "/ship",
            (Kind::Command, Source::Project, "Ship it", "[file]"),
        ),
        ("$mine", (Kind::Skill, Source::Personal, "Mine", "")),
        (
            "/diff",
            (
                Kind::Command,
                Source::Builtin,
                "Show the git diff, with untracked files",
                "",
            ),
        ),
    ] {
        assert_eq!(shown(find(&list, name)), expected, "{name}");
    }

    let agy = Service::new(Some(terminal(ANTIGRAVITY_APP, nowhere, project.join(""))));
    let list = agy.read_commands().await;
    assert_eq!(find(&list, "/usage").source(), Source::Builtin);
}

/// The messages as an app from before SIGO-1304 knows them.
#[derive(Clone, PartialEq, prost::Message)]
struct OlderResponse {
    #[prost(message, repeated, tag = "1")]
    commands: Vec<OlderCommand>,
}

#[derive(Clone, PartialEq, prost::Message)]
struct OlderCommand {
    #[prost(string, tag = "1")]
    name: String,
    #[prost(string, tag = "2")]
    description: String,
    #[prost(string, tag = "3")]
    hint: String,
}

#[tokio::test]
async fn an_older_app_still_lists_what_a_newer_host_daemon_sends() {
    let project = Folder::new();
    let codex = Service::new(Some(terminal(
        CODEX_APP,
        std::path::Path::new("/nowhere/agent"),
        project.join(""),
    )));
    let list = codex.read_commands().await;
    let older = OlderResponse::decode(list.encode_to_vec().as_slice()).unwrap();
    assert_eq!(older.commands.len(), list.commands.len());
    assert!(older.commands.iter().any(|command| command.name == "/diff"));

    let failed = Service::new(None).read_commands().await;
    let older = OlderResponse::decode(failed.encode_to_vec().as_slice()).unwrap();
    assert_eq!(older.commands, []);
}
