use super::*;
use sigo_layout_client::FilesRootTargetKind;

fn target_terminal() -> FilesRootTarget {
    FilesRootTarget {
        environment_id: "env-1".parse().unwrap(),
        core_id: "core-1".parse().unwrap(),
        space_id: "sp-1".parse().unwrap(),
        tab_id: Some("tab-1".parse().unwrap()),
        origin_pane_id: Some("main-pane".parse().unwrap()),
        kind: FilesRootTargetKind::Terminal {
            terminal_id: "term-1".parse().unwrap(),
        },
        source: "terminal".into(),
        root_path_hint: String::new(),
        name_hint: String::new(),
    }
}

fn connected_core() -> ScratchCore {
    let mut core = ScratchCore::default();
    core.apply_connectivity(
        "",
        Some(&EnvironmentId::from_static("env-1")),
        Some(&CoreId::from_static("core-1")),
        1,
        true,
        "connected",
        true,
    );
    core
}

fn info(terminal_id: &str, root: &str, name: &str) -> ScratchTerminalInfo {
    ScratchTerminalInfo {
        environment_id: "env-1".parse().unwrap(),
        core_id: "core-1".parse().unwrap(),
        terminal_id: terminal_id.parse().unwrap(),
        root: root.into(),
        name: name.into(),
    }
}

#[test]
fn cold_open_enters_opening_immediately_and_flushes_input_on_ready() {
    let mut core = connected_core();
    let target = target_terminal();
    let generation = core.start_open(
        Some(target.clone()),
        None,
        Some(FocusReturn::Pane {
            pane_id: "main-pane".parse().unwrap(),
        }),
        false,
    );
    let snap = core.snapshot();
    assert!(snap.open);
    assert_eq!(snap.phase, ScratchPhase::Opening);
    assert_eq!(snap.generation, generation);
    assert_eq!(snap.pending_input_bytes, 0);
    assert!(!snap.controls.paste_menu_enabled);
    core.queue_input("ls\r");
    core.queue_input("中文");
    assert!(core.snapshot().pending_input_bytes > 0);
    let pane = scratch_pane_id_for_root(
        &EnvironmentId::from_static("env-1"),
        &CoreId::from_static("core-1"),
        "/repo",
    );
    let complete = core.complete_open(
        generation,
        &info("term-new", "/repo", "repo"),
        &EnvironmentId::from_static("env-1"),
        &CoreId::from_static("core-1"),
        &target,
        pane.clone(),
        false,
    );
    let CompleteOpen::Applied { flush, .. } = complete else {
        panic!("expected applied");
    };
    assert_eq!(flush, vec!["ls\r".to_owned(), "中文".to_owned()]);
    let snap = core.snapshot();
    assert_eq!(snap.phase, ScratchPhase::Ready);
    assert_eq!(snap.pane_id, pane);
    assert_eq!(snap.terminal_id.as_ref().unwrap().as_str(), "term-new");
    assert_eq!(snap.root, "/repo");
    assert_eq!(snap.heading, "Scratch · repo");
    assert_eq!(snap.focus_target, "scratch-input");
    assert_eq!(snap.pending_input_bytes, 0);
    assert!(snap.controls.paste_menu_enabled);
}

#[test]
fn hide_and_root_switch_invalidate_stale_results() {
    let mut core = connected_core();
    let target = target_terminal();
    let generation = core.start_open(Some(target.clone()), None, None, false);
    let hid = core.hide();
    assert!(hid.generation > generation);
    let stale = core.complete_open(
        generation,
        &info("term-new", "/repo", "repo"),
        &EnvironmentId::from_static("env-1"),
        &CoreId::from_static("core-1"),
        &target,
        "pane-a".parse().unwrap(),
        false,
    );
    assert!(matches!(stale, CompleteOpen::Stale));
    let snap = core.snapshot();
    assert!(!snap.open);
    assert_eq!(snap.phase, ScratchPhase::Hidden);
    assert!(!core.fail_open(generation, "late failure".into(), "retry".into()));
    assert_eq!(core.snapshot().phase, ScratchPhase::Hidden);
}

