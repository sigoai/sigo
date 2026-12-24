//! Behavioral tests for `sigo-shell-client` unified multi-Computer projection, `AgentState`
//! sourcing, cross-Computer Inbox ordering/nesting, offline retention, coalescing, and
//! zero-notification slice deduplication (ADR-0087, SIGO-1116).

use std::collections::{BTreeMap, VecDeque};

use sigo_environment_client::{
    DirectoryFreshnessKind, EnvironmentClientError, EnvironmentDirectoryInfo,
    EnvironmentStreamEvent, ExplainerOperationApprovalInfo, InboxAgentRequestInfo,
    InboxEntryDetail, InboxMarkInfo, InboxPermissionOptionInfo, InboxPermissionPromptInfo,
    InboxSnapshotInfo, InboxStreamEvent, OperationApprovalInfo, OperationApprovalStateKind,
    ProjectedCoreDirectoryInfo, ProjectedMachineTargetInfo, ProjectedTerminalInfo,
    ProjectedTerminalProgramInfo,
};
use sigo_layout_client::{
    LayoutModel, LayoutSceneView, PaneContent, PaneNode, RepositoryCheckoutInfo, SpaceModel,
    SpaceRepositoryInfo, SplitNode, TabModel, ThemeMode, WindowChromeMetrics,
};
use sigo_service_client::environments::AccountEnvironment;
use sigo_shell_client::{
    BoxFuture, ComputerMetadataInput, ComputerOfflineState, FRAME_COALESCE_INTERVAL_MS,
    INBOX_GROUP_ORDER, PaneRuntimeInput, ShellEnvironmentStreamPort, ShellInboxStreamPort,
    TITLE_COALESCE_INTERVAL_MS, TabBarSlice, WorkbenchProjection, parse_last_seen_at_ms,
};
use tokio_util::sync::CancellationToken;

fn empty_layout_scene(core_id: &str, spaces: Vec<SpaceModel>) -> LayoutSceneView {
    let active_space_id = spaces.first().map(|s| s.id.clone());
    let active_tab_id = spaces
        .first()
        .and_then(|s| s.tabs.first())
        .map(|t| t.id.clone());
    let focused_pane_id = spaces
        .first()
        .and_then(|s| s.tabs.first())
        .and_then(|t| t.panes().first().map(|p| p.id.clone()));

    LayoutSceneView {
        core_id: core_id.to_owned(),
        version: 1,
        model: LayoutModel { version: 1, spaces },
        places: BTreeMap::new(),
        home: Some("/Users/dev".to_owned()),
        pending_repositories: Vec::new(),
        repositories: BTreeMap::new(),
        active_space_id,
        active_tab_id,
        focused_pane_id,
        zoomed_pane_id: None,
        waiting_pane_ids: Vec::new(),
        closing_pane_ids: Vec::new(),
        pane_edit_frame: 0,
        visible_pane_ids: Vec::new(),
        peek: None,
        divider_drag: None,
        undo_toast: None,
        closed_history_len: 0,
        closing_terminal_ids: Vec::new(),
        chrome: WindowChromeMetrics::compute(false, false),
        theme: ThemeMode::Dark,
        window_title: String::from("Sigo"),
        edit_write_count: 0,
    }
}

fn terminal_pane(pane_id: &str, terminal_id: &str) -> PaneNode {
    PaneNode {
        id: pane_id.to_owned(),
        title: None,
        weight: 1.0,
        content: PaneContent::Terminal {
            terminal_id: terminal_id.to_owned(),
        },
    }
}

fn make_inbox_entry(
    env_id: &str,
    core_id: &str,
    terminal_id: &str,
    state: &str,
    group: &str,
    title: &str,
    since: u64,
) -> InboxEntryDetail {
    InboxEntryDetail {
        environment_id: env_id.to_owned(),
        core_id: core_id.to_owned(),
        terminal_id: terminal_id.to_owned(),
        created_at: Some(since),
        group: group.to_owned(),
        state: state.to_owned(),
        title: title.to_owned(),
        agent: String::from("claude"),
        kind: String::from("agent"),
        message: None,
        progress: None,
        since: Some(since),
        turn: 1,
        parent_core_id: None,
        parent_terminal_id: None,
        detached: false,
        cwd: String::from("/Users/dev/repo"),
        request: None,
        mark: InboxMarkInfo::default(),
        permission: None,
    }
}

