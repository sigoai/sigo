//! `ChatService.ReadCommands` for Antigravity (SIGO-1307). The folders and the winners are what agy 1.6.1 answered to
//! `agy -p /skills --output-format json` for the same files.

mod common;

use std::collections::BTreeSet;
use std::fs;
use std::path::Path;

use common::{Folder, Service, find, terminal};
use sigo_conversations::ANTIGRAVITY_APP;
use sigo_protocol::chat::v1::{
    ChatCommandKind as Kind, ChatCommandSource as Source, ChatServiceReadCommandsResponse,
};

struct Setup {
    project: Folder,
    service: Service,
}

impl Setup {
    /// A repository, with the terminal in its folder `cwd`.
    fn new(cwd: &str) -> Self {
        let project = Folder::new();
        fs::create_dir_all(project.join(".git")).unwrap();
        fs::create_dir_all(project.join(cwd)).unwrap();
        let service = Service::new(Some(terminal(
            ANTIGRAVITY_APP,
            Path::new("/nowhere/agy"),
            project.join(cwd),
        )));
        Self { project, service }
    }

    fn write(&self, path: &str, text: &str) {
        write(&self.project, path, text);
    }

    /// A skill of the project, described by where it is.
    fn skill(&self, folder: &str, name: &str) {
        skill(&self.project, folder, name);
    }

    /// A skill in the person's home.
    fn personal(&self, folder: &str, name: &str) {
        skill(&self.service.home, folder, name);
    }

    async fn list(&self) -> ChatServiceReadCommandsResponse {
        let list = self.service.read_commands().await;
        assert_eq!(list.problem, None);
        let names: BTreeSet<&str> = list.commands.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names.len(), list.commands.len(), "a name is listed twice");
        list
    }
}

fn write(folder: &Folder, path: &str, text: &str) {
    let path = folder.join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn skill(home: &Folder, folder: &str, name: &str) {
    let text = format!("---\nname: {name}\ndescription: {folder}\n---\nWords\n");
    write(home, &format!("{folder}/{name}/SKILL.md"), &text);
}

fn has(list: &ChatServiceReadCommandsResponse, name: &str) -> bool {
    list.commands.iter().any(|command| command.name == name)
}

/// Its source and its description, which says where it was read.
fn from<'a>(list: &'a ChatServiceReadCommandsResponse, name: &str) -> (Source, &'a str) {
    let command = find(list, name);
    assert_eq!(command.kind(), Kind::Skill, "{name}");
    (command.source(), &command.description)
}

#[tokio::test]
async fn its_own_commands_are_those_of_its_menu() {
    let recorded = fs::read_to_string(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/conversations/agy/1.6.1/slash_popup.txt"),
    )
    .unwrap();
    let in_menu: BTreeSet<&str> = recorded
        .lines()
        .filter_map(|line| line.split_whitespace().next())
        .filter(|name| !name.starts_with("/personal-") && !name.starts_with("/design"))
        .collect();
    let list = Setup::new("").list().await;
    let listed: BTreeSet<&str> = list.commands.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(listed, in_menu);

    // The menu writes the other name of a command behind it: `/clear (new)`.
    for line in recorded.lines() {
        let mut words = line.split_whitespace();
        let (name, other) = (words.next().unwrap(), words.next().unwrap_or_default());
        if !in_menu.contains(name) {
            continue;
        }
        let other = other
            .strip_prefix('(')
            .and_then(|other| other.strip_suffix(')'))
            .map(|other| format!("/{other}"));
        let aliases: Vec<String> = other.into_iter().collect();
        assert_eq!(find(&list, name).aliases, aliases, "{name}");
    }

    let shown = |name| {
        let command = find(&list, name);
        (command.kind(), command.source(), command.hint.as_str())
    };
    assert_eq!(shown("/usage"), (Kind::Command, Source::Builtin, ""));
    assert_eq!(
        shown("/model"),
        (Kind::Command, Source::Builtin, "[model] [prompt]")
    );
    assert_eq!(shown("/rename"), (Kind::Command, Source::Builtin, "<name>"));
    // Prompts for the model: they must not run at once.
    assert_eq!(shown("/goal"), (Kind::Skill, Source::Builtin, ""));
    assert_eq!(shown("/swarm"), (Kind::Skill, Source::System, ""));
}