#[test]
fn rapid_toggles_leave_sheet_hidden_or_open_by_last_intent() {
    let mut core = connected_core();
    let target = target_terminal();
    let g1 = core.start_open(Some(target.clone()), None, None, false);
    core.hide();
    let g2 = core.start_open(Some(target.clone()), None, None, false);
    assert!(g2 > g1);
    assert!(matches!(
        core.complete_open(
            g1,
            &info("term-old", "/repo", "repo"),
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            &target,
            "pane-old".parse().unwrap(),
            false
        ),
        CompleteOpen::Stale
    ));
    assert!(matches!(
        core.complete_open(
            g2,
            &info("term-new", "/repo", "repo"),
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            &target,
            "pane-new".parse().unwrap(),
            false
        ),
        CompleteOpen::Applied { .. }
    ));
    assert_eq!(
        core.snapshot().terminal_id.as_ref().unwrap().as_str(),
        "term-new"
    );
}

#[test]
fn warm_reopen_reuses_cached_session_without_opening() {
    let mut core = connected_core();
    let target = target_terminal();
    let generation = core.start_open(Some(target.clone()), None, None, false);
    let pane = scratch_pane_id_for_root(
        &EnvironmentId::from_static("env-1"),
        &CoreId::from_static("core-1"),
        "/repo",
    );
    let _ = core.complete_open(
        generation,
        &info("term-1", "/repo", "repo"),
        &EnvironmentId::from_static("env-1"),
        &CoreId::from_static("core-1"),
        &target,
        pane.clone(),
        false,
    );
    let _ = core.hide();
    let cached = core.find_session_for_target(&target).expect("cached");
    let generation = core.start_open(Some(target.clone()), Some(cached), None, false);
    assert!(generation > 0);
    assert_eq!(
        core.find_session_for_target(&target).map(|s| s.pane_id),
        Some(pane)
    );
    let snap = core.snapshot();
    assert_eq!(snap.phase, ScratchPhase::Ready);
    assert_eq!(snap.terminal_id.as_ref().unwrap().as_str(), "term-1");
    assert!(snap.open);
}

#[test]
fn opening_gates_paste_and_errors_disable_paste() {
    let mut core = connected_core();
    let target = target_terminal();
    let generation = core.start_open(Some(target.clone()), None, None, false);
    assert_eq!(core.snapshot().focus_target, "scratch-input");
    assert!(!core.snapshot().controls.paste_menu_enabled);
    assert!(!core.snapshot().controls.search_command_enabled);
    assert!(core.fail_open(generation, "failed".into(), "retry".into()));
    let snap = core.snapshot();
    assert_eq!(snap.phase, ScratchPhase::Error);
    assert_eq!(snap.error, "failed");
    assert_eq!(snap.recovery_action, "retry");
    assert!(!snap.controls.paste_menu_enabled);
    // Header focus is always disabled for paste after ready.
    let _ = core.start_open(Some(target.clone()), None, None, false);
    let gen2 = core.snapshot().generation;
    let _ = core.complete_open(
        gen2,
        &info("term-1", "/repo", "repo"),
        &EnvironmentId::from_static("env-1"),
        &CoreId::from_static("core-1"),
        &target,
        "pane-1".parse().unwrap(),
        false,
    );
    core.apply_focus_target("scratch-header").unwrap();
    assert!(!core.snapshot().controls.paste_menu_enabled);
    assert!(!core.snapshot().controls.search_command_enabled);
}

