//! The crate layer DAG with its allowlisted and forbidden edges (ADR-0082 section 1, ADR-0087 section 3).

use std::collections::BTreeSet;

use crate::Violation;
use crate::metadata::{Member, Workspace};

/// Crates outside the layer DAG: repository tooling that no product crate may depend on.
const OUTSIDE_DAG: &[&str] = &["xtask"];

/// Every product crate and its layer.
const CRATE_LAYERS: &[(&str, u8)] = &[
    // Layer 0: foundation (ADR-0079).
    ("sigo-types", 0),
    ("sigo-platform", 0),
    // Terminal input rules without dependencies, below the VT crate that uses their key modifiers.
    ("sigo-terminal-input", 0),
    // Layer 1: transport, framing, storage, external clients, and the Desktop VT and renderer.
    ("herdr-client", 1),
    ("sigo-channel", 1),
    ("sigo-explainer-capture", 1),
    ("sigo-records", 1),
    ("sigo-release", 1),
    ("sigo-rpc", 1),
    ("sigo-service-client", 1),
    ("sigo-store", 1),
    ("sigo-terminal-renderer", 1),
    ("sigo-vt", 1),
    ("sigo-vt-sys", 1),
    // Layer 2: control-plane contract, shared host core and relay initiator, sans-IO machines.
    ("sigo-protocol", 2),
    ("sigo-host-core", 2),
    ("sigo-relay-initiator", 2),
    ("sigo-environment-machine", 2),
    ("sigo-terminal-machine", 2),
    ("sigo-layout-machine", 2),
    // Layer 3: bounded-context domain crates (Host daemon, Runtime and Desktop clients).
    ("sigo-access", 3),
    ("sigo-workspace-replica", 3),
    ("sigo-terminal-streams", 3),
    ("sigo-workbench", 3),
    ("sigo-files", 3),
    ("sigo-conversations", 3),
    ("sigo-inbox", 3),
    ("sigo-notifications", 3),
    ("sigo-peer-environment", 3),
    ("sigo-model-access", 3),
    ("sigo-connectors", 3),
    ("sigo-routines", 3),
    ("sigo-skills", 3),
    ("sigo-tasks", 3),
    ("sigo-bots", 3),
    ("sigo-account-client", 3),
    ("sigo-environment-client", 3),
    ("sigo-terminal-client", 3),
    ("sigo-layout-client", 3),
    ("sigo-chat-client", 3),
    ("sigo-shell-client", 3),
    // The Web workbench's binding crate (ADR-0098).
    ("sigo-web-bindings", 3),
    // Layer 4: process shells, the binary entrypoint and the Desktop composition root.
    ("sigo-daemon", 4),
    ("sigo-runtime", 4),
    ("sigo-cli", 4),
    ("sigo", 4),
    ("sigo-native", 4),
];

/// On-demand Runtime domain crates that `sigo-daemon` never depends on (ADR-0082 section 1).
const RUNTIME_DOMAIN_CRATES: &[&str] = &[
    "sigo-model-access",
    "sigo-connectors",
    "sigo-routines",
    "sigo-skills",
    "sigo-tasks",
    "sigo-bots",
];

/// The Desktop and Web client branch: VT, renderer, machines, clients, `sigo-native` and the Web
/// binding crate (ADR-0087 sections 3 and 10, ADR-0098).
const DESKTOP_BRANCH_CRATES: &[&str] = &[
    "sigo-vt-sys",
    "sigo-vt",
    "sigo-terminal-input",
    "sigo-terminal-renderer",
    "sigo-environment-machine",
    "sigo-terminal-machine",
    "sigo-layout-machine",
    "sigo-account-client",
    "sigo-environment-client",
    "sigo-terminal-client",
    "sigo-layout-client",
    "sigo-chat-client",
    "sigo-shell-client",
    "sigo-native",
    "sigo-web-bindings",
];

/// Host daemon, Runtime and CLI crates, which stay independent of the Desktop branch.
const DAEMON_BRANCH_CRATES: &[&str] = &[
    "sigo-host-core",
    "sigo-access",
    "sigo-workspace-replica",
    "sigo-terminal-streams",
    "sigo-workbench",
    "sigo-files",
    "sigo-conversations",
    "sigo-inbox",
    "sigo-notifications",
    "sigo-peer-environment",
    "sigo-model-access",
    "sigo-connectors",
    "sigo-routines",
    "sigo-skills",
    "sigo-tasks",
    "sigo-bots",
    "sigo-daemon",
    "sigo-runtime",
    "sigo-cli",
    "sigo",
];