#[tokio::test]
async fn a_project_skill_is_read_at_every_level_and_the_one_nearest_the_root_wins() {
    let setup = Setup::new("app/web");
    for level in ["", "app/", "app/web/"] {
        for folder in [".agents", ".agent", "_agents", "_agent"] {
            setup.skill(&format!("{level}{folder}/skills"), "everywhere");
        }
    }
    setup.skill("_agents/skills", "weak-at-root");
    setup.skill("app/web/.agent/skills", "weak-at-root");
    setup.skill("app/_agent/skills", "between");
    setup.skill("app/web/.agents/skills", "here");
    setup.skill("app/web/below/.agents/skills", "below");
    setup.skill(".claude/skills", "of-another-agent");
    setup.skill(".agents/skills/group", "in-a-group");
    let list = setup.list().await;
    for (name, folder) in [
        ("/everywhere", ".agent/skills"),
        ("/weak-at-root", "_agents/skills"),
        ("/between", "app/_agent/skills"),
        ("/here", "app/web/.agents/skills"),
    ] {
        assert_eq!(from(&list, name), (Source::Project, folder), "{name}");
    }
    for name in ["/below", "/of-another-agent", "/in-a-group"] {
        assert!(!has(&list, name), "{name}");
    }
}

#[tokio::test]
async fn a_personal_skill_comes_after_the_projects_and_before_the_shipped_ones() {
    let setup = Setup::new("");
    let homes = [
        ".gemini/antigravity-cli/skills",
        ".gemini/config/skills",
        ".gemini/skills",
        "shared",
        ".agents/skills",
    ];
    let shared = setup.service.home.join("shared");
    write(
        &setup.service.home,
        ".gemini/config/skills.json",
        &format!(r#"{{"entries":[{{"path":"{}"}}]}}"#, shared.display()),
    );
    // Each name is in one home and in all that lose against it.
    for (at, home) in homes.iter().enumerate() {
        for from in 0..=at {
            setup.personal(home, &format!("personal-{from}"));
        }
        setup.personal(home, "of-the-project");
    }
    setup.skill(".agents/skills", "of-the-project");
    setup.personal(".agents/skills", "swarm");
    let list = setup.list().await;
    for (at, home) in homes.iter().enumerate() {
        let name = format!("/personal-{at}");
        assert_eq!(from(&list, &name), (Source::Personal, *home), "{name}");
    }
    assert_eq!(
        from(&list, "/of-the-project"),
        (Source::Project, ".agents/skills")
    );
    assert_eq!(from(&list, "/swarm"), (Source::Personal, ".agents/skills"));
}

#[tokio::test]
async fn a_list_in_the_project_names_more_folders_but_none_outside_it() {
    let setup = Setup::new("app");
    let outside = Folder::new();
    skill(&outside, "skills", "outside");
    setup.write(
        ".agents/skills.json",
        &format!(
            r#"{{"entries":[
                {{"path":"tools/one","exclude":["not-this"]}},
                {{"path":"tools/two","include_only":["only-this"]}},
                {{"path":"tools/single/alone"}},
                {{"path":"{}"}}, {{"path":"missing"}}, {{}}, 3],
              "inherits":[{{"path":"tools/more.json"}}]}}"#,
            outside.join("skills").display()
        ),
    );
    setup.write(
        "tools/more.json",
        r#"{"entries":[{"path":"tools/more"}],"inherits":[{"path":"tools/more.json"}]}"#,
    );
    setup.write("app/.agents/skills.json", r#"{"entries":[{"path":"own"}]}"#);
    for (folder, name) in [
        ("tools/one", "this"),
        ("tools/one", "not-this"),
        ("tools/one", "in-both"),
        ("tools/two", "only-this"),
        ("tools/two", "nor-this"),
        ("tools/single", "alone"),
        ("tools/more", "inherited"),
        ("app/own", "beside-the-list"),
        (".agents/skills", "in-both"),
    ] {
        setup.skill(folder, name);
    }
    std::os::unix::fs::symlink(
        outside.join("skills/outside"),
        setup.project.join(".agents/skills/linked"),
    )
    .unwrap();
    std::os::unix::fs::symlink(
        setup.project.join("tools/two/nor-this"),
        setup.project.join(".agents/skills/linked-inside"),
    )
    .unwrap();
    let list = setup.list().await;
    for (name, folder) in [
        ("/this", "tools/one"),
        ("/only-this", "tools/two"),
        ("/alone", "tools/single"),
        ("/inherited", "tools/more"),
        ("/beside-the-list", "app/own"),
        ("/in-both", ".agents/skills"),
        ("/nor-this", "tools/two"),
    ] {
        assert_eq!(from(&list, name), (Source::Project, folder), "{name}");
    }
    assert!(!has(&list, "/not-this"));
    assert!(!has(&list, "/outside"));
}