#[test]
fn placement_failure_keeps_sheet_ready_and_session_alive() {
    let mut core = connected_core();
    let target = target_terminal();
    let generation = core.start_open(Some(target.clone()), None, None, false);
    let pane = scratch_pane_id_for_root(
        &EnvironmentId::from_static("env-1"),
        &CoreId::from_static("core-1"),
        "/repo",
    );
    let _ = core.complete_open(
        generation,
        &info("term-1", "/repo", "repo"),
        &EnvironmentId::from_static("env-1"),
        &CoreId::from_static("core-1"),
        &target,
        pane.clone(),
        false,
    );
    let Some((token, terminal_id, pane_id, _)) = core.begin_open_as_pane() else {
        panic!("placement begin");
    };
    assert_eq!(core.snapshot().placement, PlacementPhase::Placing);
    assert!(core.settle_open_as_pane_failure(token, "rejected".into()));
    let snap = core.snapshot();
    assert_eq!(snap.phase, ScratchPhase::Ready);
    assert!(snap.open);
    assert_eq!(snap.placement, PlacementPhase::Idle);
    assert_eq!(snap.error, "rejected");
    assert_eq!(snap.recovery_action, "retry_open_as_pane");
    assert!(snap.availability.has_live_session);
    assert_eq!(snap.pane_id, pane);
    let Some((token2, _, _, _)) = core.begin_open_as_pane() else {
        panic!("retry placement begin");
    };
    assert!(core.settle_open_as_pane_success(token2, &terminal_id, &pane_id));
    let snap = core.snapshot();
    assert_eq!(snap.phase, ScratchPhase::Hidden);
    assert!(!snap.open);
    assert!(core.find_session_for_target(&target).is_none());
    assert!(!snap.availability.has_live_session);
}

#[test]
fn scratch_that_another_device_placed_is_forgotten() {
    use sigo_environment_client::{ProjectedTerminalProgramInfo, ProjectedTerminalScratchInfo};
    let mut core = connected_core();
    let target = target_terminal();
    let generation = core.start_open(Some(target.clone()), None, None, false);
    let pane = scratch_pane_id_for_root(
        &EnvironmentId::from_static("env-1"),
        &CoreId::from_static("core-1"),
        "/repo",
    );
    let _ = core.complete_open(
        generation,
        &info("term-1", "/repo", "repo"),
        &EnvironmentId::from_static("env-1"),
        &CoreId::from_static("core-1"),
        &target,
        pane,
        false,
    );
    let scratch_live = ProjectedTerminalInfo {
        terminal_id: "term-1".parse().unwrap(),
        name: Some("repo".into()),
        title: "repo".into(),
        state: "live".into(),
        cwd: Some("/repo".into()),
        exit_code: None,
        finished_at_ms: None,
        program: Some(ProjectedTerminalProgramInfo {
            key: "zsh".into(),
            name: "zsh".into(),
            agent: false,
        }),
        chat_hook: false,
        scratch: Some(ProjectedTerminalScratchInfo {
            root: "/repo".into(),
            foreground_busy: Some(false),
        }),
        shell_completion: None,
    };
    let converted = ProjectedTerminalInfo {
        scratch: None,
        ..scratch_live
    };
    // The placement of this app settles by itself.
    let (token, _, _, _) = core.begin_open_as_pane().expect("scratch is ready");
    assert!(
        core.apply_terminal_event(
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            &converted
        )
        .is_none()
    );
    assert_eq!(core.snapshot().phase, ScratchPhase::Ready);
    assert!(core.settle_open_as_pane_failure(token, "lost".into()));

    let outcome = core
        .apply_terminal_event(
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            &converted,
        )
        .expect("the sheet has to go");
    assert!(outcome.was_open);
    assert!(outcome.terminal_live, "a pane's shell must not be removed");
    assert_eq!(outcome.terminal_id.as_str(), "term-1");
    let snap = core.snapshot();
    assert_eq!(snap.phase, ScratchPhase::Hidden);
    assert!(!snap.open);
    assert!(core.find_session_for_target(&target).is_none());
}