#[test]
fn space_naming_worktree_nesting_and_computer_metadata() {
    let projection = WorkbenchProjection::new();

    let account_env = AccountEnvironment {
        id: String::from("env-mac"),
        name: String::from("MacBook Pro"),
        public_key: String::from("pk-test"),
        linked_at: serde_json::json!(1_700_000_000_000_i64),
        online: true,
        latency_ms: Some(14),
        last_seen_at: Some(serde_json::json!(1_734_567_890_123_i64)),
        generation: None,
        channel_key_certificate: None,
    };
    projection.upsert_computer(ComputerMetadataInput::from_account_environment(
        &account_env,
        true,
        true,
    ));

    // Also verify ISO-8601 parsing for `last_seen_at`.
    assert_eq!(
        parse_last_seen_at_ms(Some(&serde_json::json!("2026-01-01T00:00:00.500Z"))),
        Some(1_767_225_600_500)
    );

    let main_space = SpaceModel {
        id: String::from("sp-main"),
        name: None,
        folder: Some(String::from("/Users/dev/sigo")),
        tabs: vec![TabModel {
            id: String::from("tab-1"),
            name: None,
            root: SplitNode::Pane(terminal_pane("pane-1", "term-1")),
        }],
    };
    let wt_space = SpaceModel {
        id: String::from("sp-wt"),
        name: None,
        folder: Some(String::from("/Users/dev/sigo/.worktrees/feat-ui")),
        tabs: vec![TabModel {
            id: String::from("tab-2"),
            name: None,
            root: SplitNode::Pane(terminal_pane("pane-2", "term-2")),
        }],
    };
    let home_space = SpaceModel {
        id: String::from("sp-home"),
        name: None,
        folder: Some(String::from("/Users/dev")),
        tabs: Vec::new(),
    };

    let mut scene = empty_layout_scene("core-local", vec![main_space, wt_space, home_space]);
    scene.repositories.insert(
        String::from("sp-main"),
        SpaceRepositoryInfo {
            common_dir: String::from("/Users/dev/sigo/.git"),
            branch: Some(String::from("main")),
            head: None,
            behind: None,
            checkout: RepositoryCheckoutInfo {
                path: String::from("/Users/dev/sigo"),
                branch: Some(String::from("main")),
                head: None,
                behind: None,
                linked: false,
            },
            worktrees: Vec::new(),
        },
    );
    scene.repositories.insert(
        String::from("sp-wt"),
        SpaceRepositoryInfo {
            common_dir: String::from("/Users/dev/sigo/.git"),
            branch: Some(String::from("feat/ui")),
            head: None,
            behind: Some(3),
            checkout: RepositoryCheckoutInfo {
                path: String::from("/Users/dev/sigo/.worktrees/feat-ui"),
                branch: Some(String::from("feat/ui")),
                head: None,
                behind: Some(3),
                linked: true,
            },
            worktrees: Vec::new(),
        },
    );

    projection.set_layout("env-mac", scene);
    projection.set_directory(
        "env-mac",
        EnvironmentDirectoryInfo {
            environment_id: String::from("env-mac"),
            name: String::from("MacBook Pro"),
            freshness: DirectoryFreshnessKind::Fresh,
            core_status: None,
            cores: vec![
                ProjectedCoreDirectoryInfo {
                    core_id: String::from("core-local"),
                    name: String::from("local"),
                    machine: None,
                    freshness: DirectoryFreshnessKind::Fresh,
                    terminals: Vec::new(),
                },
                ProjectedCoreDirectoryInfo {
                    core_id: String::from("core-gpu"),
                    name: String::from("gpu-box"),
                    machine: Some(ProjectedMachineTargetInfo {
                        id: String::from("mach-gpu"),
                        name: String::from("gpu-box"),
                        source_core_id: Some(String::from("core-gpu")),
                        state: String::from("connected"),
                        raw_state: None,
                        freshness: Some(DirectoryFreshnessKind::Fresh),
                        since_ms: Some(1_700_000_000_000),
                        why: None,
                        host: Some(String::from("gpu.internal")),
                        version: None,
                        generation: None,
                        last_synced_at_ms: None,
                        expected_id: None,
                        actual_id: None,
                    }),
                    freshness: DirectoryFreshnessKind::Fresh,
                    terminals: vec![ProjectedTerminalInfo {
                        shell_completion: None,
                        terminal_id: String::from("term-gpu-1"),
                        name: Some(String::from("train")),
                        title: String::from("python train.py"),
                        state: String::from("live"),
                        cwd: Some(String::from("/srv/ml")),
                        exit_code: None,
                        finished_at_ms: None,
                        program: None,
                        chat_hook: false,
                        scratch: None,
                    }],
                },
            ],
        },
    );

    let spaces_slice = projection.sidebar_spaces();
    assert_eq!(spaces_slice.computers.len(), 1);
    let mac = &spaces_slice.computers[0];
    assert_eq!(mac.last_seen_at_ms, Some(1_734_567_890_123));
    assert_eq!(mac.latency_ms, Some(14));
    assert_eq!(mac.spaces.len(), 3);

    // Main checkout Space: canonical name `sigo`, default branch `main`.
    assert_eq!(mac.spaces[0].display_name, "sigo");
    assert!(!mac.spaces[0].nested);
    assert!(mac.spaces[0].is_default_branch);

    // Linked worktree nested directly under `sp-main`, non-default branch `feat/ui` behind 3.
    assert_eq!(mac.spaces[1].space_id, "sp-wt");
    assert!(mac.spaces[1].nested);
    assert_eq!(mac.spaces[1].parent_space_id.as_deref(), Some("sp-main"));
    assert_eq!(mac.spaces[1].branch.as_deref(), Some("feat/ui"));
    assert!(!mac.spaces[1].is_default_branch);
    assert_eq!(mac.spaces[1].behind, Some(3));

    // Home directory folded to `~`.
    assert_eq!(mac.spaces[2].display_name, "~");

    // Remote machine grouped under host Computer.
    assert_eq!(mac.remote_machines.len(), 1);
    assert_eq!(mac.remote_machines[0].name, "gpu-box");
    assert!(mac.remote_machines[0].online);
    assert_eq!(mac.remote_machines[0].terminal_count, 1);
    assert_eq!(mac.remote_machines[0].since_ms, Some(1_700_000_000_000));
}