#[tokio::test]
async fn a_plugins_skill_has_the_plugins_name_before_it() {
    let setup = Setup::new("");
    let plugin = |folder: &str, name: &str| {
        setup.write(&format!("{folder}/plugin.json"), "{}");
        setup.skill(&format!("{folder}/skills"), name);
    };
    plugin(".agents/plugins/kit", "draw");
    setup.skill(".agents/skills", "draw");
    // The folder's name counts, and the first plugin with a name hides the others.
    setup.write(
        ".agents/plugins/kit/plugin.json",
        r#"{"name":"Other name"}"#,
    );
    plugin(".agent/plugins/twice", "first");
    plugin(".agents/plugins/twice", "second");
    setup.write(
        ".agents/plugins/twice/plugin.json",
        r#"{"skills":["./more"]}"#,
    );
    setup.write(
        ".agents/plugins/field/plugin.json",
        r#"{"skills":"./more/"}"#,
    );
    setup.skill(".agents/plugins/field/more", "listed");
    setup.write(".agents/plugins/gem/.gemini-plugin/plugin.json", "{}");
    setup.skill(".agents/plugins/gem/skills", "cut");
    setup.skill(".agents/plugins/no-manifest/skills", "lost");
    setup.write(".agents/plugins/broken/plugin.json", "{oops");
    setup.skill(".agents/plugins/broken/skills", "lost");
    // One that a list names has no name before its skills, and wins.
    setup.write(
        ".agents/plugins.json",
        r#"{"entries":[{"path":"tools/plugins"}]}"#,
    );
    plugin("tools/plugins/named", "review");
    setup.skill(".agents/skills", "review");

    let home = &setup.service.home;
    for (at, name) in [
        (".gemini/config/plugins/mine", "one"),
        (".gemini/antigravity-cli/plugins/yours", "two"),
        (".gemini/plugins/theirs", "three"),
        (".gemini/config/plugins/off", "four"),
        (".gemini/config/plugins/ships-off", "five"),
        (".gemini/config/plugins/ships-off-but-on", "six"),
        (".agents/plugins/nobodys", "seven"),
    ] {
        let off = if at.contains("ships-off") {
            r#"{"disabled":true}"#
        } else {
            "{}"
        };
        write(home, &format!("{at}/plugin.json"), off);
        skill(home, &format!("{at}/skills"), name);
    }
    write(
        home,
        ".gemini/config/config.json",
        r#"{"plugins":{"off":{"enabled":false},"ships-off-but-on":{"enabled":true}}}"#,
    );

    let list = setup.list().await;
    let mut plugins: Vec<&str> = list
        .commands
        .iter()
        .filter(|command| command.source() == Source::Plugin)
        .map(|command| command.name.as_str())
        .collect();
    plugins.sort_unstable();
    assert_eq!(
        plugins,
        [
            "/field:..:more:listed",
            "/gem:cut",
            "/kit:draw",
            "/mine:one",
            "/review",
            "/ships-off-but-on:six",
            "/theirs:three",
            "/twice:first",
            "/yours:two",
        ]
    );
    assert_eq!(from(&list, "/draw"), (Source::Project, ".agents/skills"));
}

#[tokio::test]
async fn a_skill_that_cannot_be_read_is_left_out_and_the_others_stay() {
    let setup = Setup::new("");
    let write = |name: &str, text: &str| {
        setup.write(&format!(".agents/skills/{name}/SKILL.md"), text);
    };
    write("empty", "");
    write("no-front-matter", "# Title\n");
    write("not-closed", "---\nname: not-closed\n");
    write("not-yaml", "---\nname: not-yaml\ndescription: [oops\n---\n");
    write("no-field", "---\nname: no-field\nwords\n---\n");
    write("has-space", "---\nname: has space\n---\n");
    let long = "long ".repeat(20_000);
    write(
        "too-large",
        &format!("---\nname: too-large\ndescription: {long}\n---\n"),
    );
    setup.write(".agents/skills/no-file/README.md", "Words\n");
    fs::create_dir_all(setup.project.join(".agents/skills/folder/SKILL.md")).unwrap();
    std::os::unix::fs::symlink("nowhere", setup.project.join(".agents/skills/gone")).unwrap();
    let pipe = setup.project.join(".agents/skills/pipe");
    fs::create_dir_all(&pipe).unwrap();
    let made = std::process::Command::new("mkfifo")
        .arg(pipe.join("SKILL.md"))
        .status()
        .unwrap();
    assert!(made.success());

    write(
        "long-body",
        &format!("---\nname: long-body\ndescription: Fine\n---\n{long}"),
    );
    write("by-folder", "\n---\r\ndescription: No name\r\n---\r\n");
    write(
        "written",
        "---\nname: 'written'\ndescription: Runs checks: all of them\nargument-hint: \"[file]\"\nmetadata:\n  name: other\n---\n",
    );
    write(
        "folded",
        "---\nname: folded\ndescription: >-\n  Two\n  lines\n---\n",
    );
    let list = setup.list().await;
    let mut skills: Vec<(&str, &str, &str)> = list
        .commands
        .iter()
        .filter(|command| command.source() == Source::Project)
        .map(|c| (c.name.as_str(), c.description.as_str(), c.hint.as_str()))
        .collect();
    skills.sort_unstable();
    assert_eq!(
        skills,
        [
            ("/by-folder", "No name", ""),
            ("/folded", "Two lines", ""),
            ("/long-body", "Fine", ""),
            ("/written", "Runs checks: all of them", "[file]"),
        ]
    );
}