#[test]
fn shell_exit_hides_sheet_and_removes_session() {
    let mut core = connected_core();
    let target = target_terminal();
    let generation = core.start_open(
        Some(target.clone()),
        None,
        Some(FocusReturn::Pane {
            pane_id: "main-pane".parse().unwrap(),
        }),
        false,
    );
    let pane = scratch_pane_id_for_root(
        &EnvironmentId::from_static("env-1"),
        &CoreId::from_static("core-1"),
        "/repo",
    );
    let _ = core.complete_open(
        generation,
        &info("term-1", "/repo", "repo"),
        &EnvironmentId::from_static("env-1"),
        &CoreId::from_static("core-1"),
        &target,
        pane.clone(),
        false,
    );
    let outcome = core
        .handle_shell_gone(
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            "/repo",
            &TerminalId::from_static("term-1"),
        )
        .expect("exit outcome");
    assert!(outcome.was_open);
    assert_eq!(
        outcome.pane_to_unmount.as_ref().map(PaneId::as_str),
        Some(pane.as_str())
    );
    let snap = core.snapshot();
    assert_eq!(snap.phase, ScratchPhase::Hidden);
    assert!(!snap.open);
    assert!(snap.terminal_id.is_none());
    assert_eq!(snap.root, "");
    assert!(core.find_session_for_target(&target).is_none());
}

#[test]
fn core_loss_gates_input_and_recovery_advances_generation() {
    let mut core = connected_core();
    let target = target_terminal();
    let generation = core.start_open(Some(target.clone()), None, None, false);
    let pane = scratch_pane_id_for_root(
        &EnvironmentId::from_static("env-1"),
        &CoreId::from_static("core-1"),
        "/repo",
    );
    let _ = core.complete_open(
        generation,
        &info("term-1", "/repo", "repo"),
        &EnvironmentId::from_static("env-1"),
        &CoreId::from_static("core-1"),
        &target,
        pane.clone(),
        false,
    );
    core.queue_input("late");
    let lost = core.on_core_lost("core_lost");
    assert!(lost);
    let snap = core.snapshot();
    assert_eq!(snap.phase, ScratchPhase::CoreLost);
    assert!(snap.open);
    assert!(!snap.availability.can_open);
    assert_eq!(snap.disabled_reason, "core_lost");
    assert_eq!(snap.recovery_action, "reconnect");
    assert_eq!(snap.pending_input_bytes, 0);
    assert!(!snap.availability.has_live_session);
    assert_eq!(snap.terminal_id.as_ref().unwrap().as_str(), "term-1");
    assert_eq!(snap.pane_id, pane);
    core.apply_connectivity(
        "",
        Some(&EnvironmentId::from_static("env-1")),
        Some(&CoreId::from_static("core-1")),
        2,
        true,
        "connected",
        true,
    );
    let recovered = core.begin_recovery().expect("recovery");
    assert!(recovered.0 > snap.generation);
    assert_eq!(core.snapshot().phase, ScratchPhase::Opening);
}

#[test]
fn geometry_defaults_to_forty_percent_and_tracks_sheet_height() {
    let mut core = connected_core();
    core.set_stage_geometry(1440.0, 900.0);
    let snap = core.snapshot();
    assert!((snap.height_ratio - 0.4).abs() < f32::EPSILON);
    assert_eq!(snap.height_px, 360);
    assert_eq!(snap.sheet_height_px, 360);
    assert!(snap.cols >= 20);
    assert!(snap.rows >= 4);
    core.set_sheet_height(500.0);
    let snap = core.snapshot();
    assert_eq!(snap.height_px, 500);
    // Measured outer sheet size updates the PTY grid contract without clobbering the ratio.
    core.set_sheet_size(1168.0, 502.0);
    let snap = core.snapshot();
    assert_eq!(snap.sheet_width_px, 1168);
    assert_eq!(snap.sheet_height_px, 502);
    assert_eq!(snap.height_px, 500);
    assert!((snap.height_ratio - 500.0 / 900.0).abs() < 1e-4);
    core.set_zoomed(true);
    let snap = core.snapshot();
    assert!(snap.zoomed);
    assert_eq!(snap.sheet_height_px, 900);
    assert_eq!(snap.height_px, 500);
    core.set_zoomed(false);
    assert_eq!(core.snapshot().sheet_height_px, 500);
}