#[test]
fn agent_state_strictly_from_inbox() {
    let projection = WorkbenchProjection::new();
    projection.upsert_computer(ComputerMetadataInput {
        environment_id: String::from("env-1"),
        name: String::from("Workstation"),
        is_self: true,
        status: String::from("online"),
        online: true,
        service_online: true,
        ..ComputerMetadataInput::default()
    });

    let space = SpaceModel {
        id: String::from("sp-1"),
        name: Some(String::from("Sigo")),
        folder: None,
        tabs: vec![
            TabModel {
                id: String::from("tab-agent"),
                name: None,
                root: SplitNode::Pane(terminal_pane("pane-agent", "term-agent")),
            },
            TabModel {
                id: String::from("tab-shell"),
                name: None,
                root: SplitNode::Pane(terminal_pane("pane-shell", "term-shell")),
            },
        ],
    };
    let mut scene = empty_layout_scene("core-1", vec![space]);
    scene.zoomed_pane_id = Some(String::from("pane-agent"));
    projection.set_layout("env-1", scene);

    // Daemon catalog reports `live` and `finished` ONLY; neither may fabricate an `AgentState`.
    projection.set_directory(
        "env-1",
        EnvironmentDirectoryInfo {
            environment_id: String::from("env-1"),
            name: String::from("Workstation"),
            freshness: DirectoryFreshnessKind::Fresh,
            core_status: None,
            cores: vec![ProjectedCoreDirectoryInfo {
                core_id: String::from("core-1"),
                name: String::from("local"),
                machine: None,
                freshness: DirectoryFreshnessKind::Fresh,
                terminals: vec![
                    ProjectedTerminalInfo {
                        shell_completion: None,
                        terminal_id: String::from("term-agent"),
                        name: None,
                        title: String::from("Refactor projection"),
                        state: String::from("live"),
                        cwd: Some(String::from("/Users/dev/sigo")),
                        exit_code: None,
                        finished_at_ms: None,
                        program: Some(ProjectedTerminalProgramInfo {
                            key: String::from("claude"),
                            name: String::from("Claude Code"),
                            agent: true,
                        }),
                        chat_hook: true,
                        scratch: None,
                    },
                    ProjectedTerminalInfo {
                        shell_completion: None,
                        terminal_id: String::from("term-shell"),
                        name: None,
                        title: String::from("zsh"),
                        state: String::from("finished"),
                        cwd: Some(String::from("/Users/dev/sigo")),
                        exit_code: Some(0),
                        finished_at_ms: Some(1_700_000_000_000),
                        program: Some(ProjectedTerminalProgramInfo {
                            key: String::from("zsh"),
                            name: String::from("zsh"),
                            agent: false,
                        }),
                        chat_hook: false,
                        scratch: None,
                    },
                ],
            }],
        },
    );

    // Before Inbox arrives, BOTH panes MUST have `agent_state == None` despite `live`/`finished`.
    let pane_agent = projection.pane_chrome("pane-agent");
    let pane_shell = projection.pane_chrome("pane-shell");
    assert_eq!(pane_agent.agent_state, None);
    assert!(!pane_agent.exited);
    assert_eq!(pane_shell.agent_state, None);
    assert!(pane_shell.exited);
    assert_eq!(pane_shell.exit_code, Some(0));

    // Once InboxService reports `Needs you`, `AgentState` appears on PaneChrome and Space.
    let mut entry = make_inbox_entry(
        "env-1",
        "core-1",
        "term-agent",
        "Needs you",
        "Needs you",
        "Refactor projection",
        200,
    );
    entry.message = Some(String::from("Approve shell command?"));
    projection.set_inbox_snapshot(
        "env-1",
        InboxSnapshotInfo {
            entries: vec![entry],
            has_fallback: false,
            fallback: Vec::new(),
            handoff: None,
            approvals: Vec::new(),
        },
    );

    let pane_agent_after = projection.pane_chrome("pane-agent");
    assert_eq!(pane_agent_after.agent_state.as_deref(), Some("Needs you"));
    assert_eq!(
        pane_agent_after.attention_message.as_deref(),
        Some("Approve shell command?")
    );
    assert_eq!(
        projection.sidebar_spaces().computers[0].spaces[0]
            .highest_agent_state
            .as_deref(),
        Some("Needs you")
    );
    // Shell terminal still has no Inbox entry -> still `None`.
    assert_eq!(projection.pane_chrome("pane-shell").agent_state, None);
}

fn directory_terminal(id: &str, title: &str, key: &str, agent: bool) -> ProjectedTerminalInfo {
    ProjectedTerminalInfo {
        shell_completion: None,
        terminal_id: id.to_owned(),
        name: None,
        title: title.to_owned(),
        state: String::from("live"),
        cwd: None,
        exit_code: None,
        finished_at_ms: None,
        program: Some(ProjectedTerminalProgramInfo {
            key: key.to_owned(),
            name: key.to_owned(),
            agent,
        }),
        chat_hook: false,
        scratch: None,
    }
}

fn tab(id: &str, name: Option<&str>, panes: Vec<PaneNode>) -> TabModel {
    TabModel {
        id: id.to_owned(),
        name: name.map(str::to_owned),
        root: SplitNode::Split {
            id: format!("split-{id}"),
            axis: sigo_layout_client::SplitAxis::Row,
            title: None,
            children: panes.into_iter().map(SplitNode::Pane).collect(),
            weight: 1.0,
        },
    }
}

/// One Space with a mixed tab (shell, then two agents), a named shell tab and a file tab.
fn projection_with_tabs() -> WorkbenchProjection {
    let projection = WorkbenchProjection::new();
    projection.upsert_computer(ComputerMetadataInput {
        environment_id: String::from("env-1"),
        name: String::from("Workstation"),
        is_self: true,
        status: String::from("online"),
        online: true,
        ..ComputerMetadataInput::default()
    });
    let file = PaneNode {
        id: String::from("pane-file"),
        title: None,
        weight: 1.0,
        content: PaneContent::File {
            path: String::from("/Users/dev/sigo/README.md"),
        },
    };
    projection.set_layout(
        "env-1",
        empty_layout_scene(
            "core-1",
            vec![SpaceModel {
                id: String::from("sp-1"),
                name: Some(String::from("Sigo")),
                folder: None,
                tabs: vec![
                    tab(
                        "tab-mixed",
                        None,
                        vec![
                            terminal_pane("pane-shell", "term-shell"),
                            terminal_pane("pane-a", "term-a"),
                            PaneNode {
                                title: Some(String::from("Tests")),
                                ..terminal_pane("pane-b", "term-b")
                            },
                        ],
                    ),
                    tab(
                        "tab-named",
                        Some("Deploy"),
                        vec![terminal_pane("pane-deploy", "term-deploy")],
                    ),
                    tab("tab-file", None, vec![file]),
                ],
            }],
        ),
    );
    projection.set_directory(
        "env-1",
        EnvironmentDirectoryInfo {
            environment_id: String::from("env-1"),
            name: String::from("Workstation"),
            freshness: DirectoryFreshnessKind::Fresh,
            core_status: None,
            cores: vec![ProjectedCoreDirectoryInfo {
                core_id: String::from("core-1"),
                name: String::from("local"),
                machine: None,
                freshness: DirectoryFreshnessKind::Fresh,
                terminals: vec![
                    directory_terminal("term-shell", "~/sigo", "zsh", false),
                    directory_terminal("term-a", "⠋ Fix the layout", "claude", true),
                    directory_terminal("term-b", "Write the tests", "codex", true),
                    directory_terminal("term-deploy", "~/sigo", "zsh", false),
                ],
            }],
        },
    );
    projection
}

