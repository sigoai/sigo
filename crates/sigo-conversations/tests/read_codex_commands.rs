//! `ChatService.ReadCommands` for Codex, with a stand-in for its program (SIGO-1306).

mod common;

use common::{FakeAgent, Folder, Service, find, recorded, terminal};
use sigo_conversations::CODEX_APP;
use sigo_protocol::chat::v1::{
    ChatCommand, ChatCommandKind as Kind, ChatCommandSource as Source,
    ChatCommandsProblemReason as Reason,
};

/// `initialize`, `initialized` and `skills/list`.
const QUESTIONS: usize = 3;

fn service(agent: &FakeAgent, project: &Folder) -> Service {
    Service::new(Some(terminal(CODEX_APP, agent.path(), project.join(""))))
}

fn shown(command: &ChatCommand) -> (Kind, Source, &str) {
    assert_eq!(command.hint, "", "Codex says nothing about it");
    (
        command.kind(),
        command.source(),
        command.description.as_str(),
    )
}

#[tokio::test]
async fn codex_reports_its_skills_and_where_they_come_from() {
    let answer = recorded("codex/0.179.0/skills_list_response.json");
    let agent = FakeAgent::new("codex", QUESTIONS, &answer);
    let list = service(&agent, &Folder::new()).read_commands().await;

    assert_eq!(list.problem, None);
    for (name, source, description) in [
        (
            "$design",
            Source::Project,
            "Sigo test fixture skill design. Replies with a fixed marker line.",
        ),
        (
            "$personal-skill-019",
            Source::Personal,
            "Personal skill 019 (redacted).",
        ),
        // Its long description is for the model.
        ("$skill-creator", Source::System, "Create or update a skill"),
    ] {
        assert_eq!(
            shown(find(&list, name)),
            (Kind::Skill, source, description),
            "{name}"
        );
    }
    // Only the id of a plugin says that a skill is one's; a name with a colon does not.
    for (name, source) in [
        ("$personal-plugin-1:skill-002", Source::Plugin),
        ("$personal-pack:skill-003", Source::Personal),
    ] {
        assert_eq!(find(&list, name).source(), source, "{name}");
    }
    let skills = list.commands.iter().filter(|c| c.name.starts_with('$'));
    assert_eq!(skills.count(), 117);
}

#[tokio::test]
async fn codexs_own_commands_come_from_the_table_and_run_as_commands() {
    let answer = recorded("codex/0.179.0/skills_list_response.json");
    let agent = FakeAgent::new("codex", QUESTIONS, &answer);
    let list = service(&agent, &Folder::new()).read_commands().await;

    for name in ["/model", "/diff", "/clear", "/subagents"] {
        let command = find(&list, name);
        assert_eq!(
            (command.kind(), command.source()),
            (Kind::Command, Source::Builtin),
            "{name}"
        );
        assert_ne!(command.description, "", "{name}");
    }
}

#[tokio::test]
async fn a_command_that_takes_words_says_which() {
    let answer = recorded("codex/0.179.0/skills_list_response.json");
    let agent = FakeAgent::new("codex", QUESTIONS, &answer);
    let list = service(&agent, &Folder::new()).read_commands().await;
    for (name, hint) in [
        ("/goal", "[<objective>|clear|edit|pause|resume]"),
        ("/rename", "[name]"),
        ("/raw", "[on|off]"),
        ("/diff", ""),
        ("/status", ""),
    ] {
        assert_eq!(find(&list, name).hint, hint, "{name}");
    }
}

#[tokio::test]
async fn a_skill_that_is_turned_off_is_not_listed_and_a_name_is_listed_once() {
    let agent = FakeAgent::new(
        "codex",
        QUESTIONS,
        concat!(
            r#"{"id":1,"result":{"codexHome":"/home/user/.codex"}}"#,
            "\n",
            r#"{"method":"warning","params":{"threadId":null,"message":"Something"}}"#,
            "\n",
            r#"{"id":2,"result":{"data":[{"cwd":"/work/project","errors":[],"skills":["#,
            r#"{"name":"off","description":"Off","scope":"repo","enabled":false,"pluginId":null},"#,
            r#"{"name":"draw","description":"Ours","scope":"repo","enabled":true,"pluginId":null},"#,
            r#"{"name":"draw","description":"Mine","scope":"user","enabled":true,"pluginId":null}"#,
            "]}]}}\n"
        ),
    );
    let list = service(&agent, &Folder::new()).read_commands().await;
    let skills: Vec<_> = list
        .commands
        .iter()
        .filter(|command| command.kind() == Kind::Skill)
        .map(|command| (command.name.as_str(), command.description.as_str()))
        .collect();
    assert_eq!(skills, [("$draw", "Ours")]);
}

#[tokio::test]
async fn codex_is_asked_about_the_terminals_folder_without_side_effects() {
    let answer = recorded("codex/0.179.0/skills_list_response.json");
    let agent = FakeAgent::new("codex", QUESTIONS, &answer);
    let project = Folder::new();
    let service = service(&agent, &project);
    service.read_commands().await;

    let folder = project.join("");
    let folder = folder.to_str().unwrap().trim_end_matches('/');
    assert_eq!(agent.noted("cwd").trim(), folder);
    assert_eq!(agent.noted("args").trim(), "app-server");
    let env = agent.noted("env");
    let home = format!("CODEX_HOME={}", service.home.join(".codex").display());
    assert!(env.lines().any(|line| line == home));
    // It would fetch the person's plugin marketplaces at every start.
    assert!(env.lines().any(|line| line == "GIT_ALLOW_PROTOCOL=none"));

    // No thread is started, so there is no conversation, no hook and no MCP server.
    let asked = agent.noted("asked");
    let asked: Vec<serde_json::Value> = asked
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let methods: Vec<_> = asked.iter().map(|ask| ask["method"].as_str()).collect();
    assert_eq!(
        methods,
        [Some("initialize"), Some("initialized"), Some("skills/list")]
    );
    let folders = asked[2]["params"]["cwds"].as_array().unwrap();
    assert_eq!(folders.len(), 1);
    assert_eq!(folders[0].as_str().unwrap().trim_end_matches('/'), folder);
    assert_eq!(agent.runs(), 1);
    assert!(agent.leaves_nothing().await);
}

#[tokio::test]
async fn a_list_that_codex_does_not_give_is_a_failed_one() {
    let refuses = "{\"id\":2,\"error\":{\"code\":-32600,\"message\":\"somebody\"}}\n";
    for agent in [
        FakeAgent::that_fails("codex"),
        FakeAgent::new("codex", QUESTIONS, refuses),
    ] {
        let list = service(&agent, &Folder::new()).read_commands().await;
        let problem = list.problem.unwrap();
        assert_eq!(
            (problem.reason(), problem.text.as_str()),
            (Reason::Failed, "Codex did not list them.")
        );
        assert_eq!(list.commands, []);
        assert!(agent.leaves_nothing().await);
    }
}