#[test]
fn cancel_needs_space_returns_original_web_focus_and_advances_generation() {
    let mut core = connected_core();
    core.refresh_root_available(None);
    let generation = core.begin_needs_space(Some(FocusReturn::Web {
        tab_id: Some("tab-1".parse().unwrap()),
        route: "/?workspaces=ws-1&task=task-1".into(),
    }));
    let snap = core.snapshot();
    assert_eq!(snap.phase, ScratchPhase::NeedsSpace);
    assert_eq!(snap.generation, generation);
    let restore = core.cancel_needs_space().expect("page focus restore");
    assert_eq!(
        restore,
        FocusReturn::Web {
            tab_id: Some("tab-1".parse().unwrap()),
            route: "/?workspaces=ws-1&task=task-1".into(),
        }
    );
    assert_eq!(core.snapshot().phase, ScratchPhase::Hidden);
    assert!(core.snapshot().generation > generation);
}

#[test]
fn open_as_pane_ignores_a_second_start_while_busy() {
    let mut core = connected_core();
    let target = target_terminal();
    let generation = core.start_open(Some(target.clone()), None, None, false);
    let pane = scratch_pane_id_for_root(
        &EnvironmentId::from_static("env-1"),
        &CoreId::from_static("core-1"),
        "/repo",
    );
    let _ = core.complete_open(
        generation,
        &info("term-1", "/repo", "repo"),
        &EnvironmentId::from_static("env-1"),
        &CoreId::from_static("core-1"),
        &target,
        pane,
        false,
    );
    assert!(core.begin_open_as_pane().is_some());
    assert!(core.begin_open_as_pane().is_none());
    assert_eq!(core.snapshot().placement, PlacementPhase::Placing);
}