fn set_agent_states(projection: &WorkbenchProjection, states: &[(&str, &str, bool)]) {
    projection.set_inbox_snapshot(
        "env-1",
        InboxSnapshotInfo {
            entries: states
                .iter()
                .map(|&(terminal, state, read)| {
                    let mut entry =
                        make_inbox_entry("env-1", "core-1", terminal, state, state, "", 1);
                    entry.mark.read = read;
                    entry
                })
                .collect(),
            has_fallback: false,
            fallback: Vec::new(),
            handoff: None,
            approvals: Vec::new(),
        },
    );
}

#[test]
fn tab_bar_names_each_tab_after_the_pane_that_leads_it() {
    let bar = projection_with_tabs().tab_bar();
    assert_eq!(bar.environment_id, "env-1");
    assert_eq!(bar.space_id, "sp-1");
    assert_eq!(bar.space_name, "Sigo");

    let [mixed, named, file] = bar.tabs.as_slice() else {
        panic!("expected three tabs, got {:?}", bar.tabs);
    };
    // The first agent leads, although a shell comes first.
    assert_eq!(mixed.title, "Fix the layout");
    assert_eq!(mixed.explicit_name, None);
    assert_eq!(mixed.program_key.as_deref(), Some("claude"));
    assert!(mixed.is_agent && mixed.active && mixed.available);
    assert_eq!(mixed.terminal_ids, ["term-a", "term-shell", "term-b"]);
    // Without an Inbox entry there is no state, whatever the terminal catalog says.
    assert_eq!(mixed.agent_state, None);

    assert_eq!(named.title, "Deploy");
    assert_eq!(named.explicit_name.as_deref(), Some("Deploy"));
    assert_eq!(named.program_key.as_deref(), Some("zsh"));
    assert!(!named.is_agent && !named.active && named.available);

    assert_eq!(file.title, "README.md");
    assert_eq!(file.explicit_name, None);
    assert_eq!(file.program_key, None);
    assert!(file.available);
    assert_eq!(file.terminal_ids, Vec::<String>::new());
}

#[test]
fn a_terminal_has_the_name_of_its_pane_or_of_the_tab_it_is_alone_in() {
    let spaces = projection_with_tabs().sidebar_spaces();
    let given = |terminal: &str| {
        let row = spaces.computers[0].spaces[0]
            .terminals
            .iter()
            .find(|row| row.terminal_id == terminal)
            .unwrap();
        (row.given_name.as_deref(), row.title.as_str())
    };
    assert_eq!(given("term-b"), (Some("Tests"), "Tests"));
    assert_eq!(given("term-deploy"), (Some("Deploy"), "Deploy"));
    // Without a name of its own it follows its program.
    assert_eq!(given("term-shell"), (None, "~/sigo"));
}

#[test]
fn tab_bar_shows_the_most_urgent_agent_and_unread_results() {
    let projection = projection_with_tabs();
    let mixed = |a, b| {
        set_agent_states(&projection, &[("term-a", a, false), ("term-b", b, true)]);
        let tab = projection.tab_bar().tabs[0].clone();
        (tab.agent_state.unwrap_or_default(), tab.unread)
    };
    assert_eq!(mixed("Idle", "Done"), (String::from("Done"), false));
    assert_eq!(mixed("Done", "Idle"), (String::from("Done"), true));
    // A result nobody has seen stays unread while the other agent works.
    assert_eq!(
        mixed("Done", "In progress"),
        (String::from("In progress"), true)
    );
    assert_eq!(
        mixed("In progress", "Needs you"),
        (String::from("Needs you"), false)
    );
    assert_eq!(mixed("Error", "Done"), (String::from("Error"), false));

    let tabs = projection.tab_bar().tabs;
    assert_eq!(tabs[1].agent_state, None);
    assert!(!tabs[1].unread);
}

#[test]
fn tab_bar_without_a_space_or_tabs_and_on_an_offline_computer() {
    assert_eq!(WorkbenchProjection::new().tab_bar(), TabBarSlice::default());

    let projection = projection_with_tabs();
    set_agent_states(&projection, &[("term-a", "Needs you", false)]);
    projection.set_computer_offline("env-1", ComputerOfflineState::default());
    let offline = projection.tab_bar().tabs;
    // The tabs stay with their last known state, but their terminals cannot be reached.
    assert_eq!(offline[0].title, "Fix the layout");
    assert_eq!(offline[0].agent_state.as_deref(), Some("Needs you"));
    assert!(!offline[0].available && !offline[1].available);
    assert!(offline[2].available);

    projection.set_layout(
        "env-1",
        empty_layout_scene(
            "core-1",
            vec![SpaceModel {
                id: String::from("sp-1"),
                name: Some(String::from("Sigo")),
                folder: None,
                tabs: Vec::new(),
            }],
        ),
    );
    let bar = projection.tab_bar();
    assert_eq!(
        (bar.space_id.as_str(), bar.space_name.as_str()),
        ("sp-1", "Sigo")
    );
    assert_eq!(bar.tabs, Vec::new());

    projection.set_layout("env-1", empty_layout_scene("core-1", Vec::new()));
    let bar = projection.tab_bar();
    assert_eq!(bar.environment_id, "env-1");
    assert_eq!((bar.space_id.as_str(), bar.space_name.as_str()), ("", ""));
    assert_eq!(bar.tabs, Vec::new());
}