#[tokio::test]
async fn a_name_that_its_menu_gives_to_something_else_is_no_skill() {
    let setup = Setup::new("");
    for name in ["help", "new", "grill-me"] {
        setup.skill(".agents/skills", name);
    }
    // Hidden from the menu, it still wins over the personal one.
    setup.write(
        ".agents/skills/quiet/SKILL.md",
        "---\nname: quiet\ndisable-slash-command: true\n---\n",
    );
    setup.personal(".agents/skills", "quiet");
    let list = setup.list().await;
    assert_eq!(find(&list, "/help").source(), Source::Builtin);
    assert_eq!(find(&list, "/grill-me").source(), Source::Builtin);
    assert!(!has(&list, "/new"));
    assert!(!has(&list, "/quiet"));
}

#[tokio::test]
async fn a_change_in_any_of_its_folders_is_in_the_next_list() {
    let setup = Setup::new("");
    let home = &setup.service.home;
    setup.list().await;
    setup.write(".agent/plugins/kit/plugin.json", "{}");
    setup.skill(".agent/plugins/kit/skills", "one");
    assert!(has(&setup.list().await, "/kit:one"));
    setup.write(".agent/plugins/kit/plugin.json", r#"{"disabled":true}"#);
    assert!(!has(&setup.list().await, "/kit:one"));
    setup.skill("tools/two", "two");
    setup.write(
        "_agents/skills.json",
        r#"{"entries":[{"path":"tools/two"}]}"#,
    );
    assert!(has(&setup.list().await, "/two"));
    setup.skill("tools/two", "three");
    assert!(has(&setup.list().await, "/three"));
    write(home, ".gemini/config/plugins/mine/plugin.json", "{}");
    skill(home, ".gemini/config/plugins/mine/skills", "four");
    assert!(has(&setup.list().await, "/mine:four"));
    write(
        home,
        ".gemini/config/config.json",
        r#"{"plugins":{"mine":{"enabled":false}}}"#,
    );
    assert!(!has(&setup.list().await, "/mine:four"));
}

#[tokio::test]
async fn a_change_is_seen_at_the_next_reading_wherever_the_skill_is() {
    let setup = Setup::new("app/web");
    let home = &setup.service.home;
    let entries = |path: &str| format!(r#"{{"entries":[{{"path":"{path}"}}]}}"#);
    // In the project's lists: a folder of the person is outside the project, so only the person's list may name it.
    setup.write(
        "app/web/.agents/skills.json",
        r#"{"entries":[{"path":"tools/top"}],"inherits":[{"path":"tools/more.json"}]}"#,
    );
    setup.write("tools/more.json", &entries("tools/inherited"));
    write(home, ".gemini/config/skills.json", &entries("~/shared"));
    setup.write(".agents/plugins/kit/plugin.json", "{}");
    let outside = Folder::new();
    setup.write(
        ".agents/plugins/kit/skills.json",
        &entries(outside.join("skills").to_str().unwrap()),
    );
    write(home, ".gemini/config/plugins.json", &entries("~/plugins"));
    setup.list().await;
    let changes: [(&str, &str, &Folder, &str); 7] = [
        ("top", "/top", &setup.project, "tools/top"),
        ("inherited", "/inherited", &setup.project, "tools/inherited"),
        ("shared", "/shared", home, "shared"),
        ("person", "/person", home, ".agents/skills"),
        ("old", "/old", home, ".gemini/skills"),
        ("plugged", "/plugged", home, "plugins/one/skills"),
        ("weak", "/weak", &setup.project, "_agent/skills"),
    ];
    write(home, "plugins/one/plugin.json", "{}");
    setup.list().await;
    for (name, listed, folder, place) in changes {
        skill(folder, place, name);
        assert!(has(&setup.list().await, listed), "{name}");
        fs::remove_dir_all(folder.join(place).join(name)).unwrap();
        assert!(!has(&setup.list().await, listed), "{name} is gone");
    }
    // A list that is written later, and one that inherits from it.
    setup.write("tools/more.json", &entries("tools/other"));
    setup.skill("tools/other", "other");
    assert!(has(&setup.list().await, "/other"));
}
