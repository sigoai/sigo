//! Behavioral tests for `sigo-shell-client` unified multi-Computer projection, `AgentState`
//! sourcing, cross-Computer Inbox ordering/nesting, offline retention, coalescing, and
//! zero-notification slice deduplication (ADR-0087, SIGO-1116).

use std::collections::{BTreeMap, VecDeque};

use sigo_environment_client::{
    BotAvatarInfo, BotSummaryInfo, ChannelError, DirectoryFreshnessKind, EnvironmentClientError,
    EnvironmentDirectoryInfo, EnvironmentStreamEvent, ExplainerOperationApprovalInfo,
    InboxAgentRequestInfo, InboxEntryDetail, InboxFallbackTerminalInfo, InboxMarkActionKind,
    InboxMarkInfo, InboxPermissionOptionInfo, InboxPermissionPromptInfo, InboxSnapshotInfo,
    InboxStreamEvent, LocalTaskInboxEntryInfo, LocalTaskWaitKind, OperationApprovalInfo,
    OperationApprovalStateKind, ProjectedCoreDirectoryInfo, ProjectedMachineTargetInfo,
    ProjectedTerminalInfo, ProjectedTerminalProgramInfo,
};
use sigo_layout_client::{
    CoreLayout, LayoutModel, LayoutSceneView, PaneContent, PaneNode, PaneResizeStop,
    RepositoryCheckoutInfo, RepositoryWorktreeInfo, SpaceModel, SpaceRepositoryInfo, SplitNode,
    TabModel, ThemeMode, VersionedLayoutDocument, WindowChromeMetrics,
};
use sigo_service_client::AccountEnvironment;
use sigo_shell_client::{
    BotAvatarSlice, ComputerMetadataInput, ComputerOfflineState, FRAME_COALESCE_INTERVAL_MS,
    INBOX_GROUP_ORDER, InboxEntrySlice, InboxTarget, LocalTaskTarget, PaletteQueryRequest,
    PaneRest, PaneRuntimeInput, ShellEnvironmentStreamPort, ShellInboxStreamPort,
    TITLE_COALESCE_INTERVAL_MS, TabBarSlice, TerminalTarget, WorkbenchProjection,
    parse_last_seen_at_ms, query_palette,
};
use sigo_types::BoxFuture;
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
        core_id: core_id.parse().unwrap(),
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
        pane_resize: None,
        pane_resize_stop: PaneResizeStop::default(),
        focus_directions: Vec::new(),
        undo_toast: None,
        closed_history_len: 0,
        closing_terminal_ids: Vec::new(),
        chrome: WindowChromeMetrics::compute(false),
        theme: ThemeMode::Dark,
        window_title: String::from("Sigo"),
        edit_write_count: 0,
    }
}

fn space(id: &str) -> SpaceModel {
    SpaceModel {
        id: id.parse().unwrap(),
        name: Some(id.to_owned()),
        folder: None,
        tabs: Vec::new(),
    }
}

fn terminal_pane(pane_id: &str, terminal_id: &str) -> PaneNode {
    PaneNode {
        id: pane_id.parse().unwrap(),
        title: None,
        weight: 1.0,
        content: PaneContent::Terminal {
            terminal_id: terminal_id.parse().unwrap(),
        },
    }
}

fn terminal_id(entry: &InboxEntrySlice) -> &str {
    entry
        .target
        .as_terminal()
        .expect("terminal row")
        .terminal_id
        .as_str()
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
        environment_id: env_id.parse().unwrap(),
        core_id: core_id.parse().unwrap(),
        terminal_id: terminal_id.parse().unwrap(),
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
        loan: None,
    }
}

