//! The crate layer DAG (ADR-0107 section 1).

use crate::support::{Fixture, dependencies};
use xtask::Rule;

const RULES: &[Rule] = &[Rule::CrateLayers];

/// A workspace whose crates depend on each other as `(crate, dependencies)` lists.
fn graph(name: &str, crates: &[(&str, &[&str])]) -> Fixture {
    let fixture = Fixture::new(name);
    let lines: Vec<String> = crates
        .iter()
        // The base fixture already declares `sigo-types`.
        .filter(|(name, _)| *name != "sigo-types")
        .map(|(name, _)| format!("{name} = {{ version = \"0.1.0\", path = \"crates/{name}\" }}"))
        .collect();
    fixture.workspace_dependencies(&format!("{}\n", lines.join("\n")));
    for (name, deps) in crates {
        let tables = if deps.is_empty() {
            String::new()
        } else {
            dependencies(deps)
        };
        fixture.member(name, &tables);
    }
    fixture
}

#[test]
fn downward_and_allowlisted_same_layer_edges_pass() {
    let fixture = graph(
        "layers-pass",
        &[
            ("sigo-platform", &["sigo-types"]),
            ("sigo-channel", &["sigo-types"]),
            ("sigo-rpc", &["sigo-channel"]),
            ("sigo-protocol", &["sigo-rpc"]),
            (
                "sigo-daemon-client",
                &["sigo-protocol", "sigo-service-client"],
            ),
            ("sigo-service-client", &[]),
            ("sigo-inbox", &["sigo-daemon-client"]),
            ("sigo-access", &["sigo-protocol"]),
            ("sigo-git", &[]),
            ("sigo-explainer-capture", &["sigo-git"]),
            ("sigo-host-state", &["sigo-types", "sigo-platform"]),
            ("sigo-os-service", &["sigo-host-state"]),
            ("sigo-updater", &["sigo-os-service"]),
            ("sigo-cli", &["sigo-updater"]),
            ("sigo-shell-client", &["sigo-host-state"]),
            ("sigo-notifications", &["sigo-inbox"]),
            (
                "sigo-explainers",
                &["sigo-access", "sigo-explainer-capture"],
            ),
            ("sigo-live-preview", &["sigo-access"]),
            ("sigo-relay-host", &["sigo-access"]),
            (
                "sigo-runtime-supervisor",
                &["sigo-live-preview", "sigo-relay-host"],
            ),
            ("sigo-environment", &["sigo-explainers", "sigo-relay-host"]),
            ("sigo-daemon", &["sigo-notifications", "sigo-environment"]),
            ("sigo", &["sigo-daemon"]),
        ],
    );
    assert_eq!(fixture.violations(RULES), Vec::<String>::new());
}

#[test]
fn an_upward_edge_fails_at_its_dependency_line() {
    let fixture = graph(
        "layers-upward",
        &[
            ("sigo-store", &["sigo-daemon-client"]),
            ("sigo-daemon-client", &[]),
        ],
    );
    assert_eq!(
        fixture.violations(RULES),
        [
            "crates/sigo-store/Cargo.toml:6: crate edge 'sigo-store -> sigo-daemon-client' goes from Layer 1 to Layer 2 (ADR-0107 section 1): depend only on lower layers; a same-layer edge needs an ADR decision and an entry in ALLOWED_SAME_LAYER_EDGES"
        ]
    );
}

#[test]
fn a_forbidden_edge_fails_even_when_it_points_down() {
    let fixture = graph(
        "layers-forbidden",
        &[
            ("sigo-daemon", &["sigo-terminal-client"]),
            ("sigo-terminal-client", &[]),
        ],
    );
    assert_eq!(
        fixture.violations(RULES),
        [
            "crates/sigo-daemon/Cargo.toml:6: forbidden crate edge 'sigo-daemon -> sigo-terminal-client' (ADR-0107 section 1): remove the dependency and move the shared code into a lower-layer crate both may use"
        ]
    );
}