#[test]
fn unified_cross_computer_inbox_ordering_nesting_and_offline_retention() {
    let projection = WorkbenchProjection::new();

    projection.upsert_computer(ComputerMetadataInput {
        environment_id: String::from("env-local"),
        name: String::from("MacBook"),
        is_self: true,
        status: String::from("online"),
        online: true,
        service_online: true,
        ..ComputerMetadataInput::default()
    });
    projection.upsert_computer(ComputerMetadataInput {
        environment_id: String::from("env-remote"),
        name: String::from("Linux Box"),
        is_self: false,
        status: String::from("online"),
        online: true,
        service_online: true,
        ..ComputerMetadataInput::default()
    });

    // Both online computers are in subscription scope.
    assert_eq!(
        projection.inbox_subscription_targets(),
        vec![String::from("env-local"), String::from("env-remote")]
    );

    // Local Inbox: Pinned, Needs you (parent + child helper), Done, Snoozed + Approval.
    let mut pinned = make_inbox_entry(
        "env-local",
        "core-l",
        "t-pinned",
        "In progress",
        "In progress",
        "Pinned task",
        100,
    );
    pinned.mark.pinned = true;

    let mut parent = make_inbox_entry(
        "env-local",
        "core-l",
        "t-parent",
        "Needs you",
        "Needs you",
        "Parent agent",
        300,
    );
    parent.request = Some(InboxAgentRequestInfo {
        environment_id: String::from("env-local"),
        core_id: String::from("core-l"),
        terminal_id: String::from("t-parent"),
        created_at: 300,
        turn: 4,
        blocked_at: 305,
    });
    parent.permission = Some(InboxPermissionPromptInfo {
        question: String::from("Run cargo test?"),
        command: Some(String::from("cargo test")),
        options: vec![InboxPermissionOptionInfo {
            key: String::from("y"),
            text: String::from("Allow"),
        }],
        escape: Some(String::from("n")),
    });

    let mut child = make_inbox_entry(
        "env-local",
        "core-l",
        "t-child",
        "In progress",
        "In progress",
        "Helper subagent",
        310,
    );
    child.parent_core_id = Some(String::from("core-l"));
    child.parent_terminal_id = Some(String::from("t-parent"));

    let done = make_inbox_entry(
        "env-local",
        "core-l",
        "t-done",
        "Done",
        "Done",
        "Completed build",
        200,
    );

    let mut snoozed = make_inbox_entry(
        "env-local",
        "core-l",
        "t-snoozed",
        "Needs you",
        "Needs you",
        "Snoozed item",
        400,
    );
    snoozed.mark.snoozed_until = Some(9_999_999);

    let approval = OperationApprovalInfo {
        id: String::from("appr-1"),
        origin: String::from("explainer"),
        agent: String::from("claude"),
        environment_id: String::from("env-local"),
        core_id: String::from("core-l"),
        terminal_id: String::from("t-parent"),
        action: String::from("publish"),
        target: String::from("docs/arch"),
        created_at: 350,
        expires_at: 950,
        state: OperationApprovalStateKind::Pending,
        decided_by: None,
        explainer: Some(ExplainerOperationApprovalInfo {
            id: String::from("exp-1"),
            version: 2,
            thumbnail: true,
            workspace_name: Some(String::from("Core")),
            member_count: Some(5),
        }),
    };

    projection.set_inbox_snapshot(
        "env-local",
        InboxSnapshotInfo {
            entries: vec![snoozed, done, child, parent, pinned],
            has_fallback: false,
            fallback: Vec::new(),
            handoff: None,
            approvals: vec![approval],
        },
    );

    // Remote Inbox: Error (grouped under Needs you), In progress, Idle.
    let err_entry = make_inbox_entry(
        "env-remote",
        "core-r",
        "t-err",
        "Error",
        "Needs you",
        "Remote crash",
        250,
    );
    let in_prog = make_inbox_entry(
        "env-remote",
        "core-r",
        "t-prog",
        "In progress",
        "In progress",
        "Remote train",
        180,
    );
    let idle = make_inbox_entry(
        "env-remote",
        "core-r",
        "t-idle",
        "Idle",
        "Idle",
        "Remote idle",
        120,
    );
    projection.set_inbox_snapshot(
        "env-remote",
        InboxSnapshotInfo {
            entries: vec![idle, in_prog, err_entry],
            has_fallback: false,
            fallback: Vec::new(),
            handoff: None,
            approvals: Vec::new(),
        },
    );

    // Now mark `env-remote` offline: its snapshot MUST be preserved and flagged `computer_offline`.
    projection.set_computer_offline(
        "env-remote",
        ComputerOfflineState {
            status_message: String::from("Offline 2 min"),
            last_seen_at_ms: Some(1_734_567_000_000),
        },
    );

    // Only online `env-local` remains an active stream subscription target.
    assert_eq!(
        projection.inbox_subscription_targets(),
        vec![String::from("env-local")]
    );

    let inbox = projection.sidebar_inbox();
    let group_labels: Vec<&str> = inbox.groups.iter().map(|g| g.label.as_str()).collect();
    assert_eq!(group_labels, INBOX_GROUP_ORDER.to_vec());

    // `Snoozed` is collapsed by default; others are expanded.
    assert!(!inbox.groups[0].collapsed); // Pinned
    assert!(inbox.groups[5].collapsed); // Snoozed

    // `needs_you_count` counts non-muted, non-snoozed `Needs you` + `Error` (t-parent + t-err = 2).
    assert_eq!(inbox.needs_you_count, 2);

    // Verify exact flattened order & parent-child nesting depth.
    let ordered_ids: Vec<(&str, u32, bool)> = inbox
        .entries
        .iter()
        .map(|e| (e.terminal_id.as_str(), e.depth, e.computer_offline))
        .collect();
    assert_eq!(
        ordered_ids,
        vec![
            ("t-pinned", 0, false),
            ("t-parent", 0, false),
            ("t-child", 1, false),
            ("t-err", 0, true),
            ("t-done", 0, false),
            ("t-prog", 0, true),
            ("t-idle", 0, true),
            ("t-snoozed", 0, false),
        ]
    );

    // Request, permission, and approvals are preserved.
    let parent_row = &inbox.entries[1];
    assert_eq!(parent_row.request.as_ref().map(|r| r.turn), Some(4));
    assert_eq!(
        parent_row.permission.as_ref().map(|p| p.question.as_str()),
        Some("Run cargo test?")
    );
    assert_eq!(inbox.approvals.len(), 1);
    assert_eq!(inbox.approvals[0].id, "appr-1");
    assert_eq!(
        inbox.approvals[0]
            .explainer
            .as_ref()
            .and_then(|e| e.workspace_name.as_deref()),
        Some("Core")
    );
}