#[test]
fn space_naming_worktree_nesting_and_computer_metadata() {
    let projection = WorkbenchProjection::new();

    let account_env = AccountEnvironment {
        id: String::from("env-mac").parse().unwrap(),
        name: String::from("MacBook Pro"),
        public_key: String::from("pk-test"),
        linked_at: serde_json::json!(1_700_000_000_000_i64),
        online: true,
        latency_ms: Some(14),
        last_seen_at: Some(serde_json::json!(1_734_567_890_123_i64)),
        generation: None,
        origin: None,
        duplicate_of: None,
        update_by: None,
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
        id: String::from("sp-main").parse().unwrap(),
        name: None,
        folder: Some(String::from("/Users/dev/sigo")),
        tabs: vec![TabModel {
            id: String::from("tab-1").parse().unwrap(),
            name: None,
            root: SplitNode::Pane(terminal_pane("pane-1", "term-1")),
        }],
    };
    let wt_space = SpaceModel {
        id: String::from("sp-wt").parse().unwrap(),
        name: None,
        folder: Some(String::from("/Users/dev/sigo/.worktrees/feat-ui")),
        tabs: vec![TabModel {
            id: String::from("tab-2").parse().unwrap(),
            name: None,
            root: SplitNode::Pane(terminal_pane("pane-2", "term-2")),
        }],
    };
    let home_space = SpaceModel {
        id: String::from("sp-home").parse().unwrap(),
        name: None,
        folder: Some(String::from("/Users/dev")),
        tabs: Vec::new(),
    };

    let mut scene = empty_layout_scene("core-local", vec![main_space, wt_space, home_space]);
    scene.repositories.insert(
        "sp-main".parse().unwrap(),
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
        "sp-wt".parse().unwrap(),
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

    projection.set_active_scene(&"env-mac".parse().unwrap(), scene.clone());
    projection.set_directory(
        &"env-mac".parse().unwrap(),
        EnvironmentDirectoryInfo {
            environment_id: String::from("env-mac").parse().unwrap(),
            name: String::from("MacBook Pro"),
            freshness: DirectoryFreshnessKind::Fresh,
            core_status: None,
            cores: vec![
                ProjectedCoreDirectoryInfo {
                    core_id: String::from("core-local").parse().unwrap(),
                    name: String::from("local"),
                    machine: None,
                    freshness: DirectoryFreshnessKind::Fresh,
                    terminals: Vec::new(),
                },
                ProjectedCoreDirectoryInfo {
                    core_id: String::from("core-gpu").parse().unwrap(),
                    name: String::from("gpu-box"),
                    machine: Some(ProjectedMachineTargetInfo {
                        id: String::from("mach-gpu").parse().unwrap(),
                        name: String::from("gpu-box"),
                        source_core_id: Some("core-gpu".parse().unwrap()),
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
                        terminal_id: String::from("term-gpu-1").parse().unwrap(),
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
    assert_eq!(mac.spaces[1].space_id.as_str(), "sp-wt");
    assert!(mac.spaces[1].nested);
    assert_eq!(
        mac.spaces[1].parent_space_id.as_ref().map(AsRef::as_ref),
        Some("sp-main")
    );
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

    // Opening the Remote machine lists its Spaces after those of the Computer itself.
    assert!(mac.spaces.iter().all(|space| !space.is_remote_machine));
    scene.core_id = "core-gpu".parse().unwrap();
    projection.set_active_scene(&"env-mac".parse().unwrap(), scene);
    let spaces_slice = projection.sidebar_spaces();
    let machines: Vec<Option<&str>> = spaces_slice.computers[0]
        .spaces
        .iter()
        .map(|space| space.machine_name.as_deref())
        .collect();
    assert_eq!(
        machines,
        [
            None,
            None,
            None,
            Some("gpu-box"),
            Some("gpu-box"),
            Some("gpu-box")
        ]
    );
}

fn machine(id: &str, state: &str) -> ProjectedMachineTargetInfo {
    ProjectedMachineTargetInfo {
        id: id.parse().unwrap(),
        name: format!("{id}-box"),
        source_core_id: None,
        state: state.to_owned(),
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
    }
}

fn directory(environment_id: &str, cores: &[(&str, Option<&str>)]) -> EnvironmentDirectoryInfo {
    EnvironmentDirectoryInfo {
        environment_id: environment_id.parse().unwrap(),
        name: environment_id.to_owned(),
        freshness: DirectoryFreshnessKind::Fresh,
        core_status: None,
        cores: cores
            .iter()
            .map(|(core_id, state)| ProjectedCoreDirectoryInfo {
                core_id: (*core_id).parse().unwrap(),
                name: (*core_id).to_owned(),
                machine: state.map(|state| machine(core_id, state)),
                freshness: DirectoryFreshnessKind::Fresh,
                terminals: Vec::new(),
            })
            .collect(),
    }
}

fn core_layout(core_id: &str, space_ids: &[&str]) -> CoreLayout {
    let spaces: Vec<_> = space_ids
        .iter()
        .map(|id| serde_json::json!({ "id": id, "name": id, "tabs": [] }))
        .collect();
    CoreLayout {
        core_id: core_id.parse().unwrap(),
        document: VersionedLayoutDocument::from_value(
            1,
            Some(serde_json::json!({ "version": 1, "spaces": spaces })),
        )
        .expect("layout"),
        places: BTreeMap::new(),
        home: None,
        pending_repositories: Vec::new(),
        repositories: BTreeMap::new(),
    }
}

/// Each listed Space as `core/space`, with `*` on the one in front and `-` on one that is offline.
fn listed_spaces(projection: &WorkbenchProjection) -> Vec<String> {
    let slice = projection.sidebar_spaces();
    let in_front = (
        slice.active_environment_id.as_ref(),
        slice.active_core_id.as_ref(),
        slice.active_space_id.as_ref(),
    );
    slice
        .computers
        .iter()
        .flat_map(|computer| &computer.spaces)
        .map(|space| {
            let this = (
                Some(&space.environment_id),
                Some(&space.core_id),
                Some(&space.space_id),
            );
            let front = if this == in_front { "*" } else { "" };
            let offline = if space.online { "" } else { "-" };
            format!("{}/{}{front}{offline}", space.core_id, space.space_id)
        })
        .collect()
}

#[test]
fn switching_spaces_and_opening_a_peek_only_publish_changed_slices() {
    use sigo_layout_client::{AgentState, PeekControlMode, PeekFitMode, PeekSession};

    let projection = WorkbenchProjection::new();
    let env = "env".parse().unwrap();
    let mut scene = empty_layout_scene("core", vec![space("one"), space("two")]);
    projection.set_active_scene(&env, scene.clone());
    let window = projection.window_chrome_notifications();
    let sidebar = projection.sidebar_spaces_notifications();
    let tabs = projection.tab_bar_notifications();
    let palette = projection.palette_index_notifications();
    scene.active_space_id = Some("two".parse().unwrap());
    projection.set_active_scene(&env, scene.clone());
    assert_eq!(projection.window_chrome().active_space_name, "two");
    assert_eq!(projection.window_chrome_notifications(), window + 1);
    assert_eq!(projection.sidebar_spaces_notifications(), sidebar + 1);
    assert_eq!(projection.tab_bar_notifications(), tabs + 1);
    assert_eq!(projection.palette_index_notifications(), palette);

    scene.peek = Some(PeekSession {
        terminal_id: "terminal".parse().unwrap(),
        title: "Peek".into(),
        parent_terminal_id: None,
        parent_title: None,
        status: AgentState::Idle,
        control_mode: PeekControlMode::Observing,
        fit_mode: PeekFitMode::Fitted,
        loading: false,
        exited: false,
        exit_code: None,
        initial_cols: 80,
        initial_rows: 24,
        back_stack: Vec::new(),
        helper_terminals: Vec::new(),
        menu_open: false,
    });
    projection.set_active_scene(&env, scene.clone());
    projection.set_active_scene(&env, scene);
    assert_eq!(projection.window_chrome_notifications(), window + 1);
    assert_eq!(projection.sidebar_spaces_notifications(), sidebar + 1);
    assert_eq!(projection.tab_bar_notifications(), tabs + 1);
    assert_eq!(projection.palette_index_notifications(), palette);
}

#[test]
fn a_target_layout_never_replaces_the_spaces_of_another_target() {
    let projection = WorkbenchProjection::new();
    for (id, is_self) in [("env-mac", true), ("env-vps", false)] {
        projection.upsert_computer(ComputerMetadataInput {
            environment_id: id.parse().unwrap(),
            name: id.to_owned(),
            is_self,
            online: true,
            ..ComputerMetadataInput::new(id.parse().unwrap())
        });
    }
    projection.set_directory(
        &"env-mac".parse().unwrap(),
        directory("env-mac", &[("mac", None), ("gpu", Some("connected"))]),
    );
    projection.set_directory(
        &"env-vps".parse().unwrap(),
        directory("env-vps", &[("vps", None)]),
    );

    // Both cores of the Mac have a Space with the id `space`.
    projection.set_active_scene(
        &"env-mac".parse().unwrap(),
        empty_layout_scene("mac", vec![space("space")]),
    );
    projection.set_core_layout(
        &"env-mac".parse().unwrap(),
        &core_layout("gpu", &["space", "train"]),
    );
    projection.set_core_layout(&"env-vps".parse().unwrap(), &core_layout("vps", &["api"]));
    assert_eq!(
        listed_spaces(&projection),
        ["mac/space*", "gpu/space", "gpu/train", "vps/api"]
    );

    projection.set_active_scene(
        &"env-mac".parse().unwrap(),
        empty_layout_scene("gpu", vec![space("space")]),
    );
    assert_eq!(
        listed_spaces(&projection),
        ["mac/space", "gpu/space*", "vps/api"]
    );
    assert_eq!(
        projection
            .sidebar_spaces()
            .active_core_id
            .as_ref()
            .unwrap()
            .as_str(),
        "gpu"
    );
    let tabs = projection.tab_bar();
    assert_eq!(
        (
            tabs.core_id.as_ref().map_or("", AsRef::as_ref),
            tabs.space_id.as_ref().map_or("", AsRef::as_ref)
        ),
        ("gpu", "space")
    );

    // A target on another Computer goes in front, and the Mac keeps both of its targets.
    projection.set_active_scene(
        &"env-vps".parse().unwrap(),
        empty_layout_scene("vps", vec![space("api")]),
    );
    assert_eq!(
        listed_spaces(&projection),
        ["mac/space", "gpu/space", "gpu/train", "vps/api*"]
    );
    assert_eq!(
        projection
            .window_chrome()
            .active_environment_id
            .as_ref()
            .unwrap()
            .as_str(),
        "env-vps"
    );
}

#[test]
fn an_offline_target_keeps_its_last_known_spaces() {
    let projection = WorkbenchProjection::new();
    projection.upsert_computer(ComputerMetadataInput {
        environment_id: String::from("env-mac").parse().unwrap(),
        is_self: true,
        online: true,
        ..ComputerMetadataInput::new(("env-mac").parse().unwrap())
    });
    projection.set_directory(
        &"env-mac".parse().unwrap(),
        directory(
            "env-mac",
            &[
                ("mac", None),
                ("gpu", Some("connected")),
                ("idle", Some("connected")),
            ],
        ),
    );
    projection.set_core_layout(&"env-mac".parse().unwrap(), &core_layout("mac", &["sigo"]));
    projection.set_core_layout(&"env-mac".parse().unwrap(), &core_layout("gpu", &["train"]));
    assert_eq!(
        projection.reachable_cores(&"env-mac".parse().unwrap()),
        ["gpu", "idle", "mac"].map(|id| id.parse().unwrap()).into()
    );

    let status = |machines| EnvironmentStreamEvent::StatusUpdate {
        revision: 1,
        generation: 1,
        local_core: None,
        freshness: DirectoryFreshnessKind::Fresh,
        machines,
        has_machines: true,
    };
    projection.apply_directory_event(
        &"env-mac".parse().unwrap(),
        status(vec![
            machine("gpu", "offline"),
            machine("idle", "connected"),
        ]),
    );
    assert_eq!(listed_spaces(&projection), ["mac/sigo", "gpu/train-"]);
    assert_eq!(
        projection.reachable_cores(&"env-mac".parse().unwrap()),
        ["idle", "mac"].map(|id| id.parse().unwrap()).into()
    );
    let machines: Vec<_> = projection.sidebar_spaces().computers[0]
        .remote_machines
        .iter()
        .map(|machine| (machine.id.clone(), machine.online, machine.space_count))
        .collect();
    assert_eq!(
        machines,
        [
            (sigo_types::id::CoreId::from_static("gpu"), false, 1),
            (sigo_types::id::CoreId::from_static("idle"), true, 0)
        ]
    );

    projection.set_computer_offline(&"env-mac".parse().unwrap(), ComputerOfflineState::default());
    assert_eq!(listed_spaces(&projection), ["mac/sigo-", "gpu/train-"]);

    // A machine that is no longer linked leaves the list.
    projection.set_directory(
        &"env-mac".parse().unwrap(),
        directory("env-mac", &[("mac", None)]),
    );
    projection.apply_directory_event(&"env-mac".parse().unwrap(), status(Vec::new()));
    assert_eq!(listed_spaces(&projection), ["mac/sigo-"]);

    let env = "env-mac".parse().unwrap();
    projection.apply_directory_event(
        &env,
        EnvironmentStreamEvent::Delta {
            revision: 2,
            generation: 1,
            core_id: "mac".parse().unwrap(),
            upserts: Vec::new(),
            removes: Vec::new(),
            core: None,
            remove_core: true,
            freshness: DirectoryFreshnessKind::Fresh,
        },
    );
    assert_eq!(
        projection.reachable_cores(&env),
        std::collections::BTreeSet::new()
    );
    assert_eq!(listed_spaces(&projection), Vec::<String>::new());
}

#[test]
fn agent_state_strictly_from_inbox() {
    let projection = WorkbenchProjection::new();
    projection.upsert_computer(ComputerMetadataInput {
        environment_id: String::from("env-1").parse().unwrap(),
        name: String::from("Workstation"),
        is_self: true,
        status: String::from("online"),
        online: true,
        service_online: true,
        ..ComputerMetadataInput::new(("env-1").parse().unwrap())
    });

    let space = SpaceModel {
        id: String::from("sp-1").parse().unwrap(),
        name: Some(String::from("Sigo")),
        folder: None,
        tabs: vec![
            TabModel {
                id: String::from("tab-agent").parse().unwrap(),
                name: None,
                root: SplitNode::Pane(terminal_pane("pane-agent", "term-agent")),
            },
            TabModel {
                id: String::from("tab-shell").parse().unwrap(),
                name: None,
                root: SplitNode::Pane(terminal_pane("pane-shell", "term-shell")),
            },
        ],
    };
    let mut scene = empty_layout_scene("core-1", vec![space]);
    scene.zoomed_pane_id = Some("pane-agent".parse().unwrap());
    projection.set_active_scene(&"env-1".parse().unwrap(), scene);

    // Daemon catalog reports `live` and `finished` ONLY; neither may fabricate an `AgentState`.
    projection.set_directory(
        &"env-1".parse().unwrap(),
        EnvironmentDirectoryInfo {
            environment_id: String::from("env-1").parse().unwrap(),
            name: String::from("Workstation"),
            freshness: DirectoryFreshnessKind::Fresh,
            core_status: None,
            cores: vec![ProjectedCoreDirectoryInfo {
                core_id: String::from("core-1").parse().unwrap(),
                name: String::from("local"),
                machine: None,
                freshness: DirectoryFreshnessKind::Fresh,
                terminals: vec![
                    ProjectedTerminalInfo {
                        shell_completion: None,
                        terminal_id: String::from("term-agent").parse().unwrap(),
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
                        terminal_id: String::from("term-shell").parse().unwrap(),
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
    let pane_agent = projection.pane_chrome(&"pane-agent".parse().unwrap());
    let pane_shell = projection.pane_chrome(&"pane-shell".parse().unwrap());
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
        &"env-1".parse().unwrap(),
        InboxSnapshotInfo {
            entries: vec![entry],
            has_fallback: false,
            fallback: Vec::new(),
            handoff: None,
            approvals: Vec::new(),
        },
    );

    let pane_agent_after = projection.pane_chrome(&"pane-agent".parse().unwrap());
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
    assert_eq!(
        projection
            .pane_chrome(&"pane-shell".parse().unwrap())
            .agent_state,
        None
    );
}

#[test]
fn every_supported_agent_has_chat_however_it_was_started() {
    // No terminal here carries a launch hook, as when the agent is typed into a shell.
    for (key, agent, state, chat) in [
        ("claude", true, "live", true),
        ("codex", true, "live", true),
        ("antigravity", true, "live", true),
        ("opencode", true, "live", true),
        ("pi", true, "live", true),
        ("amp", true, "live", false),
        ("zsh", false, "live", false),
        ("claude", true, "finished", false),
    ] {
        let projection = WorkbenchProjection::new();
        projection.upsert_computer(ComputerMetadataInput {
            environment_id: String::from("env-1").parse().unwrap(),
            name: String::from("Workstation"),
            is_self: true,
            ..ComputerMetadataInput::new(("env-1").parse().unwrap())
        });
        let space = SpaceModel {
            id: String::from("sp-1").parse().unwrap(),
            name: None,
            folder: None,
            tabs: vec![TabModel {
                id: String::from("tab-1").parse().unwrap(),
                name: None,
                root: SplitNode::Pane(terminal_pane("pane-1", "term-1")),
            }],
        };
        projection.set_active_scene(
            &"env-1".parse().unwrap(),
            empty_layout_scene("core-1", vec![space]),
        );
        projection.set_directory(
            &"env-1".parse().unwrap(),
            EnvironmentDirectoryInfo {
                environment_id: String::from("env-1").parse().unwrap(),
                name: String::from("Workstation"),
                freshness: DirectoryFreshnessKind::Fresh,
                core_status: None,
                cores: vec![ProjectedCoreDirectoryInfo {
                    core_id: String::from("core-1").parse().unwrap(),
                    name: String::from("local"),
                    machine: None,
                    freshness: DirectoryFreshnessKind::Fresh,
                    terminals: vec![ProjectedTerminalInfo {
                        state: state.to_owned(),
                        ..directory_terminal("term-1", "Title", key, agent)
                    }],
                }],
            },
        );
        assert_eq!(
            projection
                .pane_chrome(&"pane-1".parse().unwrap())
                .chat_available,
            chat,
            "{key} {state}"
        );
    }
}

fn directory_terminal(id: &str, title: &str, key: &str, agent: bool) -> ProjectedTerminalInfo {
    ProjectedTerminalInfo {
        shell_completion: None,
        terminal_id: id.parse().unwrap(),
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
        id: id.parse().unwrap(),
        name: name.map(str::to_owned),
        root: SplitNode::Split {
            id: format!("split-{id}").parse().unwrap(),
            axis: sigo_layout_client::SplitAxis::Row,
            title: None,
            children: panes.into_iter().map(SplitNode::Pane).collect(),
            weight: 1.0,
        },
    }
}

/// One Space with a mixed tab (shell, then two agents), a named shell tab and a file tab.
fn scene_with_tabs() -> LayoutSceneView {
    let file = PaneNode {
        id: String::from("pane-file").parse().unwrap(),
        title: None,
        weight: 1.0,
        content: PaneContent::File {
            path: String::from("/Users/dev/sigo/README.md"),
        },
    };
    empty_layout_scene(
        "core-1",
        vec![SpaceModel {
            id: String::from("sp-1").parse().unwrap(),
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
    )
}

fn projection_with_tabs() -> WorkbenchProjection {
    let projection = WorkbenchProjection::new();
    projection.upsert_computer(ComputerMetadataInput {
        environment_id: String::from("env-1").parse().unwrap(),
        name: String::from("Workstation"),
        is_self: true,
        status: String::from("online"),
        online: true,
        ..ComputerMetadataInput::new(("env-1").parse().unwrap())
    });
    projection.set_active_scene(&"env-1".parse().unwrap(), scene_with_tabs());
    projection.set_directory(
        &"env-1".parse().unwrap(),
        EnvironmentDirectoryInfo {
            environment_id: String::from("env-1").parse().unwrap(),
            name: String::from("Workstation"),
            freshness: DirectoryFreshnessKind::Fresh,
            core_status: None,
            cores: vec![ProjectedCoreDirectoryInfo {
                core_id: String::from("core-1").parse().unwrap(),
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
        &"env-1".parse().unwrap(),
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
    assert_eq!(bar.environment_id.as_ref().unwrap().as_str(), "env-1");
    assert_eq!(bar.space_id.as_ref().unwrap().as_str(), "sp-1");
    assert_eq!(bar.space_name, "Sigo");

    let [mixed, named, file] = bar.tabs.as_slice() else {
        panic!("expected three tabs, got {:?}", bar.tabs);
    };
    // The first agent leads, although a shell comes first.
    assert_eq!(mixed.title, "Fix the layout");
    assert_eq!(mixed.explicit_name, None);
    assert_eq!(mixed.program_key.as_deref(), Some("claude"));
    assert!(mixed.is_agent && mixed.active && mixed.available);
    assert_eq!(
        mixed.terminal_ids,
        ["term-a", "term-shell", "term-b"].map(sigo_types::id::TerminalId::from_static)
    );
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
    assert_eq!(file.terminal_ids, []);
}

#[test]
fn pane_overview_lists_every_pane_of_the_space_in_tab_order() {
    let projection = projection_with_tabs();
    set_agent_states(
        &projection,
        &[("term-a", "Needs you", true), ("term-b", "Done", false)],
    );
    let overview = projection.pane_overview();
    assert_eq!(overview.space_id.as_ref().unwrap().as_str(), "sp-1");
    assert_eq!(overview.space_name, "Sigo");
    assert!(overview.online);
    let ids: Vec<_> = overview
        .panes
        .iter()
        .map(|pane| (pane.tab_id.as_str(), pane.pane_id.as_str()))
        .collect();
    assert_eq!(
        ids,
        [
            ("tab-mixed", "pane-shell"),
            ("tab-mixed", "pane-a"),
            ("tab-mixed", "pane-b"),
            ("tab-named", "pane-deploy"),
            ("tab-file", "pane-file"),
        ]
    );

    let [_, agent, named, alone, file] = overview.panes.as_slice() else {
        panic!("expected five panes, got {:?}", overview.panes);
    };
    assert_eq!(agent.title, "Fix the layout");
    assert_eq!(agent.given_name, None);
    assert_eq!(agent.agent_state.as_deref(), Some("Needs you"));
    assert_eq!(agent.since, Some(1));
    assert!(agent.is_agent && agent.rest == PaneRest::Busy);
    assert_eq!(named.given_name.as_deref(), Some("Tests"));
    assert_eq!(named.agent_state.as_deref(), Some("Done"));
    // The name of a tab is that of its only pane.
    assert_eq!(alone.given_name.as_deref(), Some("Deploy"));
    assert_eq!(file.title, "README.md");
    assert_eq!(file.file_path.as_deref(), Some("/Users/dev/sigo/README.md"));
    assert_eq!(file.terminal_id, None);
}

#[test]
fn pane_overview_says_which_terminal_rests_and_the_branch_of_its_checkout() {
    let projection = projection_with_tabs();
    let environment = "env-1".parse().unwrap();
    let terminal = |id: &str, title: &str, key: &str, cwd: &str| ProjectedTerminalInfo {
        cwd: Some(cwd.to_owned()),
        ..directory_terminal(id, title, key, key == "claude")
    };
    projection.set_directory(
        &environment,
        EnvironmentDirectoryInfo {
            environment_id: environment.clone(),
            name: String::from("Workstation"),
            freshness: DirectoryFreshnessKind::Fresh,
            core_status: None,
            cores: vec![ProjectedCoreDirectoryInfo {
                core_id: String::from("core-1").parse().unwrap(),
                name: String::from("local"),
                machine: None,
                freshness: DirectoryFreshnessKind::Fresh,
                terminals: vec![
                    terminal("term-shell", "~/sigo", "shell", "/Users/dev/sigo/apps"),
                    terminal(
                        "term-a",
                        "Fix it",
                        "claude",
                        "/Users/dev/sigo/.worktrees/fix",
                    ),
                    terminal("term-b", "pnpm dev", "node", "/Users/dev/sigo-notes"),
                    terminal("term-deploy", "", "shell", "/Users/dev/sigo"),
                ],
            }],
        },
    );
    let mut scene = scene_with_tabs();
    scene.repositories.insert(
        "sp-1".parse().unwrap(),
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
            worktrees: vec![RepositoryWorktreeInfo {
                path: String::from("/Users/dev/sigo/.worktrees/fix"),
                branch: Some(String::from("fix/relay")),
                head: None,
            }],
        },
    );
    projection.set_active_scene(&environment, scene);
    let panes = projection.pane_overview().panes;
    let rests: Vec<_> = panes
        .iter()
        .map(|pane| pane.rest != PaneRest::Busy)
        .collect();
    assert_eq!(rests, [true, false, false, true, false]);
    let branches: Vec<_> = panes.iter().map(|pane| pane.branch.as_deref()).collect();
    assert_eq!(
        branches,
        [Some("main"), Some("fix/relay"), None, Some("main"), None]
    );
}

#[test]
fn mounted_unnamed_agent_keeps_directory_and_inbox_title_in_tab_bar_and_pane() {
    let projection = WorkbenchProjection::new();
    let env_id: sigo_types::id::EnvironmentId = "env-1".parse().unwrap();
    let pane_id: sigo_types::id::PaneId = "pane-agy".parse().unwrap();
    projection.upsert_computer(ComputerMetadataInput {
        environment_id: env_id.clone(),
        name: String::from("Workstation"),
        is_self: true,
        status: String::from("online"),
        online: true,
        ..ComputerMetadataInput::new(env_id.clone())
    });
    projection.set_active_scene(
        &env_id,
        empty_layout_scene(
            "core-1",
            vec![SpaceModel {
                id: "sp-1".parse().unwrap(),
                name: Some(String::from("Sigo")),
                folder: None,
                tabs: vec![tab(
                    "tab-agy",
                    Some("Antigravity"),
                    vec![terminal_pane("pane-agy", "term-agy")],
                )],
            }],
        ),
    );
    let agy_directory = |title: &str| EnvironmentDirectoryInfo {
        environment_id: env_id.clone(),
        name: String::from("Workstation"),
        freshness: DirectoryFreshnessKind::Fresh,
        core_status: None,
        cores: vec![ProjectedCoreDirectoryInfo {
            core_id: "core-1".parse().unwrap(),
            name: String::from("local"),
            machine: None,
            freshness: DirectoryFreshnessKind::Fresh,
            terminals: vec![ProjectedTerminalInfo {
                shell_completion: None,
                terminal_id: "term-agy".parse().unwrap(),
                name: None,
                title: title.to_owned(),
                state: String::from("live"),
                cwd: None,
                exit_code: None,
                finished_at_ms: None,
                program: Some(ProjectedTerminalProgramInfo {
                    key: String::from("antigravity"),
                    name: String::from("Antigravity"),
                    agent: true,
                }),
                chat_hook: false,
                scratch: None,
            }],
        }],
    };
    projection.set_directory(&env_id, agy_directory("Check sidebar spacing"));

    // A mounted pane starts with an empty VT title and may emit default agent or shell titles;
    // none of them may shadow the session title from the Host directory.
    let mut now = 1_000;
    for unnamed in [
        "",
        "Antigravity",
        "Antigravity CLI",
        "⚑ 1 needs you · Antigravity CLI",
        "Antigravity CLI · New Conversation",
        "agy",
        "New Conversation",
        "~/repos/sigo",
        "jojo@macbook: ~/repos/sigo",
        "term-agy",
    ] {
        projection.push_pane_title(&pane_id, unnamed.to_owned(), now);
        now += TITLE_COALESCE_INTERVAL_MS;
        assert_eq!(
            projection.tab_bar().tabs[0].title,
            "Check sidebar spacing",
            "unnamed VT title {unnamed:?} must not shadow directory title in tab bar"
        );
        assert_eq!(
            projection.pane_chrome(&pane_id).title,
            "Check sidebar spacing",
            "unnamed VT title {unnamed:?} must not shadow directory title in pane chrome"
        );
    }

    // When the directory still holds an unnamed title (e.g. older host daemon before status.title
    // projection), the Inbox entry title still names both the top tab and the pane header.
    projection.set_directory(&env_id, agy_directory("Antigravity"));
    let mut inbox_entry =
        make_inbox_entry("env-1", "core-1", "term-agy", "active", "working", "", 1);
    inbox_entry.title = String::from("Summarize spacing");
    inbox_entry.agent = String::from("antigravity");
    projection.set_inbox_snapshot(
        &env_id,
        InboxSnapshotInfo {
            entries: vec![inbox_entry],
            has_fallback: false,
            fallback: Vec::new(),
            handoff: None,
            approvals: Vec::new(),
        },
    );
    assert_eq!(projection.tab_bar().tabs[0].title, "Summarize spacing");
    assert_eq!(projection.pane_chrome(&pane_id).title, "Summarize spacing");

    // Once the agent emits an informative live OSC title, both tab bar and pane adopt it at once.
    projection.push_pane_title(&pane_id, String::from("Fix tab bar title"), now);
    assert_eq!(projection.tab_bar().tabs[0].title, "Fix tab bar title");
    assert_eq!(projection.pane_chrome(&pane_id).title, "Fix tab bar title");
}

#[test]
fn a_terminal_has_the_name_of_its_pane_or_of_the_tab_it_is_alone_in() {
    let spaces = projection_with_tabs().sidebar_spaces();
    let given = |terminal: &str| {
        let row = spaces.computers[0].spaces[0]
            .terminals
            .iter()
            .find(|row| row.terminal_id.as_str() == terminal)
            .unwrap();
        (row.given_name.as_deref(), row.title.as_str())
    };
    assert_eq!(given("term-b"), (Some("Tests"), "Tests"));
    assert_eq!(given("term-deploy"), (Some("Deploy"), "Deploy"));
    // Without a name of its own it follows its program.
    assert_eq!(given("term-shell"), (None, "~/sigo"));

    // The palette finds a terminal by the name that its pane shows.
    let palette = projection_with_tabs().palette_index();
    let title = |terminal: &str| {
        let item = palette
            .terminals
            .iter()
            .find(|item| item.terminal_id.as_str() == terminal);
        item.map(|item| item.title.as_str())
    };
    assert_eq!(title("term-b"), Some("Tests"));
    assert_eq!(title("term-deploy"), Some("Deploy"));
    assert_eq!(title("term-shell"), Some("~/sigo"));
}

#[tokio::test]
async fn a_computer_is_online_again_once_its_inbox_stream_is_back() {
    let projection = projection_with_tabs();
    let online = || projection.sidebar_spaces().computers[0].online;
    let ingest = async |event| {
        let mut stream = FakeInboxStream {
            events: VecDeque::from([event]),
        };
        projection
            .ingest_inbox_stream(&"env-1".parse().unwrap(), &mut stream)
            .await
    };
    let before = projection.sidebar_spaces().computers[0].clone();

    let lost =
        EnvironmentClientError::Channel(ChannelError::Lost(String::from("daemon restarted")));
    assert!(ingest(Err(lost)).await.is_err());
    assert!(!online());

    let back = InboxStreamEvent::Resumed { cursor: None };
    assert!(ingest(Ok(Some(back))).await.is_ok());
    assert_eq!(projection.sidebar_spaces().computers[0], before);
}

#[test]
fn a_finished_turn_that_was_seen_is_idle_at_once() {
    let projection = projection_with_tabs();
    set_agent_states(&projection, &[("term-a", "Done", false)]);
    let state = || projection.tab_bar().tabs[0].agent_state.clone();
    let target = TerminalTarget {
        environment_id: String::from("env-1").parse().unwrap(),
        core_id: String::from("core-1").parse().unwrap(),
        terminal_id: String::from("term-a").parse().unwrap(),
    };
    // Another turn finished meanwhile, so what was seen is not this one.
    projection.mark_inbox_entry(&target, 0, InboxMarkActionKind::Read);
    assert_eq!(state().as_deref(), Some("Done"));

    projection.mark_inbox_entry(&target, 1, InboxMarkActionKind::Read);
    assert_eq!(state().as_deref(), Some("Idle"));
}

#[test]
fn a_seen_turn_stays_idle_while_its_agent_still_reports_done() {
    let projection = projection_with_tabs();
    let target = TerminalTarget {
        environment_id: String::from("env-1").parse().unwrap(),
        core_id: String::from("core-1").parse().unwrap(),
        terminal_id: String::from("term-a").parse().unwrap(),
    };
    // What the Host sends: the group applies `herdr.seen`, the state is what the agent reported.
    let shown = |reported: &str, group: &str| {
        let entry = make_inbox_entry("env-1", "core-1", "term-a", reported, group, "", 1);
        projection.set_inbox_snapshot(
            &"env-1".parse().unwrap(),
            InboxSnapshotInfo {
                entries: vec![entry],
                ..Default::default()
            },
        );
        let row = projection.sidebar_inbox().entries[0].clone();
        let tab = projection.tab_bar().tabs[0].agent_state.clone();
        assert_eq!(tab.as_deref(), Some(row.state.as_str()));
        (row.group, row.state)
    };
    let both = |label: &str| (label.to_owned(), label.to_owned());
    assert_eq!(shown("Done", "Idle"), both("Idle"));
    assert_eq!(shown("Idle", "Done"), both("Done"));

    // The Host matches a mark by the reported state, so showing `Idle` must not change it.
    assert_eq!(shown("Done", "Done"), both("Done"));
    projection.mark_inbox_entry(&target, 1, InboxMarkActionKind::Read);
    assert_eq!(projection.sidebar_inbox().entries[0].state, "Idle");
    assert_eq!(projection.inbox_entry(&target).unwrap().state, "Done");
}

#[test]
fn an_agent_named_after_its_program_shows_its_live_title() {
    let projection = projection_with_tabs();
    projection.set_active_scene(
        &"env-1".parse().unwrap(),
        empty_layout_scene(
            "core-1",
            vec![SpaceModel {
                id: String::from("sp-1").parse().unwrap(),
                name: None,
                folder: None,
                tabs: vec![tab(
                    "tab-new",
                    Some("claude"),
                    vec![PaneNode {
                        title: Some(String::from("claude")),
                        ..terminal_pane("pane-a", "term-a")
                    }],
                )],
            }],
        ),
    );
    let spaces = projection.sidebar_spaces();
    let row = &spaces.computers[0].spaces[0].terminals[0];
    assert_eq!(row.given_name, None);
    assert_eq!(row.title, "⠋ Fix the layout");
    assert_eq!(
        projection.pane_chrome(&"pane-a".parse().unwrap()).title,
        "⠋ Fix the layout"
    );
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
    projection.set_computer_offline(&"env-1".parse().unwrap(), ComputerOfflineState::default());
    let offline = projection.tab_bar().tabs;
    // The tabs stay with their last known state, but their terminals cannot be reached.
    assert_eq!(offline[0].title, "Fix the layout");
    assert_eq!(offline[0].agent_state.as_deref(), Some("Needs you"));
    assert!(!offline[0].available && !offline[1].available);
    assert!(offline[2].available);

    projection.set_active_scene(
        &"env-1".parse().unwrap(),
        empty_layout_scene(
            "core-1",
            vec![SpaceModel {
                id: String::from("sp-1").parse().unwrap(),
                name: Some(String::from("Sigo")),
                folder: None,
                tabs: Vec::new(),
            }],
        ),
    );
    let bar = projection.tab_bar();
    assert_eq!(
        (
            bar.space_id.as_ref().map_or("", AsRef::as_ref),
            bar.space_name.as_str()
        ),
        ("sp-1", "Sigo")
    );
    assert_eq!(bar.tabs, Vec::new());

    projection.set_active_scene(
        &"env-1".parse().unwrap(),
        empty_layout_scene("core-1", Vec::new()),
    );
    let bar = projection.tab_bar();
    assert_eq!(bar.environment_id.as_ref().unwrap().as_str(), "env-1");
    assert_eq!(
        (
            bar.space_id.as_ref().map_or("", AsRef::as_ref),
            bar.space_name.as_str()
        ),
        ("", "")
    );
    assert_eq!(bar.tabs, Vec::new());
}

#[test]
fn unified_cross_computer_inbox_ordering_nesting_and_offline_retention() {
    let projection = WorkbenchProjection::new();

    projection.upsert_computer(ComputerMetadataInput {
        environment_id: String::from("env-local").parse().unwrap(),
        name: String::from("MacBook"),
        is_self: true,
        status: String::from("online"),
        online: true,
        service_online: true,
        ..ComputerMetadataInput::new(("env-local").parse().unwrap())
    });
    projection.upsert_computer(ComputerMetadataInput {
        environment_id: String::from("env-remote").parse().unwrap(),
        name: String::from("Linux Box"),
        is_self: false,
        status: String::from("online"),
        online: true,
        service_online: true,
        ..ComputerMetadataInput::new(("env-remote").parse().unwrap())
    });

    // Both online computers are in subscription scope.
    assert_eq!(
        projection.inbox_subscription_targets(),
        vec![
            sigo_types::id::EnvironmentId::from_static("env-local"),
            sigo_types::id::EnvironmentId::from_static("env-remote")
        ]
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
        environment_id: String::from("env-local").parse().unwrap(),
        core_id: String::from("core-l").parse().unwrap(),
        terminal_id: String::from("t-parent").parse().unwrap(),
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
    child.parent_core_id = Some("core-l".parse().unwrap());
    child.parent_terminal_id = Some("t-parent".parse().unwrap());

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
        id: String::from("appr-1").parse().unwrap(),
        origin: String::from("explainer"),
        agent: String::from("claude"),
        environment_id: Some(String::from("env-local").parse().unwrap()),
        core_id: Some(String::from("core-l").parse().unwrap()),
        terminal_id: Some(String::from("t-parent").parse().unwrap()),
        action: String::from("publish"),
        target: String::from("docs/arch"),
        created_at: 350,
        expires_at: 950,
        state: OperationApprovalStateKind::Pending,
        decided_by: None,
        explainer: Some(ExplainerOperationApprovalInfo {
            id: String::from("exp-1").parse().unwrap(),
            version: 2,
            thumbnail: true,
            workspace_name: Some(String::from("Core")),
            member_count: Some(5),
        }),
    };

    projection.set_inbox_snapshot(
        &"env-local".parse().unwrap(),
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
        &"env-remote".parse().unwrap(),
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
        &"env-remote".parse().unwrap(),
        ComputerOfflineState {
            status_message: String::from("Offline 2 min"),
            last_seen_at_ms: Some(1_734_567_000_000),
        },
    );

    // Only online `env-local` remains an active stream subscription target.
    assert_eq!(
        projection.inbox_subscription_targets(),
        vec![sigo_types::id::EnvironmentId::from_static("env-local")]
    );

    let inbox = projection.sidebar_inbox();
    let group_labels: Vec<&str> = inbox.groups.iter().map(|g| g.label.as_str()).collect();
    assert_eq!(group_labels, INBOX_GROUP_ORDER.to_vec());

    // `Snoozed` is collapsed by default; others are expanded.
    assert!(!inbox.groups[0].collapsed); // Pinned
    assert!(inbox.groups[5].collapsed); // Snoozed

    // t-parent once, although it also has a pending approval. t-err is on an offline Computer, and
    // t-snoozed waits.
    assert_eq!(inbox.needs_you_count, 1);

    // Verify exact flattened order & parent-child nesting depth.
    let ordered_ids: Vec<(&str, u32, bool)> = inbox
        .entries
        .iter()
        .map(|e| (terminal_id(e), e.depth, e.computer_offline))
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
    assert_eq!(inbox.approvals[0].id.as_str(), "appr-1");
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
        environment_id: String::from("env-1").parse().unwrap(),
        name: String::from("Mac"),
        is_self: true,
        status: String::from("online"),
        online: true,
        service_online: true,
        ..ComputerMetadataInput::new(("env-1").parse().unwrap())
    });

    let space = SpaceModel {
        id: String::from("sp-1").parse().unwrap(),
        name: Some(String::from("Repo")),
        folder: None,
        tabs: vec![TabModel {
            id: String::from("tab-1").parse().unwrap(),
            name: None,
            root: SplitNode::Split {
                id: String::from("split-1").parse().unwrap(),
                axis: sigo_layout_client::SplitAxis::Row,
                title: None,
                children: vec![
                    SplitNode::Pane(terminal_pane("pane-term", "term-1")),
                    SplitNode::Pane(PaneNode {
                        id: String::from("pane-file").parse().unwrap(),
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
    let mut scene = empty_layout_scene("core-1", vec![space]);
    scene.visible_pane_ids = vec!["pane-term".parse().unwrap(), "pane-file".parse().unwrap()];
    projection.set_active_scene(&"env-1".parse().unwrap(), scene.clone());
    projection.set_directory(
        &"env-1".parse().unwrap(),
        EnvironmentDirectoryInfo {
            environment_id: String::from("env-1").parse().unwrap(),
            name: String::from("Mac"),
            freshness: DirectoryFreshnessKind::Fresh,
            core_status: None,
            cores: vec![ProjectedCoreDirectoryInfo {
                core_id: String::from("core-remote").parse().unwrap(),
                name: String::from("devbox"),
                machine: Some(ProjectedMachineTargetInfo {
                    id: String::from("m-1").parse().unwrap(),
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
                    terminal_id: String::from("term-1").parse().unwrap(),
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
        "pane-term".parse().unwrap(),
        PaneRuntimeInput {
            cols: 120,
            rows: 40,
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
    let term_pane = projection.pane_chrome(&"pane-term".parse().unwrap());
    assert_eq!(term_pane.program_key.as_deref(), Some("codex"));
    assert_eq!(term_pane.program_name.as_deref(), Some("Codex"));
    assert!(term_pane.is_agent);
    assert!(!term_pane.chat_available, "Remote machines have no Chat");
    assert_eq!(term_pane.other_holder, "iPhone");
    assert_eq!(term_pane.viewer_presence, "iPad is observing");
    assert!(term_pane.is_remote_machine);
    assert_eq!(term_pane.machine_name.as_deref(), Some("devbox"));
    assert_eq!(term_pane.file_path, None);
    assert!(
        term_pane.visible,
        "the scene says what shows, not the surface"
    );

    let file_pane = projection.pane_chrome(&"pane-file".parse().unwrap());
    assert_eq!(
        file_pane.file_path.as_deref(),
        Some("/Users/dev/sigo/README.md")
    );
    assert_eq!(file_pane.title, "README.md");
    assert_eq!(file_pane.core_id.as_ref().unwrap().as_str(), "core-1");
    assert!(file_pane.visible);
    scene.visible_pane_ids.clear();
    projection.set_active_scene(&"env-1".parse().unwrap(), scene);
    assert!(
        !projection
            .pane_chrome(&"pane-file".parse().unwrap())
            .visible
    );
    assert!(
        !projection
            .pane_chrome(&"pane-term".parse().unwrap())
            .visible
    );

    // 50ms title coalescing & 16ms frame-coalesced cwd/progress.
    assert!(projection.push_pane_title(&"pane-term".parse().unwrap(), String::from("t0"), 1000));
    assert!(!projection.push_pane_title(&"pane-term".parse().unwrap(), String::from("t1"), 1010));
    assert!(!projection.push_pane_title(&"pane-term".parse().unwrap(), String::from("t2"), 1030));
    assert_eq!(
        projection.pane_chrome(&"pane-term".parse().unwrap()).title,
        "t0"
    );

    assert!(projection.push_pane_cwd(
        &"pane-term".parse().unwrap(),
        Some(String::from("/srv/a")),
        1000
    ));
    assert!(!projection.push_pane_cwd(
        &"pane-term".parse().unwrap(),
        Some(String::from("/srv/b")),
        1005
    ));
    assert!(projection.push_pane_progress(
        &"pane-term".parse().unwrap(),
        Some(25),
        1000 + FRAME_COALESCE_INTERVAL_MS
    ));
    assert!(!projection.push_pane_progress(
        &"pane-term".parse().unwrap(),
        Some(80),
        1000 + FRAME_COALESCE_INTERVAL_MS + 4
    ));

    // Flush at +32ms: cwd and progress flush, title still pending until +50ms.
    let flushed_frame = projection.flush_coalesced(1000 + FRAME_COALESCE_INTERVAL_MS * 2);
    assert_eq!(
        flushed_frame,
        vec![sigo_types::id::PaneId::from_static("pane-term")]
    );
    let mid = projection.pane_chrome(&"pane-term".parse().unwrap());
    assert_eq!(mid.title, "t0");
    assert_eq!(mid.cwd.as_deref(), Some("/srv/b"));
    assert_eq!(mid.progress, Some(80));

    // Flush at +50ms: title flushes to latest `"t2"`.
    let flushed_title = projection.flush_coalesced(1000 + TITLE_COALESCE_INTERVAL_MS);
    assert_eq!(
        flushed_title,
        vec![sigo_types::id::PaneId::from_static("pane-term")]
    );
    assert_eq!(
        projection.pane_chrome(&"pane-term".parse().unwrap()).title,
        "t2"
    );

    // A terminal without a title reports its own address, which is no name for a pane.
    assert!(projection.push_pane_title(
        &"pane-term".parse().unwrap(),
        String::from("term-1"),
        5000
    ));
    assert_eq!(
        projection.pane_chrome(&"pane-term".parse().unwrap()).title,
        "initial"
    );
}

#[test]
fn zero_notifications_on_unrelated_updates() {
    let projection = WorkbenchProjection::new();
    projection.upsert_computer(ComputerMetadataInput {
        environment_id: String::from("env-1").parse().unwrap(),
        name: String::from("Mac"),
        is_self: true,
        status: String::from("online"),
        online: true,
        service_online: true,
        ..ComputerMetadataInput::new(("env-1").parse().unwrap())
    });
    let space = SpaceModel {
        id: String::from("sp-1").parse().unwrap(),
        name: Some(String::from("Main")),
        folder: None,
        tabs: vec![TabModel {
            id: String::from("tab-1").parse().unwrap(),
            name: Some(String::from("Fixed Tab")),
            root: SplitNode::Split {
                id: String::from("split-1").parse().unwrap(),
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
    projection.set_active_scene(
        &"env-1".parse().unwrap(),
        empty_layout_scene("core-1", vec![space]),
    );

    // Subscribe to every slice and mark initial state seen.
    let mut rx_window = projection.subscribe_window_chrome();
    let mut rx_spaces = projection.subscribe_sidebar_spaces();
    let mut rx_inbox = projection.subscribe_sidebar_inbox();
    let mut rx_tabs = projection.subscribe_tab_bar();
    let mut rx_pane1 = projection.subscribe_pane_chrome(&"pane-1".parse().unwrap());
    let mut rx_pane2 = projection.subscribe_pane_chrome(&"pane-2".parse().unwrap());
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
    let n_pane1 = projection.pane_chrome_notifications(&"pane-1".parse().unwrap());
    let n_pane2 = projection.pane_chrome_notifications(&"pane-2".parse().unwrap());
    let n_palette = projection.palette_index_notifications();

    // 1. Update pane-2's runtime state (`other_holder` + `cols`/`rows`): ONLY pane-2 notifies!
    projection.set_pane_runtime(
        "pane-2".parse().unwrap(),
        PaneRuntimeInput {
            cols: 90,
            rows: 30,
            control_state: String::from("Observing"),
            other_holder: String::from("iPhone"),
            ..PaneRuntimeInput::default()
        },
    );

    assert!(rx_pane2.has_changed());
    assert_eq!(
        projection.pane_chrome_notifications(&"pane-2".parse().unwrap()),
        n_pane2 + 1
    );
    // All unrelated slices received ZERO notifications.
    assert!(!rx_pane1.has_changed());
    assert!(!rx_window.has_changed());
    assert!(!rx_spaces.has_changed());
    assert!(!rx_inbox.has_changed());
    assert!(!rx_tabs.has_changed());
    assert!(!rx_palette.has_changed());
    assert_eq!(
        projection.pane_chrome_notifications(&"pane-1".parse().unwrap()),
        n_pane1
    );
    assert_eq!(projection.window_chrome_notifications(), n_window);
    assert_eq!(projection.sidebar_spaces_notifications(), n_spaces);
    assert_eq!(projection.sidebar_inbox_notifications(), n_inbox);
    assert_eq!(projection.tab_bar_notifications(), n_tabs);
    assert_eq!(projection.palette_index_notifications(), n_palette);

    // 2. Re-applying identical pane-2 runtime emits ZERO notifications everywhere.
    let _ = rx_pane2.borrow_and_update_clone();
    projection.set_pane_runtime(
        "pane-2".parse().unwrap(),
        PaneRuntimeInput {
            cols: 90,
            rows: 30,
            control_state: String::from("Observing"),
            other_holder: String::from("iPhone"),
            ..PaneRuntimeInput::default()
        },
    );
    assert!(!rx_pane2.has_changed());
    assert_eq!(
        projection.pane_chrome_notifications(&"pane-2".parse().unwrap()),
        n_pane2 + 1
    );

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
        environment_id: String::from("env-remote").parse().unwrap(),
        name: String::from("Remote Mac"),
        is_self: false,
        status: String::from("online"),
        online: true,
        service_online: true,
        ..ComputerMetadataInput::new(("env-remote").parse().unwrap())
    });

    let mut dir_stream = FakeDirectoryStream {
        events: VecDeque::from([Ok(Some(EnvironmentStreamEvent::Snapshot {
            revision: 1,
            generation: 1,
            directory: Some(Box::new(EnvironmentDirectoryInfo {
                environment_id: String::from("env-remote").parse().unwrap(),
                name: String::from("Remote Mac"),
                freshness: DirectoryFreshnessKind::Fresh,
                core_status: None,
                cores: vec![ProjectedCoreDirectoryInfo {
                    core_id: String::from("core-r").parse().unwrap(),
                    name: String::from("local"),
                    machine: None,
                    freshness: DirectoryFreshnessKind::Fresh,
                    terminals: vec![ProjectedTerminalInfo {
                        shell_completion: None,
                        terminal_id: String::from("term-r1").parse().unwrap(),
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
        .ingest_directory_stream(
            &"env-remote".parse().unwrap(),
            &mut dir_stream,
            CancellationToken::new(),
        )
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
            Err(EnvironmentClientError::Channel(ChannelError::Lost(
                String::from("relay disconnected"),
            ))),
        ]),
    };

    let err = projection
        .ingest_inbox_stream(&"env-remote".parse().unwrap(), &mut inbox_stream)
        .await;
    assert!(err.is_err());

    // After stream disconnect, the Computer is offline and its last Inbox entry is preserved!
    let inbox = projection.sidebar_inbox();
    assert_eq!(inbox.entries.len(), 1);
    assert_eq!(terminal_id(&inbox.entries[0]), "term-r1");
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

fn online_computer(environment_id: &str, name: &str, is_self: bool) -> ComputerMetadataInput {
    ComputerMetadataInput {
        environment_id: environment_id.parse().unwrap(),
        name: name.to_owned(),
        is_self,
        status: String::from("online"),
        online: true,
        service_online: true,
        ..ComputerMetadataInput::new(environment_id.parse().unwrap())
    }
}

fn iris() -> BotSummaryInfo {
    BotSummaryInfo {
        avatar: BotAvatarInfo { seed: 7, tone: 3 },
        ..serde_json::from_value(serde_json::json!({ "id": "iris", "name": "Iris" })).unwrap()
    }
}

/// A Local Task that Iris works, with a question of its agent.
fn question(task_id: &str, since: i64) -> LocalTaskInboxEntryInfo {
    LocalTaskInboxEntryInfo {
        task_id: task_id.parse().unwrap(),
        bot_id: "iris".parse().unwrap(),
        title: format!("Task {task_id}"),
        waits_for: LocalTaskWaitKind::Question,
        since,
    }
}

fn agent_snapshot(entries: Vec<InboxEntryDetail>) -> InboxSnapshotInfo {
    InboxSnapshotInfo {
        entries,
        has_fallback: false,
        fallback: Vec::new(),
        handoff: None,
        approvals: Vec::new(),
    }
}

fn fallback_snapshot(environment_id: &str, terminal_id: &str) -> InboxSnapshotInfo {
    InboxSnapshotInfo {
        entries: Vec::new(),
        has_fallback: true,
        fallback: vec![InboxFallbackTerminalInfo {
            environment_id: environment_id.parse().unwrap(),
            core_id: String::from("core").parse().unwrap(),
            terminal_id: terminal_id.parse().unwrap(),
            title: String::from("zsh"),
        }],
        handoff: None,
        approvals: Vec::new(),
    }
}

fn terminal_target(environment_id: &str, core_id: &str, terminal_id: &str) -> InboxTarget {
    InboxTarget::Terminal(TerminalTarget {
        environment_id: environment_id.parse().unwrap(),
        core_id: core_id.parse().unwrap(),
        terminal_id: terminal_id.parse().unwrap(),
    })
}

fn conversation_target(bot_id: &str, task_id: &str) -> InboxTarget {
    InboxTarget::BotConversation(LocalTaskTarget {
        environment_id: "env-local".parse().unwrap(),
        bot_id: bot_id.parse().unwrap(),
        task_id: task_id.parse().unwrap(),
    })
}

/// Signed-in projection with one local Computer.
fn local_projection() -> WorkbenchProjection {
    let projection = WorkbenchProjection::new();
    projection.set_shell_flags("connected", true, false);
    projection.upsert_computer(online_computer("env-local", "MacBook Pro", true));
    projection
}

#[test]
fn local_tasks_share_groups_order_and_count_with_agents() {
    let projection = local_projection();
    projection.set_inbox_snapshot(
        &"env-local".parse().unwrap(),
        agent_snapshot(vec![
            make_inbox_entry(
                "env-local",
                "core",
                "new",
                "Needs you",
                "Needs you",
                "new",
                300,
            ),
            make_inbox_entry(
                "env-local",
                "core",
                "old",
                "Needs you",
                "Needs you",
                "old",
                100,
            ),
        ]),
    );
    projection.set_computer_bots(&"env-local".parse().unwrap(), vec![iris()]);
    projection.set_waiting_local_tasks(&"env-local".parse().unwrap(), vec![question("ask", 200)]);

    let inbox = projection.sidebar_inbox();
    let rows: Vec<(&str, &InboxTarget)> = inbox
        .entries
        .iter()
        .map(|entry| (entry.group.as_str(), &entry.target))
        .collect();
    assert_eq!(
        rows,
        vec![
            ("Needs you", &terminal_target("env-local", "core", "new")),
            ("Needs you", &conversation_target("iris", "ask")),
            ("Needs you", &terminal_target("env-local", "core", "old")),
        ]
    );
    assert_eq!(inbox.needs_you_count, 3);
    assert_eq!(
        inbox.entries[1].bot_avatar,
        Some(BotAvatarSlice { seed: 7, tone: 3 })
    );
    assert_eq!(inbox.entries[0].bot_avatar, None);
}

#[test]
fn a_local_task_that_waits_is_a_row_of_its_bot_until_it_is_answered() {
    let projection = local_projection();
    projection.set_computer_bots(&"env-local".parse().unwrap(), vec![iris()]);
    let waiting = |bot_id: &str, task_id: &str, waits_for, since| LocalTaskInboxEntryInfo {
        task_id: task_id.parse().unwrap(),
        bot_id: bot_id.parse().unwrap(),
        title: format!("Task {task_id}"),
        waits_for,
        since,
    };
    let show = |local_tasks| {
        projection.set_waiting_local_tasks(&"env-local".parse().unwrap(), local_tasks);
        projection.sidebar_inbox()
    };
    let inbox = show(vec![
        waiting("iris", "result", LocalTaskWaitKind::Review, 200),
        waiting("iris", "stopped", LocalTaskWaitKind::Failure, 300),
        waiting("iris", "asks", LocalTaskWaitKind::Guardrail, 100),
        // Its Bot is not known here yet.
        waiting("nobody", "other", LocalTaskWaitKind::Review, 400),
    ]);
    let rows: Vec<_> = inbox
        .entries
        .iter()
        .map(|entry| (&*entry.group, &*entry.space_name, entry.message.as_deref()))
        .collect();
    assert_eq!(
        rows,
        [
            ("Needs you", "Iris", Some("Failed")),
            ("Needs you", "Iris", Some("Review")),
            ("Needs you", "Iris", Some("Guardrail")),
        ]
    );
    assert_eq!(inbox.needs_you_count, 3);
    assert_eq!(
        serde_json::to_value(&inbox.entries[1].target).expect("target JSON"),
        serde_json::json!({
            "kind": "localTask", "environmentId": "env-local", "botId": "iris", "taskId": "result",
        })
    );
    // An agent is answered in the conversation.
    assert_eq!(
        inbox.entries[2].target,
        InboxTarget::BotConversation(LocalTaskTarget {
            environment_id: "env-local".parse().unwrap(),
            bot_id: "iris".parse().unwrap(),
            task_id: "asks".parse().unwrap(),
        })
    );
    assert_eq!(show(Vec::new()).entries, []);
}

#[test]
fn a_computer_without_agent_status_hides_no_other_rows() {
    let projection = local_projection();
    projection.upsert_computer(online_computer("env-remote", "vps-tokyo", false));
    projection.set_inbox_snapshot(
        &"env-local".parse().unwrap(),
        fallback_snapshot("env-local", "t-shell"),
    );
    projection.set_computer_bots(&"env-local".parse().unwrap(), vec![iris()]);
    projection.set_waiting_local_tasks(&"env-local".parse().unwrap(), vec![question("ask", 200)]);
    projection.set_inbox_snapshot(
        &"env-remote".parse().unwrap(),
        agent_snapshot(vec![make_inbox_entry(
            "env-remote",
            "core",
            "t-remote",
            "Done",
            "Done",
            "",
            100,
        )]),
    );

    let inbox = projection.sidebar_inbox();
    assert_eq!(inbox.entries.len(), 2);
    assert_eq!(inbox.groups.len(), 2);
    assert!(inbox.has_fallback);
    assert_eq!(inbox.fallback[0].terminal_id.as_str(), "t-shell");
}

#[test]
fn palette_row_of_a_question_carries_the_conversation_of_its_bot() {
    let projection = local_projection();
    projection.set_computer_bots(&"env-local".parse().unwrap(), vec![iris()]);
    projection.set_waiting_local_tasks(&"env-local".parse().unwrap(), vec![question("ask", 200)]);
    let result = query_palette(
        &projection.palette_index(),
        &PaletteQueryRequest {
            query: String::from("Task ask"),
            ..PaletteQueryRequest::default()
        },
    );
    let row = result
        .groups
        .iter()
        .flat_map(|group| &group.rows)
        .find(|row| row.item_kind == "inbox")
        .expect("row of the question");
    assert_eq!(row.inbox_target, Some(conversation_target("iris", "ask")));
    assert_eq!(row.kind_label, "Bot");
    assert!(!row.disabled);

    let json = serde_json::to_value(row).expect("row JSON");
    assert_eq!(
        json["inboxTarget"],
        serde_json::json!({
            "kind": "botConversation",
            "environmentId": "env-local",
            "botId": "iris",
            "taskId": "ask"
        })
    );
}

#[test]
fn a_pane_names_the_core_of_its_scene_when_terminal_ids_collide() {
    let core = |core_id: &str, name: &str| ProjectedCoreDirectoryInfo {
        core_id: core_id.parse().unwrap(),
        name: String::from(name),
        machine: None,
        freshness: DirectoryFreshnessKind::Fresh,
        terminals: vec![ProjectedTerminalInfo {
            shell_completion: None,
            terminal_id: String::from("t7").parse().unwrap(),
            name: None,
            title: String::from(name),
            state: String::from("live"),
            cwd: None,
            exit_code: None,
            finished_at_ms: None,
            program: None,
            chat_hook: true,
            scratch: None,
        }],
    };
    let space = || SpaceModel {
        id: String::from("sp-1").parse().unwrap(),
        name: None,
        folder: None,
        tabs: vec![TabModel {
            id: String::from("tab-1").parse().unwrap(),
            name: None,
            root: SplitNode::Pane(terminal_pane("pane", "t7")),
        }],
    };
    for scene_core in ["core-mac", "core-box"] {
        let projection = WorkbenchProjection::new();
        projection.upsert_computer(ComputerMetadataInput {
            environment_id: String::from("env-1").parse().unwrap(),
            is_self: true,
            online: true,
            ..ComputerMetadataInput::new(("env-1").parse().unwrap())
        });
        projection.set_active_scene(
            &"env-1".parse().unwrap(),
            empty_layout_scene(scene_core, vec![space()]),
        );
        projection.set_directory(
            &"env-1".parse().unwrap(),
            EnvironmentDirectoryInfo {
                environment_id: String::from("env-1").parse().unwrap(),
                name: String::from("Mac"),
                freshness: DirectoryFreshnessKind::Fresh,
                core_status: None,
                cores: vec![core("core-mac", "Mac"), core("core-box", "Box")],
            },
        );
        assert_eq!(
            projection
                .pane_chrome(&"pane".parse().unwrap())
                .core_id
                .as_ref()
                .unwrap()
                .as_str(),
            scene_core
        );
        // The palette closes and renames by pane, so only that core's terminal may name it.
        let placed: Vec<_> = projection
            .palette_index()
            .terminals
            .into_iter()
            .map(|terminal| (terminal.core_id, terminal.pane_id, terminal.space_id))
            .collect();
        for (core_id, pane_id, space_id) in placed {
            let here = core_id.as_str() == scene_core;
            assert_eq!(pane_id.as_ref().map(AsRef::as_ref), here.then_some("pane"));
            assert_eq!(space_id.as_ref().map(AsRef::as_ref), here.then_some("sp-1"));
        }
    }
}

fn approval(
    environment_id: &str,
    id: &str,
    state: OperationApprovalStateKind,
) -> OperationApprovalInfo {
    OperationApprovalInfo {
        id: id.parse().unwrap(),
        origin: String::from("MacBook Pro"),
        agent: String::from("claude-code"),
        environment_id: Some(environment_id.parse().unwrap()),
        core_id: Some(String::from("core").parse().unwrap()),
        terminal_id: Some(String::from("t1").parse().unwrap()),
        action: String::from("Delete workspace"),
        target: String::from("payments"),
        created_at: 1_000,
        expires_at: 121_000,
        state,
        decided_by: None,
        explainer: None,
    }
}

#[test]
fn only_pending_approvals_need_you_also_without_agents() {
    let projection = local_projection();
    projection.set_inbox_snapshot(
        &"env-local".parse().unwrap(),
        InboxSnapshotInfo {
            approvals: vec![
                approval("env-local", "waits", OperationApprovalStateKind::Pending),
                approval("env-local", "runs", OperationApprovalStateKind::Executing),
                approval("env-local", "yes", OperationApprovalStateKind::Approved),
                approval("env-local", "no", OperationApprovalStateKind::Declined),
                approval("env-local", "late", OperationApprovalStateKind::Expired),
                approval("env-local", "gone", OperationApprovalStateKind::Unavailable),
                approval(
                    "env-local",
                    "unknown",
                    OperationApprovalStateKind::OutcomeUnknown,
                ),
            ],
            ..fallback_snapshot("env-local", "t-shell")
        },
    );
    let inbox = projection.sidebar_inbox();
    assert_eq!(inbox.needs_you_count, 1);
    assert_eq!(inbox.approvals.len(), 7);

    // Two requests of one agent are one row; one from outside a terminal is another.
    let second = approval("env-local", "second", OperationApprovalStateKind::Pending);
    let outside = OperationApprovalInfo {
        terminal_id: None,
        ..approval("env-local", "outside", OperationApprovalStateKind::Pending)
    };
    projection.set_inbox_snapshot(
        &"env-local".parse().unwrap(),
        InboxSnapshotInfo {
            approvals: vec![
                approval("env-local", "waits", OperationApprovalStateKind::Pending),
                second,
                outside,
            ],
            ..fallback_snapshot("env-local", "t-shell")
        },
    );
    assert_eq!(projection.sidebar_inbox().needs_you_count, 2);

    // Decided on another client.
    projection.set_inbox_snapshot(
        &"env-local".parse().unwrap(),
        InboxSnapshotInfo {
            approvals: vec![approval(
                "env-local",
                "waits",
                OperationApprovalStateKind::Declined,
            )],
            ..fallback_snapshot("env-local", "t-shell")
        },
    );
    assert_eq!(projection.sidebar_inbox().needs_you_count, 0);
}

#[test]
fn a_request_expires_without_its_host_but_a_connected_computer_keeps_its_own_clock() {
    let projection = local_projection();
    projection.upsert_computer(online_computer("env-remote", "vps-tokyo", false));
    for environment_id in ["env-local", "env-remote"] {
        projection.set_inbox_snapshot(
            &environment_id.parse().unwrap(),
            InboxSnapshotInfo {
                approvals: vec![approval(
                    environment_id,
                    environment_id,
                    OperationApprovalStateKind::Pending,
                )],
                ..agent_snapshot(Vec::new())
            },
        );
    }
    let waiting = |now_ms| {
        projection.flush_coalesced(now_ms);
        let inbox = projection.sidebar_inbox();
        let pending: Vec<String> = inbox
            .approvals
            .into_iter()
            .filter(|one| one.state == "pending")
            .map(|one| one.id.into_inner())
            .collect();
        assert_eq!(inbox.needs_you_count as usize, pending.len());
        pending
    };
    assert_eq!(waiting(120_999), ["env-local", "env-remote"]);
    assert_eq!(waiting(121_000), ["env-remote"]);

    projection.set_computer_offline(
        &"env-remote".parse().unwrap(),
        ComputerOfflineState::default(),
    );
    assert_eq!(waiting(121_001), Vec::<String>::new());
}

#[test]
fn mute_stops_pushes_only_and_an_offline_computer_does_not_wait() {
    let projection = local_projection();
    projection.upsert_computer(online_computer("env-remote", "vps-tokyo", false));
    let ask = |environment_id, terminal_id| {
        make_inbox_entry(
            environment_id,
            "core",
            terminal_id,
            "Needs you",
            "Needs you",
            "ask",
            100,
        )
    };
    let mut muted = ask("env-local", "t1");
    muted.mark.muted = true;
    projection.set_inbox_snapshot(&"env-local".parse().unwrap(), agent_snapshot(vec![muted]));
    projection.set_inbox_snapshot(
        &"env-remote".parse().unwrap(),
        agent_snapshot(vec![ask("env-remote", "t2")]),
    );
    assert_eq!(projection.sidebar_inbox().needs_you_count, 2);

    projection.set_computer_offline(
        &"env-remote".parse().unwrap(),
        ComputerOfflineState::default(),
    );
    assert_eq!(projection.sidebar_inbox().needs_you_count, 1);
}

#[tokio::test]
async fn an_inbox_stream_that_opens_again_ends_the_offline_state_of_its_loss() {
    let projection = WorkbenchProjection::new();
    let online = ComputerMetadataInput {
        environment_id: String::from("env-self").parse().unwrap(),
        name: String::from("Mac"),
        is_self: true,
        status: String::from("online"),
        online: true,
        service_online: false,
        last_seen_at_ms: None,
        latency_ms: None,
        status_message: String::from("Online"),
        can_create: true,
        can_remove: false,
    };
    projection.upsert_computer(online);
    let before = projection.sidebar_spaces();

    // The channel drops twice before the Host daemon answers again.
    for _ in 0..2 {
        let mut lost = FakeInboxStream {
            events: VecDeque::from([Err(EnvironmentClientError::Channel(ChannelError::Lost(
                String::from("gone"),
            )))]),
        };
        let ended = projection
            .ingest_inbox_stream(&"env-self".parse().unwrap(), &mut lost)
            .await;
        assert!(ended.is_err());
        assert_eq!(projection.sidebar_spaces().computers[0].status, "offline");
    }

    let mut reopened = FakeInboxStream {
        events: VecDeque::from([Ok(Some(InboxStreamEvent::Snapshot {
            cursor: None,
            snapshot: Box::default(),
        }))]),
    };
    projection
        .ingest_inbox_stream(&"env-self".parse().unwrap(), &mut reopened)
        .await
        .expect("the reopened stream ends cleanly");
    assert_eq!(projection.sidebar_spaces().computers, before.computers);
}

#[test]
fn panes_of_the_space_left_behind_are_neither_seen_nor_focused() {
    let projection = WorkbenchProjection::new();
    let env = "env-1".parse().unwrap();
    let space = |id: &str, pane: &str, terminal: &str| SpaceModel {
        id: id.parse().unwrap(),
        name: None,
        folder: None,
        tabs: vec![tab(
            &format!("tab-{id}"),
            None,
            vec![terminal_pane(pane, terminal)],
        )],
    };
    let mut scene = empty_layout_scene(
        "core-1",
        vec![
            space("sp-1", "pane-1", "term-1"),
            space("sp-2", "pane-2", "term-2"),
        ],
    );
    scene.visible_pane_ids = vec!["pane-1".parse().unwrap()];
    projection.set_active_scene(&env, scene.clone());
    let shown = |pane: &str| {
        let chrome = projection.pane_chrome(&pane.parse().unwrap());
        (chrome.visible, chrome.focused)
    };
    assert_eq!(shown("pane-1"), (true, true));

    scene.active_space_id = Some("sp-2".parse().unwrap());
    scene.active_tab_id = Some("tab-sp-2".parse().unwrap());
    scene.focused_pane_id = Some("pane-2".parse().unwrap());
    scene.visible_pane_ids = vec!["pane-2".parse().unwrap()];
    projection.set_active_scene(&env, scene);
    assert_eq!(shown("pane-1"), (false, false));
    assert_eq!(shown("pane-2"), (true, true));
    let left = projection.pane_chrome(&"pane-1".parse().unwrap());
    assert_eq!(left.terminal_id, Some("term-1".parse().unwrap()));
}
