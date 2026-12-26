use super::*;

fn mk_machine(id: &str, name: &str, state: &MachineState) -> MachineView {
    serde_json::from_value(serde_json::json!({
        "id": id,
        "name": name,
        "target": format!("ssh://{name}"),
        "host": format!("{name}.local"),
        "version": "1.0.0",
        "state": state.as_str(),
    }))
    .expect("machine view")
}

fn mk_proj_term(address: &str, name: &str) -> ProjectedTerminal {
    ProjectedTerminal {
        shell_completion: None,
        terminal_id: address.parse().unwrap(),
        name: Some(name.to_owned()),
        title: name.to_owned(),
        state: TerminalLifecycle::Live,
        cwd: Some("/srv".to_owned()),
        exit_code: None,
        finished_at_ms: None,
        program: None,
        chat_hook: false,
        scratch: None,
    }
}

#[test]
fn machine_disconnect_preserves_stale_terminals_and_recovery_increments_only_recovered_generation()
{
    let mut host = HostProjectionState {
        core_id: "host-1".parse().unwrap(),
        core_name: "host".to_owned(),
        ..HostProjectionState::new("host".parse().unwrap(), String::new())
    };

    let mut terms = HashMap::from([
        ("alpha".to_owned(), vec![mk_proj_term("t1", "alpha-shell")]),
        ("beta".to_owned(), vec![mk_proj_term("t1", "beta-shell")]),
    ]);
    reconcile_host_machines(
        &mut host,
        &[
            mk_machine("machine-a", "alpha", &MachineState::Connected),
            mk_machine("machine-b", "beta", &MachineState::Connected),
        ],
        &mut terms,
        1_000,
    );
    assert_eq!(host.tracked_machines["machine-a"].generation, 1);
    assert_eq!(host.tracked_machines["machine-b"].generation, 1);

    // Drop alpha: alpha becomes unreachable + stale, keeps t1; beta unaffected.
    let mut terms_drop =
        HashMap::from([("beta".to_owned(), vec![mk_proj_term("t1", "beta-shell")])]);
    reconcile_host_machines(
        &mut host,
        &[
            mk_machine("machine-a", "alpha", &MachineState::Unreachable),
            mk_machine("machine-b", "beta", &MachineState::Connected),
        ],
        &mut terms_drop,
        2_000,
    );
    assert_eq!(
        host.tracked_machines["machine-a"].state,
        MachineTargetConnectionState::Unreachable
    );
    assert_eq!(
        host.tracked_machines["machine-a"].freshness,
        DirectoryFreshness::Stale
    );
    assert_eq!(host.machine_terminals["machine-a"].len(), 1);
    assert_eq!(
        host.machine_terminals["machine-a"][0].terminal_id.as_str(),
        "t1"
    );
    assert_eq!(host.tracked_machines["machine-b"].generation, 1);

    // Recover alpha with an additional terminal t2: alpha generation increments to 2, beta stays 1.
    let mut terms_back = HashMap::from([
        (
            "alpha".to_owned(),
            vec![
                mk_proj_term("t1", "alpha-shell"),
                mk_proj_term("t2", "alpha-extra"),
            ],
        ),
        ("beta".to_owned(), vec![mk_proj_term("t1", "beta-shell")]),
    ]);
    reconcile_host_machines(
        &mut host,
        &[
            mk_machine("machine-a", "alpha", &MachineState::Connected),
            mk_machine("machine-b", "beta", &MachineState::Connected),
        ],
        &mut terms_back,
        3_000,
    );
    assert_eq!(host.tracked_machines["machine-a"].generation, 2);
    assert_eq!(host.tracked_machines["machine-b"].generation, 1);
    assert_eq!(host.machine_terminals["machine-a"].len(), 2);
}

#[test]
fn machine_identity_mismatch_locks_target_and_blocks_impostor_core() {
    let mut host = HostProjectionState {
        core_id: "host-1".parse().unwrap(),
        core_name: "host".to_owned(),
        ..HostProjectionState::new("host".parse().unwrap(), String::new())
    };

    let mut terms = HashMap::from([
        ("alpha".to_owned(), vec![mk_proj_term("t1", "alpha-shell")]),
        ("beta".to_owned(), vec![mk_proj_term("t1", "beta-shell")]),
    ]);
    reconcile_host_machines(
        &mut host,
        &[
            mk_machine("machine-a", "alpha", &MachineState::Connected),
            mk_machine("machine-b", "beta", &MachineState::Connected),
        ],
        &mut terms,
        1_000,
    );

    // Same name "alpha" returns a different permanent ID "machine-a-new".
    let mut impostor_terms = HashMap::from([
        (
            "alpha".to_owned(),
            vec![
                mk_proj_term("t1", "hijacked-shell"),
                mk_proj_term("t9", "new-core-only"),
            ],
        ),
        ("beta".to_owned(), vec![mk_proj_term("t1", "beta-shell")]),
    ]);
    reconcile_host_machines(
        &mut host,
        &[
            mk_machine("machine-a-new", "alpha", &MachineState::Connected),
            mk_machine("machine-b", "beta", &MachineState::Connected),
        ],
        &mut impostor_terms,
        2_000,
    );

    let alpha = &host.tracked_machines["machine-a"];
    assert_eq!(alpha.state, MachineTargetConnectionState::IdentityMismatch);
    assert_eq!(alpha.freshness, DirectoryFreshness::Stale);
    assert_eq!(
        alpha.expected_id.as_ref().map(CoreId::as_str),
        Some("machine-a")
    );
    assert_eq!(
        alpha.actual_id.as_ref().map(CoreId::as_str),
        Some("machine-a-new")
    );
    assert!(!host.tracked_machines.contains_key("machine-a-new"));
    assert!(host.blocked_names.contains("alpha"));
    assert_eq!(host.machine_terminals["machine-a"].len(), 1);
    assert_eq!(
        host.machine_terminals["machine-a"][0].name.as_deref(),
        Some("alpha-shell")
    );
    assert_eq!(
        host.tracked_machines["machine-b"].state,
        MachineTargetConnectionState::Connected
    );
}