#[test]
fn pane_chrome_fields_file_pane_and_coalescing() {
    let projection = WorkbenchProjection::new();
    projection.upsert_computer(ComputerMetadataInput {
        environment_id: String::from("env-1"),
        name: String::from("Mac"),
        is_self: true,
        status: String::from("online"),
        online: true,
        service_online: true,
        ..ComputerMetadataInput::default()
    });

    let space = SpaceModel {
        id: String::from("sp-1"),
        name: Some(String::from("Repo")),
        folder: None,
        tabs: vec![TabModel {
            id: String::from("tab-1"),
            name: None,
            root: SplitNode::Split {
                id: String::from("split-1"),
                axis: sigo_layout_client::SplitAxis::Row,
                title: None,
                children: vec![
                    SplitNode::Pane(terminal_pane("pane-term", "term-1")),
                    SplitNode::Pane(PaneNode {
                        id: String::from("pane-file"),
                        title: None,
                        weight: 1.0,
                        content: PaneContent::File {
                            path: String::from("/Users/dev/sigo/README.md"),
                        },
                    }),
                ],
                weight: 1.0,
            },
        }],
    };
    projection.set_layout("env-1", empty_layout_scene("core-1", vec![space]));
    projection.set_directory(
        "env-1",
        EnvironmentDirectoryInfo {
            environment_id: String::from("env-1"),
            name: String::from("Mac"),
            freshness: DirectoryFreshnessKind::Fresh,
            core_status: None,
            cores: vec![ProjectedCoreDirectoryInfo {
                core_id: String::from("core-remote"),
                name: String::from("devbox"),
                machine: Some(ProjectedMachineTargetInfo {
                    id: String::from("m-1"),
                    name: String::from("devbox"),
                    source_core_id: None,
                    state: String::from("connected"),
                    raw_state: None,
                    freshness: None,
                    since_ms: None,
                    why: None,
                    host: None,
                    version: None,
                    generation: None,
                    last_synced_at_ms: None,
                    expected_id: None,
                    actual_id: None,
                }),
                freshness: DirectoryFreshnessKind::Fresh,
                terminals: vec![ProjectedTerminalInfo {
                    shell_completion: None,
                    terminal_id: String::from("term-1"),
                    name: None,
                    title: String::from("initial"),
                    state: String::from("live"),
                    cwd: Some(String::from("/srv/app")),
                    exit_code: None,
                    finished_at_ms: None,
                    program: Some(ProjectedTerminalProgramInfo {
                        key: String::from("codex"),
                        name: String::from("Codex"),
                        agent: true,
                    }),
                    chat_hook: true,
                    scratch: None,
                }],
            }],
        },
    );
    projection.set_pane_runtime(
        "pane-term",
        PaneRuntimeInput {
            cols: 120,
            rows: 40,
            visible: true,
            control_state: String::from("Observing"),
            other_holder: String::from("iPhone"),
            viewers: vec![String::from("iPad")],
            viewer_presence: String::from("iPad is observing"),
            fit_locked: false,
            is_remote_machine: true,
            machine_name: Some(String::from("devbox")),
            exited: false,
            exit_code: None,
        },
    );

    // Check full PaneChromeSlice fields for terminal pane and file pane.
    let term_pane = projection.pane_chrome("pane-term");
    assert_eq!(term_pane.program_key.as_deref(), Some("codex"));
    assert_eq!(term_pane.program_name.as_deref(), Some("Codex"));
    assert!(term_pane.is_agent);
    assert!(term_pane.chat_available);
    assert_eq!(term_pane.other_holder, "iPhone");
    assert_eq!(term_pane.viewer_presence, "iPad is observing");
    assert!(term_pane.is_remote_machine);
    assert_eq!(term_pane.machine_name.as_deref(), Some("devbox"));
    assert_eq!(term_pane.file_path, None);

    let file_pane = projection.pane_chrome("pane-file");
    assert_eq!(
        file_pane.file_path.as_deref(),
        Some("/Users/dev/sigo/README.md")
    );
    assert_eq!(file_pane.title, "README.md");

    // 50ms title coalescing & 16ms frame-coalesced cwd/progress.
    assert!(projection.push_pane_title("pane-term", String::from("t0"), 1000));
    assert!(!projection.push_pane_title("pane-term", String::from("t1"), 1010));
    assert!(!projection.push_pane_title("pane-term", String::from("t2"), 1030));
    assert_eq!(projection.pane_chrome("pane-term").title, "t0");

    assert!(projection.push_pane_cwd("pane-term", Some(String::from("/srv/a")), 1000));
    assert!(!projection.push_pane_cwd("pane-term", Some(String::from("/srv/b")), 1005));
    assert!(projection.push_pane_progress(
        "pane-term",
        Some(25),
        1000 + FRAME_COALESCE_INTERVAL_MS
    ));
    assert!(!projection.push_pane_progress(
        "pane-term",
        Some(80),
        1000 + FRAME_COALESCE_INTERVAL_MS + 4
    ));

    // Flush at +32ms: cwd and progress flush, title still pending until +50ms.
    let flushed_frame = projection.flush_coalesced(1000 + FRAME_COALESCE_INTERVAL_MS * 2);
    assert_eq!(flushed_frame, vec![String::from("pane-term")]);
    let mid = projection.pane_chrome("pane-term");
    assert_eq!(mid.title, "t0");
    assert_eq!(mid.cwd.as_deref(), Some("/srv/b"));
    assert_eq!(mid.progress, Some(80));

    // Flush at +50ms: title flushes to latest `"t2"`.
    let flushed_title = projection.flush_coalesced(1000 + TITLE_COALESCE_INTERVAL_MS);
    assert_eq!(flushed_title, vec![String::from("pane-term")]);
    assert_eq!(projection.pane_chrome("pane-term").title, "t2");

    // A terminal without a title reports its own address, which is no name for a pane.
    assert!(projection.push_pane_title("pane-term", String::from("term-1"), 5000));
    assert_eq!(projection.pane_chrome("pane-term").title, "initial");
}

