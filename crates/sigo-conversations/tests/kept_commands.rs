//! The list of an agent's commands and skills is kept between two reads (SIGO-1308): `ChatService` as a client calls it,
//! with a stand-in for the agent's program.

mod common;

use std::fs;
use std::time::{Duration, Instant};

use common::{FakeAgent, Folder, Service, terminal};
use herdr_client::types::AgentStatusState;
use sigo_conversations::{CLAUDE_CODE_APP, CODEX_APP, TerminalFacts};
use sigo_protocol::chat::v1::{
    ChatCommandsProblemReason as Reason, ChatServiceReadCommandsResponse,
};

/// What Claude Code prints when `names` are its commands.
fn reports(names: &[&str]) -> String {
    let commands: Vec<_> = names
        .iter()
        .map(|name| serde_json::json!({"name": name, "description": "", "source": "project"}))
        .collect();
    let answer = serde_json::json!({
        "type": "control_response",
        "response": {"response": {"commands": commands}},
    });
    format!("{answer}\n")
}

fn has(list: &ChatServiceReadCommandsResponse, name: &str) -> bool {
    list.commands.iter().any(|command| command.name == name)
}

fn idle(agent: &FakeAgent, project: &Folder) -> TerminalFacts {
    TerminalFacts {
        state: Some(AgentStatusState::Idle),
        ..terminal(CLAUDE_CODE_APP, agent.path(), project.join(""))
    }
}