#[test]
fn disallowed_edges_are_reported() {
    for (from, to) in [
        ("sigo-types", "sigo-store"),
        ("sigo-store", "sigo-channel"),
        ("sigo-protocol", "sigo-daemon-client"),
        ("sigo-inbox", "sigo-notifications"),
        ("sigo-access", "sigo-daemon"),
        ("sigo-explainers", "sigo-environment"),
        ("sigo-relay-host", "sigo-environment"),
        ("sigo-explainers", "sigo-daemon"),
        ("sigo-explainers", "sigo-runtime-supervisor"),
        ("sigo-live-preview", "sigo-relay-host"),
        ("sigo-relay-host", "sigo-runtime-supervisor"),
        ("sigo-daemon", "sigo-runtime"),
        ("sigo-daemon", "sigo-bots"),
        ("sigo-attempts", "sigo-bots"),
        ("sigo-attempts", "sigo-model-access"),
        ("sigo-daemon", "sigo-updater"),
        ("sigo-peer-environment", "sigo-updater"),
        ("sigo-daemon", "sigo-os-service"),
        ("sigo-native", "sigo-updater"),
        ("sigo-host-state", "sigo-store"),
        ("sigo-web-bindings", "sigo-host-state"),
        ("sigo-terminal-client", "sigo-workbench"),
        ("sigo-cli", "sigo-daemon"),
        ("sigo-runtime", "sigo-cli"),
        ("sigo-runtime", "sigo-runtime-supervisor"),
        ("sigo-runtime-supervisor", "sigo-runtime"),
        ("sigo-cli", "sigo-vt"),
        ("sigo-terminal-client", "sigo-layout-client"),
        ("sigo-native", "sigo-protocol"),
        ("sigo-native", "sigo-daemon"),
    ] {
        let fixture = graph(&format!("layers-{from}-{to}"), &[(from, &[to]), (to, &[])]);
        let violations = fixture.violations(RULES);
        assert_eq!(violations.len(), 1, "{from} -> {to}: {violations:?}");
        assert!(
            violations
                .iter()
                .all(|v| v.contains(&format!("'{from} -> {to}'"))),
            "{violations:?}"
        );
    }
}

#[test]
fn a_crate_without_a_layer_fails() {
    let fixture = graph("layers-unclassified", &[("sigo-mystery", &[])]);
    assert_eq!(
        fixture.violations(RULES),
        [
            "crates/sigo-mystery/Cargo.toml:1: crate 'sigo-mystery' has no layer in the crate DAG: add it to CRATE_LAYERS in tooling/xtask/src/rules/layers.rs with its ADR-0107 section 1 layer"
        ]
    );
}

#[test]
fn xtask_stays_outside_the_dag() {
    let fixture = graph("layers-xtask", &[("sigo-daemon", &[])]);
    fixture
        .workspace_member("tooling/xtask")
        .write(
            "tooling/xtask/Cargo.toml",
            &crate::support::crate_manifest("xtask", &dependencies(&["sigo-daemon"])),
        )
        .write("tooling/xtask/src/main.rs", "fn main() {}\n");
    assert_eq!(fixture.violations(RULES), Vec::<String>::new());
}

#[test]
fn desktop_and_the_host_daemon_must_not_use_the_web_binding_crate() {
    let fixture = graph(
        "layers-web-bindings",
        &[
            ("sigo-web-bindings", &[]),
            ("sigo-native", &["sigo-web-bindings"]),
            ("sigo-daemon", &["sigo-web-bindings"]),
        ],
    );
    let violations = fixture.violations(RULES);
    assert_eq!(violations.len(), 2, "{violations:?}");
    for from in ["sigo-native", "sigo-daemon"] {
        let edge = format!("forbidden crate edge '{from} -> sigo-web-bindings'");
        assert!(
            violations.iter().any(|line| line.contains(&edge)),
            "{violations:?}"
        );
    }
}

#[test]
fn desktop_client_cannot_reach_sqlite_through_a_lower_layer() {
    let fixture = graph(
        "layers-client-store",
        &[
            ("sigo-environment-client", &["sigo-environment-store"]),
            ("sigo-environment-store", &["sigo-store"]),
            ("sigo-store", &[]),
        ],
    );
    let findings = fixture.violations(RULES);
    assert!(findings.iter().any(|finding| {
        finding.contains("sigo-environment-client -> sigo-environment-store -> sigo-store")
    }));
}

#[test]
fn owner_dependencies_reject_unapproved_downward_edges_only_in_production() {
    let fixture = graph(
        "layers-owner-dependencies",
        &[
            ("sigo-live-preview", &["sigo-inbox"]),
            ("sigo-inbox", &[]),
            ("sigo-logging", &["sigo-terminal-input"]),
            ("sigo-terminal-input", &[]),
            ("sigo-command-client", &["sigo-account-client"]),
            ("sigo-account-client", &[]),
        ],
    );
    let failures = fixture.violations(RULES);
    assert_eq!(failures.len(), 3, "{failures:?}");
    assert!(
        failures
            .iter()
            .all(|error| error.contains("forbidden production edge"))
    );
    fixture.member(
        "sigo-live-preview",
        "[dev-dependencies]\nsigo-inbox.workspace = true",
    );
    assert_eq!(fixture.violations(RULES).len(), 2);
}

#[test]
fn desktop_domain_cannot_reach_sqlite_through_the_supervisor() {
    let fixture = graph(
        "layers-supervisor-store",
        &[
            ("sigo-shell-client", &["sigo-desktop-supervisor"]),
            ("sigo-desktop-supervisor", &["sigo-store"]),
            ("sigo-store", &[]),
        ],
    );
    let failures = fixture.violations(RULES);
    assert!(
        failures
            .iter()
            .any(|error| error
                .contains("sigo-shell-client -> sigo-desktop-supervisor -> sigo-store"))
    );
}