#[test]
fn zero_notifications_on_unrelated_updates() {
    let projection = WorkbenchProjection::new();
    projection.upsert_computer(ComputerMetadataInput {
        environment_id: String::from("env-1"),
        name: String::from("Mac"),
        is_self: true,
        status: String::from("online"),
        online: true,
        service_online: true,
        ..ComputerMetadataInput::default()
    });
    let space = SpaceModel {
        id: String::from("sp-1"),
        name: Some(String::from("Main")),
        folder: None,
        tabs: vec![TabModel {
            id: String::from("tab-1"),
            name: Some(String::from("Fixed Tab")),
            root: SplitNode::Split {
                id: String::from("split-1"),
                axis: sigo_layout_client::SplitAxis::Row,
                title: None,
                children: vec![
                    SplitNode::Pane(terminal_pane("pane-1", "term-1")),
                    SplitNode::Pane(terminal_pane("pane-2", "term-2")),
                ],
                weight: 1.0,
            },
        }],
    };
    projection.set_layout("env-1", empty_layout_scene("core-1", vec![space]));

    // Subscribe to every slice and mark initial state seen.
    let mut rx_window = projection.subscribe_window_chrome();
    let mut rx_spaces = projection.subscribe_sidebar_spaces();
    let mut rx_inbox = projection.subscribe_sidebar_inbox();
    let mut rx_tabs = projection.subscribe_tab_bar();
    let mut rx_pane1 = projection.subscribe_pane_chrome("pane-1");
    let mut rx_pane2 = projection.subscribe_pane_chrome("pane-2");
    let mut rx_palette = projection.subscribe_palette_index();
    let _ = rx_window.borrow_and_update_clone();
    let _ = rx_spaces.borrow_and_update_clone();
    let _ = rx_inbox.borrow_and_update_clone();
    let _ = rx_tabs.borrow_and_update_clone();
    let _ = rx_pane1.borrow_and_update_clone();
    let _ = rx_pane2.borrow_and_update_clone();
    let _ = rx_palette.borrow_and_update_clone();

    let n_window = projection.window_chrome_notifications();
    let n_spaces = projection.sidebar_spaces_notifications();
    let n_inbox = projection.sidebar_inbox_notifications();
    let n_tabs = projection.tab_bar_notifications();
    let n_pane1 = projection.pane_chrome_notifications("pane-1");
    let n_pane2 = projection.pane_chrome_notifications("pane-2");
    let n_palette = projection.palette_index_notifications();

    // 1. Update pane-2's runtime state (`other_holder` + `cols`/`rows`): ONLY pane-2 notifies!
    projection.set_pane_runtime(
        "pane-2",
        PaneRuntimeInput {
            cols: 90,
            rows: 30,
            visible: true,
            control_state: String::from("Observing"),
            other_holder: String::from("iPhone"),
            ..PaneRuntimeInput::default()
        },
    );

    assert!(rx_pane2.has_changed());
    assert_eq!(projection.pane_chrome_notifications("pane-2"), n_pane2 + 1);
    // All unrelated slices received ZERO notifications.
    assert!(!rx_pane1.has_changed());
    assert!(!rx_window.has_changed());
    assert!(!rx_spaces.has_changed());
    assert!(!rx_inbox.has_changed());
    assert!(!rx_tabs.has_changed());
    assert!(!rx_palette.has_changed());
    assert_eq!(projection.pane_chrome_notifications("pane-1"), n_pane1);
    assert_eq!(projection.window_chrome_notifications(), n_window);
    assert_eq!(projection.sidebar_spaces_notifications(), n_spaces);
    assert_eq!(projection.sidebar_inbox_notifications(), n_inbox);
    assert_eq!(projection.tab_bar_notifications(), n_tabs);
    assert_eq!(projection.palette_index_notifications(), n_palette);

    // 2. Re-applying identical pane-2 runtime emits ZERO notifications everywhere.
    let _ = rx_pane2.borrow_and_update_clone();
    projection.set_pane_runtime(
        "pane-2",
        PaneRuntimeInput {
            cols: 90,
            rows: 30,
            visible: true,
            control_state: String::from("Observing"),
            other_holder: String::from("iPhone"),
            ..PaneRuntimeInput::default()
        },
    );
    assert!(!rx_pane2.has_changed());
    assert_eq!(projection.pane_chrome_notifications("pane-2"), n_pane2 + 1);

    // 3. Toggling `inbox_collapsed` notifies ONLY `sidebar_inbox` (zero on all other slices).
    projection.set_inbox_collapsed(true);
    assert!(rx_inbox.has_changed());
    assert_eq!(projection.sidebar_inbox_notifications(), n_inbox + 1);
    assert!(!rx_window.has_changed());
    assert!(!rx_spaces.has_changed());
    assert!(!rx_tabs.has_changed());
    assert!(!rx_pane1.has_changed());
    assert!(!rx_pane2.has_changed());
    assert!(!rx_palette.has_changed());
}