/// Waits until the agent was started `runs` times and every process of it ended.
async fn was_asked(agent: &FakeAgent, runs: usize) {
    let until = Instant::now() + Duration::from_secs(20);
    while agent.runs() < runs {
        assert!(Instant::now() < until, "asked {} times", agent.runs());
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(agent.runs(), runs);
    assert!(agent.leaves_nothing().await);
}

fn write_skill(folder: &Folder, name: &str, text: &str) {
    let skill = folder.join(".claude/skills").join(name);
    fs::create_dir_all(&skill).unwrap();
    fs::write(skill.join("SKILL.md"), text).unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn an_open_chat_reads_the_list_ahead_and_every_menu_after_that_starts_nothing() {
    let agent = FakeAgent::new("claude", 1, &reports(&["ship"]));
    let project = Folder::new();
    let service = Service::new(Some(idle(&agent, &project)));
    let _chat = service.open_chat(30).await;
    was_asked(&agent, 1).await;
    for _ in 0..3 {
        assert!(has(&service.read_commands().await, "/ship"));
    }
    assert_eq!(agent.runs(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_watcher_of_the_status_reads_no_list_and_a_chat_beside_it_does() {
    let agent = FakeAgent::new("claude", 1, &reports(&["ship"]));
    let project = Folder::new();
    let service = Service::new(Some(idle(&agent, &project)));
    let _inbox = service.open_chat(0).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(agent.runs(), 0);
    let _chat = service.open_chat(30).await;
    was_asked(&agent, 1).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_open_chat_of_an_idle_agent_looks_at_nothing_also_when_a_skill_changes() {
    let agent = FakeAgent::new("claude", 1, &reports(&["ship"]));
    let project = Folder::new();
    let service = Service::new(Some(idle(&agent, &project)));
    let _chat = service.open_chat(30).await;
    was_asked(&agent, 1).await;
    // The look that the opening itself brings.
    tokio::time::sleep(Duration::from_millis(500)).await;
    let looks = service.looks();
    write_skill(&project, "ship", "# Ship\n");
    tokio::time::sleep(Duration::from_millis(2500)).await;
    assert_eq!((service.looks(), agent.runs()), (looks, 1));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_skill_that_the_agent_wrote_is_listed_when_its_turn_ends() {
    let agent = FakeAgent::new("claude", 1, &reports(&["ship"]));
    let project = Folder::new();
    let service = Service::new(Some(idle(&agent, &project)));
    let _chat = service.open_chat(30).await;
    was_asked(&agent, 1).await;
    service.becomes(TerminalFacts {
        state: Some(AgentStatusState::Working),
        ..idle(&agent, &project)
    });
    tokio::time::sleep(Duration::from_millis(300)).await;
    write_skill(&project, "draw", "# Draw\n");
    agent.answers(&reports(&["ship", "draw"]));
    service.becomes(idle(&agent, &project));
    was_asked(&agent, 2).await;
    assert!(has(&service.read_commands().await, "/draw"));
    assert_eq!(agent.runs(), 2);
}

#[tokio::test]
async fn a_new_a_changed_and_a_deleted_skill_or_command_is_seen_at_the_next_reading() {
    let agent = FakeAgent::new("claude", 1, &reports(&["ship"]));
    let project = Folder::new();
    fs::create_dir_all(project.join(".git")).unwrap();
    // The terminal is in a folder of the repository, whose skills stand at its root.
    fs::create_dir_all(project.join("apps/web")).unwrap();
    let service = Service::new(Some(terminal(
        CLAUDE_CODE_APP,
        agent.path(),
        project.join("apps/web"),
    )));
    service.read_commands().await;
    let changes: [&dyn Fn(); 6] = [
        &|| write_skill(&project, "draw", "# Draw\n"),
        &|| write_skill(&project, "draw", "# Dr4w\n"),
        &|| fs::remove_dir_all(project.join(".claude/skills/draw")).unwrap(),
        &|| {
            fs::create_dir_all(project.join("apps/web/.claude/commands/team")).unwrap();
            fs::write(project.join("apps/web/.claude/commands/team/go.md"), "Go").unwrap();
        },
        // The person's own, and a plugin.
        &|| {
            fs::create_dir_all(service.home.join("claude/skills/mine")).unwrap();
            fs::write(service.home.join("claude/skills/mine/SKILL.md"), "Mine").unwrap();
        },
        &|| {
            fs::create_dir_all(service.home.join("claude/plugins")).unwrap();
            fs::write(
                service.home.join("claude/plugins/installed_plugins.json"),
                "{}",
            )
            .unwrap();
        },
    ];
    for (at, change) in changes.iter().enumerate() {
        let name = format!("after-{at}");
        change();
        agent.answers(&reports(&[&name]));
        for _ in 0..2 {
            let list = service.read_commands().await;
            assert!(has(&list, &format!("/{name}")), "change {at}");
        }
        assert_eq!(agent.runs(), at + 2, "change {at}");
    }
    // Files that belong to a skill, the skills of another agent, and the project itself are not in the list.
    write_skill(&project, "deep", "# Deep\n");
    agent.answers(&reports(&["deep"]));
    service.read_commands().await;
    fs::write(project.join(".claude/skills/deep/notes.md"), "Notes").unwrap();
    fs::create_dir_all(project.join(".agents/skills/other")).unwrap();
    fs::write(project.join(".agents/skills/other/SKILL.md"), "Other").unwrap();
    fs::write(project.join("README.md"), "Read me").unwrap();
    service.read_commands().await;
    assert_eq!(agent.runs(), changes.len() + 2);
}

#[tokio::test]
async fn another_project_or_another_agent_in_the_terminal_has_a_list_of_its_own() {
    let agent = FakeAgent::new("claude", 1, &reports(&["one"]));
    let (one, other) = (Folder::new(), Folder::new());
    let service = Service::new(Some(idle(&agent, &one)));
    assert!(has(&service.read_commands().await, "/one"));

    service.becomes(idle(&agent, &other));
    agent.answers(&reports(&["other"]));
    let list = service.read_commands().await;
    assert!(has(&list, "/other") && !has(&list, "/one"));

    service.becomes(terminal(
        CODEX_APP,
        std::path::Path::new("/nowhere/agent"),
        one.join(""),
    ));
    assert!(!has(&service.read_commands().await, "/one"));

    // Both are still there.
    service.becomes(idle(&agent, &one));
    assert!(has(&service.read_commands().await, "/one"));
    assert_eq!(agent.runs(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn devices_that_ask_at_once_share_one_query() {
    let agent = FakeAgent::new("claude", 1, &reports(&["ship"]));
    let project = Folder::new();
    let service = Service::new(Some(idle(&agent, &project)));
    let read = || service.read_commands();
    let (a, b, c, d) = tokio::join!(read(), read(), read(), read());
    for list in [a, b, c, d] {
        assert!(has(&list, "/ship"));
    }
    assert_eq!(agent.runs(), 1);
}

#[tokio::test]
async fn a_list_that_cannot_be_read_again_stays_and_without_one_the_next_reading_tries_again() {
    let agent = FakeAgent::new("claude", 1, "");
    let project = Folder::new();
    let service = Service::new(Some(idle(&agent, &project)));
    let failed = service.read_commands().await;
    assert_eq!(failed.problem.unwrap().reason(), Reason::Failed);

    agent.answers(&reports(&["ship"]));
    assert!(has(&service.read_commands().await, "/ship"));

    agent.answers("");
    write_skill(&project, "draw", "# Draw\n");
    let list = service.read_commands().await;
    assert_eq!(list.problem, None);
    assert!(has(&list, "/ship"));

    agent.answers(&reports(&["ship", "draw"]));
    assert!(has(&service.read_commands().await, "/draw"));
    assert_eq!(agent.runs(), 4);
}

#[tokio::test]
async fn codex_is_asked_again_when_a_shared_skill_of_the_project_or_the_person_is_new() {
    let answer = "{\"id\":2,\"result\":{\"data\":[{\"skills\":[]}]}}\n";
    let agent = FakeAgent::new("codex", 3, answer);
    let project = Folder::new();
    let service = Service::new(Some(terminal(CODEX_APP, agent.path(), project.join(""))));
    service.read_commands().await;
    for (at, folder) in [
        project.join(".agents/skills/one"),
        service.home.join(".agents/skills/two"),
        service.home.join(".codex/skills/three"),
    ]
    .iter()
    .enumerate()
    {
        fs::create_dir_all(folder).unwrap();
        fs::write(folder.join("SKILL.md"), "Words").unwrap();
        service.read_commands().await;
        service.read_commands().await;
        assert_eq!(agent.runs(), at + 2, "{}", folder.display());
    }
    // Codex has no command files.
    fs::create_dir_all(service.home.join(".codex/commands")).unwrap();
    fs::write(service.home.join(".codex/commands/go.md"), "Go").unwrap();
    service.read_commands().await;
    assert_eq!(agent.runs(), 4);
}