#[test]
fn sheet_height_preference_roundtrips_and_ignores_corrupt_or_out_of_range_files() {
    let dir = std::env::temp_dir().join(format!("sigo-scratch-pref-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join(SCRATCH_SHEET_FILE);
    assert_eq!(load_sheet_height(&path), None);
    std::fs::write(&path, "{not json").unwrap();
    assert_eq!(load_sheet_height(&path), None);
    std::fs::write(&path, r#"{"version":7,"heightPx":480}"#).unwrap();
    assert_eq!(load_sheet_height(&path), None);
    std::fs::write(&path, r#"{"version":1,"heightPx":9000}"#).unwrap();
    assert_eq!(load_sheet_height(&path), None);
    save_sheet_height(&path, 480.0);
    assert_eq!(load_sheet_height(&path), Some(480.0));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn needs_space_and_placement_tokens_fail_closed() {
    let mut core = connected_core();
    core.refresh_root_available(None);
    core.begin_needs_space(None);
    let snap = core.snapshot();
    assert_eq!(snap.phase, ScratchPhase::NeedsSpace);
    assert!(!snap.open);
    assert_eq!(snap.phase, ScratchPhase::NeedsSpace);
    assert_eq!(snap.disabled_reason, "no_root");
    let restore = core.cancel_needs_space();
    assert!(restore.is_none());
    assert_eq!(core.snapshot().phase, ScratchPhase::Hidden);
    assert!(core.begin_open_as_pane().is_none());
    assert_eq!(core.placement, PlacementPhase::Idle);
}

#[test]
fn terminal_event_updates_busy_and_hides_on_shell_exit() {
    use sigo_environment_client::{ProjectedTerminalProgramInfo, ProjectedTerminalScratchInfo};
    let mut core = connected_core();
    let target = target_terminal();
    let generation = core.start_open(Some(target.clone()), None, None, false);
    let pane = scratch_pane_id_for_root(
        &EnvironmentId::from_static("env-1"),
        &CoreId::from_static("core-1"),
        "/repo",
    );
    let _ = core.complete_open(
        generation,
        &info("term-1", "/repo", "repo"),
        &EnvironmentId::from_static("env-1"),
        &CoreId::from_static("core-1"),
        &target,
        pane,
        false,
    );
    let live = ProjectedTerminalInfo {
        terminal_id: "term-1".parse().unwrap(),
        name: Some("repo".into()),
        title: "repo".into(),
        state: "live".into(),
        cwd: Some("/repo".into()),
        exit_code: None,
        finished_at_ms: None,
        program: Some(ProjectedTerminalProgramInfo {
            key: "zsh".into(),
            name: "zsh".into(),
            agent: false,
        }),
        chat_hook: false,
        scratch: Some(ProjectedTerminalScratchInfo {
            root: "/repo".into(),
            foreground_busy: Some(true),
        }),
        shell_completion: None,
    };
    assert!(
        core.apply_terminal_event(
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            &live
        )
        .is_none()
    );
    assert!(core.snapshot().availability.foreground_busy);
    let finished = ProjectedTerminalInfo {
        state: "finished".into(),
        ..live
    };
    let outcome = core
        .apply_terminal_event(
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            &finished,
        )
        .expect("exit outcome");
    assert!(outcome.was_open);
    let snap = core.snapshot();
    assert_eq!(snap.phase, ScratchPhase::Hidden);
    assert!(!snap.open);
    assert!(!snap.availability.foreground_busy);
    assert!(core.find_session_for_target(&target).is_none());
}

#[test]
fn stale_open_as_pane_token_cannot_close_newer_state() {
    let mut core = connected_core();
    let target = target_terminal();
    let generation = core.start_open(Some(target.clone()), None, None, false);
    let pane = scratch_pane_id_for_root(
        &EnvironmentId::from_static("env-1"),
        &CoreId::from_static("core-1"),
        "/repo",
    );
    let _ = core.complete_open(
        generation,
        &info("term-1", "/repo", "repo"),
        &EnvironmentId::from_static("env-1"),
        &CoreId::from_static("core-1"),
        &target,
        pane,
        false,
    );
    let Some((token, terminal_id, pane_id, _)) = core.begin_open_as_pane() else {
        panic!("placement begin");
    };
    let _ = core.hide();
    assert!(!core.settle_open_as_pane_success(token, &terminal_id, &pane_id));
    assert_eq!(core.snapshot().phase, ScratchPhase::Hidden);
    assert_eq!(core.snapshot().placement, PlacementPhase::Idle);
    core.open_as_pane_success_after_stale(&terminal_id, &pane_id);
    assert!(!core.snapshot().open);
}

#[test]
fn shell_exit_for_hidden_root_clears_cache_without_opening() {
    let mut core = connected_core();
    let target = target_terminal();
    let generation = core.start_open(Some(target.clone()), None, None, false);
    let pane = scratch_pane_id_for_root(
        &EnvironmentId::from_static("env-1"),
        &CoreId::from_static("core-1"),
        "/repo",
    );
    let _ = core.complete_open(
        generation,
        &info("term-1", "/repo", "repo"),
        &EnvironmentId::from_static("env-1"),
        &CoreId::from_static("core-1"),
        &target,
        pane,
        false,
    );
    let _ = core.hide();
    core.busy_roots.insert(
        (
            EnvironmentId::from_static("env-1"),
            CoreId::from_static("core-1"),
            "/repo".into(),
        ),
        true,
    );
    assert!(core.snapshot().availability.foreground_busy);
    core.shell_exit_state_for_test(
        &EnvironmentId::from_static("env-1"),
        &CoreId::from_static("core-1"),
        "/repo",
        &TerminalId::from_static("term-1"),
    );
    let snap = core.snapshot();
    assert_eq!(snap.phase, ScratchPhase::Hidden);
    assert!(!snap.availability.foreground_busy);
    assert!(core.find_session_for_target(&target).is_none());
}
#[test]
fn warm_reopen_by_canonical_root_hits_same_session_across_surfaces_without_host_summon() {
    let mut core = connected_core();
    let terminal_target = target_terminal();
    let generation = core.start_open(Some(terminal_target.clone()), None, None, false);
    let pane = scratch_pane_id_for_root(
        &EnvironmentId::from_static("env-1"),
        &CoreId::from_static("core-1"),
        "/repo",
    );
    let _ = core.complete_open(
        generation,
        &info("term-1", "/repo", "repo"),
        &EnvironmentId::from_static("env-1"),
        &CoreId::from_static("core-1"),
        &terminal_target,
        pane.clone(),
        false,
    );
    let _ = core.hide();
    assert_eq!(
        core.find_session_for_target(&terminal_target)
            .map(|session| session.terminal_id),
        Some(TerminalId::from_static("term-1"))
    );

    // Same canonical root opened from a File pane surface (only the root hint differs).
    let file_target = FilesRootTarget {
        kind: FilesRootTargetKind::File {
            path: String::from("/repo/src/main.ts"),
        },
        source: String::from("file"),
        root_path_hint: String::from("/repo"),
        ..target_terminal()
    };
    let cached = core
        .find_session_for_target(&file_target)
        .expect("file target reuses same-root session");
    assert_eq!(cached.pane_id, pane);
    let generation = core.start_open(Some(file_target.clone()), Some(cached), None, false);
    let snap = core.snapshot();
    // Ready from the cached session is the warm path: no opening phase and no Host summon.
    assert_eq!(snap.phase, ScratchPhase::Ready);
    assert_eq!(snap.generation, generation);
    assert_eq!(snap.terminal_id.as_ref().unwrap().as_str(), "term-1");
    assert_eq!(snap.pane_id, pane);
    assert_eq!(snap.root, "/repo");

    // The warm hit cached the new target-to-root mapping for subsequent exact lookups.
    let space_target = FilesRootTarget {
        kind: FilesRootTargetKind::Space {
            space_id: SpaceId::from_static("sp-1"),
        },
        source: String::from("space"),
        root_path_hint: String::from("/repo"),
        ..target_terminal()
    };
    assert_eq!(
        core.find_session_for_target(&space_target)
            .map(|session| session.terminal_id),
        Some(TerminalId::from_static("term-1"))
    );
    assert_eq!(
        core.find_session_for_target(&file_target)
            .map(|session| session.terminal_id),
        Some(TerminalId::from_static("term-1"))
    );
}

#[test]
fn terminal_cwd_cache_tracks_live_terminals_for_local_root_hints() {
    use sigo_environment_client::{ProjectedTerminalProgramInfo, ProjectedTerminalScratchInfo};
    let mut core = connected_core();
    let live = ProjectedTerminalInfo {
        terminal_id: "term-2".parse().unwrap(),
        name: Some("repo".into()),
        title: "repo".into(),
        state: "live".into(),
        cwd: Some("/repo/src".into()),
        exit_code: None,
        finished_at_ms: None,
        program: Some(ProjectedTerminalProgramInfo {
            key: "zsh".into(),
            name: "zsh".into(),
            agent: false,
        }),
        chat_hook: false,
        scratch: Some(ProjectedTerminalScratchInfo {
            root: "/repo".into(),
            foreground_busy: Some(false),
        }),
        shell_completion: None,
    };
    assert!(
        core.apply_terminal_event(
            &EnvironmentId::from_static("env-1"),
            &CoreId::from_static("core-1"),
            &live
        )
        .is_none()
    );
    assert_eq!(
        core.terminal_cwds.get(&(
            EnvironmentId::from_static("env-1"),
            CoreId::from_static("core-1"),
            "term-2".parse().unwrap()
        )),
        Some(&String::from("/repo/src"))
    );
    let finished = ProjectedTerminalInfo {
        state: "finished".into(),
        ..live
    };
    let _ = core.apply_terminal_event(
        &EnvironmentId::from_static("env-1"),
        &CoreId::from_static("core-1"),
        &finished,
    );
    assert!(!core.terminal_cwds.contains_key(&(
        EnvironmentId::from_static("env-1"),
        CoreId::from_static("core-1"),
        "term-2".parse().unwrap()
    )));
}