struct FakeDirectoryStream {
    events: VecDeque<Result<Option<EnvironmentStreamEvent>, EnvironmentClientError>>,
}

impl ShellEnvironmentStreamPort for FakeDirectoryStream {
    fn next_event(
        &mut self,
    ) -> BoxFuture<'_, Result<Option<EnvironmentStreamEvent>, EnvironmentClientError>> {
        let next = self.events.pop_front().unwrap_or(Ok(None));
        Box::pin(async move { next })
    }

    fn close(&mut self) {}
}

struct FakeInboxStream {
    events: VecDeque<Result<Option<InboxStreamEvent>, EnvironmentClientError>>,
}

impl ShellInboxStreamPort for FakeInboxStream {
    fn next_event(
        &mut self,
    ) -> BoxFuture<'_, Result<Option<InboxStreamEvent>, EnvironmentClientError>> {
        let next = self.events.pop_front().unwrap_or(Ok(None));
        Box::pin(async move { next })
    }

    fn close(&mut self) {}
}

#[tokio::test]
async fn async_stream_ingestion_with_in_memory_fakes_and_offline_fallback() {
    let projection = WorkbenchProjection::new();
    projection.upsert_computer(ComputerMetadataInput {
        environment_id: String::from("env-remote"),
        name: String::from("Remote Mac"),
        is_self: false,
        status: String::from("online"),
        online: true,
        service_online: true,
        ..ComputerMetadataInput::default()
    });

    let mut dir_stream = FakeDirectoryStream {
        events: VecDeque::from([Ok(Some(EnvironmentStreamEvent::Snapshot {
            revision: 1,
            generation: 1,
            directory: Some(Box::new(EnvironmentDirectoryInfo {
                environment_id: String::from("env-remote"),
                name: String::from("Remote Mac"),
                freshness: DirectoryFreshnessKind::Fresh,
                core_status: None,
                cores: vec![ProjectedCoreDirectoryInfo {
                    core_id: String::from("core-r"),
                    name: String::from("local"),
                    machine: None,
                    freshness: DirectoryFreshnessKind::Fresh,
                    terminals: vec![ProjectedTerminalInfo {
                        shell_completion: None,
                        terminal_id: String::from("term-r1"),
                        name: None,
                        title: String::from("agent run"),
                        state: String::from("live"),
                        cwd: Some(String::from("/Users/remote/app")),
                        exit_code: None,
                        finished_at_ms: None,
                        program: Some(ProjectedTerminalProgramInfo {
                            key: String::from("claude"),
                            name: String::from("Claude Code"),
                            agent: true,
                        }),
                        chat_hook: true,
                        scratch: None,
                    }],
                }],
            })),
            local_core: None,
            machines: Vec::new(),
        }))]),
    };

    projection
        .ingest_directory_stream("env-remote", &mut dir_stream, CancellationToken::new())
        .await
        .expect("directory stream should succeed");

    let mut inbox_stream = FakeInboxStream {
        events: VecDeque::from([
            Ok(Some(InboxStreamEvent::Entry {
                cursor: None,
                entry: Box::new(make_inbox_entry(
                    "env-remote",
                    "core-r",
                    "term-r1",
                    "In progress",
                    "In progress",
                    "agent run",
                    500,
                )),
            })),
            Err(EnvironmentClientError::Transport(String::from(
                "relay disconnected",
            ))),
        ]),
    };

    let err = projection
        .ingest_inbox_stream("env-remote", &mut inbox_stream, CancellationToken::new())
        .await;
    assert!(err.is_err());

    // After stream disconnect, the Computer is offline and its last Inbox entry is preserved!
    let inbox = projection.sidebar_inbox();
    assert_eq!(inbox.entries.len(), 1);
    assert_eq!(inbox.entries[0].terminal_id, "term-r1");
    assert!(inbox.entries[0].computer_offline);

    // Palette index also reflects the terminal and preserved Inbox entry.
    let palette = projection.palette_index();
    assert_eq!(palette.computers.len(), 1);
    assert!(!palette.computers[0].online);
    assert_eq!(palette.terminals.len(), 1);
    assert_eq!(
        palette.terminals[0].agent_state.as_deref(),
        Some("In progress")
    );
    assert_eq!(palette.inbox.len(), 1);
    assert!(palette.inbox[0].computer_offline);
}

#[test]
fn appearance_projection_updates_window_chrome_without_webview_and_deduplicates() {
    let projection = WorkbenchProjection::new();
    let initial = projection.window_chrome();
    assert_eq!(initial.theme.as_str(), "dark");
    assert_eq!(initial.theme_preference.as_str(), "system");
    assert_eq!(initial.density.as_str(), "comfortable");
    let json = serde_json::to_value(&initial).unwrap();
    assert_eq!(json["themePreference"], "system");
    assert_eq!(json["theme"], "dark");
    assert_eq!(json["density"], "comfortable");

    let mut rx = projection.subscribe_window_chrome();
    let _ = rx.borrow_and_update_clone();
    let before = projection.window_chrome_notifications();

    projection.set_appearance("light", "light", "compact");
    assert!(rx.has_changed());
    assert_eq!(projection.window_chrome_notifications(), before + 1);
    let updated = projection.window_chrome();
    assert_eq!(updated.theme.as_str(), "light");
    assert_eq!(updated.theme_preference.as_str(), "light");
    assert_eq!(updated.density.as_str(), "compact");

    let _ = rx.borrow_and_update_clone();
    projection.set_appearance("light", "light", "compact");
    assert!(!rx.has_changed());
    assert_eq!(projection.window_chrome_notifications(), before + 1);

    // Malformed boundary input preserves current preference/density and falls back to dark theme.
    projection.set_appearance("sepia", "invalid", "huge");
    let fallback = projection.window_chrome();
    assert_eq!(fallback.theme_preference.as_str(), "light");
    assert_eq!(fallback.theme.as_str(), "dark");
    assert_eq!(fallback.density.as_str(), "compact");
}
