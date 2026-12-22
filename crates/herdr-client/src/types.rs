//! Generated OpenRPC 1.3.2 types for `herdr-core` and pinned `herdr-app` contracts.

#[expect(
    clippy::struct_excessive_bools,
    reason = "generated from the pinned herdr-core OpenRPC schema; the JSON wire shape is the contract (P4)"
)]
pub mod openrpc {
    include!(concat!(env!("OUT_DIR"), "/openrpc_generated.rs"));
}

pub mod herdr_app {
    include!(concat!(env!("OUT_DIR"), "/herdr_app_generated.rs"));
}

pub use openrpc::*;

#[cfg(test)]
mod tests {
    use super::herdr_app;
    use super::openrpc::*;
    use serde_json::json;

    #[test]
    fn generated_types_accept_unknown_enum_variants_and_unknown_fields() {
        let terminal_json = json!({
            "address": "t99",
            "labels": { "herdr.pinned": "1" },
            "argv": ["claude"],
            "cwd": "/tmp/demo",
            "state": "hibernating",
            "created_ms": 1_700_000_000_000_u64,
            "screen": "reconstructed_v2",
            "cols": 120,
            "rows": 40,
            "status": {
                "state": "planning_v3",
                "kind": "biometric",
                "msg": "Waiting for approval",
                "app": "claude-code",
                "x_future_status_meta": { "nested": [1, 2, 3] }
            },
            "x_future_terminal_flag": true
        });

        let terminal: Terminal = serde_json::from_value(terminal_json).expect("decode terminal");
        assert_eq!(terminal.address, "t99");
        assert_eq!(
            terminal.state,
            TerminalState::Unknown("hibernating".to_owned())
        );
        assert_eq!(
            terminal.screen,
            ScreenExactness::Unknown("reconstructed_v2".to_owned())
        );
        let status = terminal.status.expect("status");
        assert_eq!(
            status.state,
            AgentStatusState::Unknown("planning_v3".to_owned())
        );
        assert_eq!(
            status.kind,
            Some(BlockedKind::Unknown("biometric".to_owned()))
        );
        // Round-tripping an unknown enum variant preserves the exact wire string.
        assert_eq!(
            serde_json::to_value(&status.state).unwrap(),
            json!("planning_v3")
        );
    }

    #[test]
    fn openrpc_enums_and_error_kinds_have_unknown_catch_all() {
        let children: Children = serde_json::from_value(json!("first_only")).unwrap();
        assert_eq!(children, Children::Unknown("first_only".to_owned()));
        assert_eq!(children.as_str(), "first_only");

        let idle_or_working: IdleOrWorking = serde_json::from_value(json!("paused")).unwrap();
        assert_eq!(idle_or_working, IdleOrWorking::Unknown("paused".to_owned()));

        let err_kind: CoreErrorKind = serde_json::from_value(json!("rate_limited")).unwrap();
        assert_eq!(err_kind, CoreErrorKind::Unknown("rate_limited".to_owned()));
        assert_eq!(CoreErrorKind::from("conflict"), CoreErrorKind::Conflict);

        let interrupt: InterruptResult = serde_json::from_value(json!({
            "key": "ctrl+c",
            "outcome": "deferred_to_agent",
            "extra_metric": 42
        }))
        .unwrap();
        assert_eq!(
            interrupt.outcome,
            InterruptOutcome::Unknown("deferred_to_agent".to_owned())
        );

        let machine: MachineView = serde_json::from_value(json!({
            "name": "box",
            "target": "ssh://box",
            "id": "m1",
            "host": "box.local",
            "version": "0.2.0",
            "state": "migrating",
            "new_field": "ok"
        }))
        .unwrap();
        assert_eq!(machine.state, MachineState::Unknown("migrating".to_owned()));
    }

    #[test]
    fn pinned_herdr_app_contracts_are_generated_from_lock() {
        assert_eq!(LOCKED_HERDR_CORE_VERSION, "0.1.23");
        assert_eq!(
            herdr_app::LOCKED_HERDR_APP_COMMIT,
            "be056017fb72d48012b5c2074abab6e370cf9686"
        );
        assert!(herdr_app::BUILT_IN_PROGRAMS.len() >= 100);
        assert!(herdr_app::BUILT_IN_SHELLS.contains(&"zsh"));
        assert!(herdr_app::BUILT_IN_INTERPRETERS.contains(&"node"));
        assert_eq!(herdr_app::TAB_DEFAULT_LABEL, "Terminal");
        assert_eq!(herdr_app::TAB_ZOOM_SUFFIX, " Z");
    }
}