/// Cross-process and cross-boundary edges forbidden on top of the layer order.
const FORBIDDEN_EDGES: &[(&str, &str)] = &[
    ("sigo-daemon", "sigo-runtime"),
    ("sigo-daemon", "sigo-cli"),
    ("sigo-daemon", "sigo"),
    ("sigo-runtime", "sigo-daemon"),
    ("sigo-runtime", "sigo-cli"),
    ("sigo-runtime", "sigo"),
    ("sigo-cli", "sigo-daemon"),
    ("sigo-cli", "sigo-runtime"),
    ("sigo-cli", "sigo"),
    ("sigo-native", "sigo-daemon"),
    ("sigo-native", "sigo-runtime"),
    ("sigo-native", "sigo-cli"),
    ("sigo-native", "sigo"),
    ("sigo-native", "sigo-protocol"),
    ("sigo-native", "sigo-web-bindings"),
];

/// Unidirectional same-layer edges that an ADR allows (ADR-0082 sections 1 and 5, ADR-0087 section 3,
/// ADR-0103).
const ALLOWED_SAME_LAYER_EDGES: &[(&str, &str)] = &[
    ("sigo-platform", "sigo-types"),
    ("sigo-rpc", "sigo-channel"),
    ("sigo-vt", "sigo-vt-sys"),
    ("sigo-host-core", "sigo-protocol"),
    ("sigo-relay-initiator", "sigo-protocol"),
    ("sigo-workbench", "sigo-terminal-streams"),
    ("sigo-notifications", "sigo-inbox"),
    ("sigo-bots", "sigo-model-access"),
    ("sigo-bots", "sigo-connectors"),
    ("sigo-bots", "sigo-routines"),
    ("sigo-bots", "sigo-skills"),
    ("sigo-bots", "sigo-tasks"),
    ("sigo-terminal-client", "sigo-environment-client"),
    ("sigo-layout-client", "sigo-environment-client"),
    ("sigo-chat-client", "sigo-environment-client"),
    ("sigo-shell-client", "sigo-account-client"),
    ("sigo-shell-client", "sigo-environment-client"),
    ("sigo-shell-client", "sigo-layout-client"),
    ("sigo", "sigo-cli"),
    ("sigo", "sigo-daemon"),
    ("sigo", "sigo-runtime"),
];

pub(crate) fn check(workspace: &Workspace) -> Vec<Violation> {
    workspace
        .members
        .iter()
        .filter(|member| !OUTSIDE_DAG.contains(&member.package.name.as_str()))
        .flat_map(|member| member_violations(workspace, member))
        .collect()
}

fn member_violations(workspace: &Workspace, member: &Member) -> Vec<Violation> {
    let from = member.package.name.as_str();
    let manifest = &member.manifest;
    let Some(from_layer) = layer(from) else {
        return vec![Violation::new(
            manifest.path.as_str(),
            1,
            format!(
                "crate '{from}' has no layer in the crate DAG: add it to CRATE_LAYERS in tooling/xtask/src/rules/layers.rs with its ADR-0082 section 1 layer"
            ),
        )];
    };
    // Every dependency kind counts; a renamed dependency is matched by its path.
    let targets: BTreeSet<&str> = member
        .package
        .dependencies
        .iter()
        .filter_map(|dependency| workspace.member_at(dependency.path.as_deref()?))
        .map(|target| target.package.name.as_str())
        .filter(|&to| to != from)
        .collect();
    targets
        .into_iter()
        .filter_map(|to| {
            let message = edge_violation(from, from_layer, to)?;
            Some(Violation::new(
                manifest.path.as_str(),
                manifest.dependency_line(to),
                message,
            ))
        })
        .collect()
}

fn edge_violation(from: &str, from_layer: u8, to: &str) -> Option<String> {
    if OUTSIDE_DAG.contains(&to) {
        return Some(format!(
            "crate '{from}' must not depend on repository tooling '{to}' (ADR-0097 section 4): remove the dependency"
        ));
    }
    // A crate without a layer is reported at its own manifest, not at each dependent.
    let to_layer = layer(to)?;
    if forbidden(from, to) {
        return Some(format!(
            "forbidden crate edge '{from} -> {to}' (ADR-0082 section 1, ADR-0087 section 3): remove the dependency and move the shared code into a lower-layer crate both may use"
        ));
    }
    let allowed = from_layer > to_layer
        || (from_layer == to_layer && ALLOWED_SAME_LAYER_EDGES.contains(&(from, to)));
    (!allowed).then(|| {
        format!(
            "crate edge '{from} -> {to}' goes from Layer {from_layer} to Layer {to_layer} (ADR-0082 section 1): depend only on lower layers; a same-layer edge needs an ADR decision and an entry in ALLOWED_SAME_LAYER_EDGES"
        )
    })
}

pub(crate) fn layer(name: &str) -> Option<u8> {
    CRATE_LAYERS
        .iter()
        .find(|(crate_name, _)| *crate_name == name)
        .map(|&(_, layer)| layer)
}

fn forbidden(from: &str, to: &str) -> bool {
    FORBIDDEN_EDGES.contains(&(from, to))
        || (from == "sigo-daemon" && RUNTIME_DOMAIN_CRATES.contains(&to))
        || (DAEMON_BRANCH_CRATES.contains(&from) && DESKTOP_BRANCH_CRATES.contains(&to))
}
