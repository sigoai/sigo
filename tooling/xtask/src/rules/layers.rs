//! The crate layer DAG with its allowlisted and forbidden edges (ADR-0107 section 1).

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
    // Read by the Runtime and, while no Runtime runs, by the Host daemon (ADR-0118).
    ("sigo-coding-plans", 1),
    ("sigo-explainer-capture", 1),
    ("sigo-git", 1),
    ("sigo-host-state", 1),
    ("sigo-logging", 1),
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
    ("sigo-daemon-client", 2),
    ("sigo-environment-store", 2),
    ("sigo-os-service", 2),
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
    ("sigo-chat-apps", 3),
    ("sigo-connectors", 3),
    ("sigo-routines", 3),
    ("sigo-skills", 3),
    ("sigo-tasks", 3),
    ("sigo-attempts", 3),
    ("sigo-updater", 3),
    ("sigo-account-client", 3),
    ("sigo-environment-client", 3),
    ("sigo-terminal-client", 3),
    ("sigo-layout-client", 3),
    ("sigo-chat-client", 3),
    ("sigo-bots", 4),
    ("sigo-command-client", 4),
    ("sigo-desktop-supervisor", 4),
    ("sigo-desktop-updater", 4),
    ("sigo-environment", 4),
    ("sigo-explainers", 4),
    ("sigo-live-preview", 4),
    ("sigo-relay-host", 4),
    ("sigo-runtime-supervisor", 4),
    ("sigo-live-preview-client", 4),
    ("sigo-scratch-client", 4),
    ("sigo-shell-client", 4),
    ("sigo-web-surface-client", 4),
    // The Web workbench's binding crate (ADR-0098).
    ("sigo-web-bindings", 5),
    // Layer 5: process shells, the binary entrypoint and the Desktop composition root.
    ("sigo-daemon", 5),
    ("sigo-runtime", 5),
    ("sigo-cli", 5),
    ("sigo", 5),
    ("sigo-native", 5),
];

/// On-demand Runtime domain crates that `sigo-daemon` never depends on (ADR-0107 section 1).
const RUNTIME_DOMAIN_CRATES: &[&str] = &[
    "sigo-model-access",
    "sigo-chat-apps",
    "sigo-connectors",
    "sigo-routines",
    "sigo-skills",
    "sigo-tasks",
    "sigo-attempts",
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
    "sigo-command-client",
    "sigo-desktop-supervisor",
    "sigo-desktop-updater",
    "sigo-live-preview-client",
    "sigo-scratch-client",
    "sigo-shell-client",
    "sigo-web-surface-client",
    "sigo-native",
    "sigo-web-bindings",
];

/// Host daemon, Runtime and CLI crates, which stay independent of the Desktop branch.
const DAEMON_BRANCH_CRATES: &[&str] = &[
    "sigo-updater",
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
    "sigo-chat-apps",
    "sigo-connectors",
    "sigo-routines",
    "sigo-skills",
    "sigo-tasks",
    "sigo-attempts",
    "sigo-bots",
    "sigo-daemon",
    "sigo-environment",
    "sigo-explainers",
    "sigo-live-preview",
    "sigo-relay-host",
    "sigo-runtime-supervisor",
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
    ("sigo-runtime", "sigo-runtime-supervisor"),
    ("sigo-runtime-supervisor", "sigo-runtime"),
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
];

/// Unidirectional same-layer edges that an ADR allows (ADR-0107 section 1).
const ALLOWED_SAME_LAYER_EDGES: &[(&str, &str)] = &[
    ("sigo-attempts", "sigo-tasks"),
    ("sigo-platform", "sigo-types"),
    ("sigo-rpc", "sigo-channel"),
    ("sigo-vt", "sigo-vt-sys"),
    ("sigo-daemon-client", "sigo-protocol"),
    ("sigo-explainer-capture", "sigo-git"),
    ("sigo-relay-initiator", "sigo-protocol"),
    ("sigo-workbench", "sigo-terminal-streams"),
    ("sigo-notifications", "sigo-inbox"),
    ("sigo-terminal-client", "sigo-environment-client"),
    ("sigo-layout-client", "sigo-environment-client"),
    ("sigo-chat-client", "sigo-environment-client"),
    ("sigo-environment", "sigo-explainers"),
    ("sigo-environment", "sigo-relay-host"),
    ("sigo-relay-host", "sigo-live-preview"),
    ("sigo-runtime-supervisor", "sigo-live-preview"),
    ("sigo-runtime-supervisor", "sigo-relay-host"),
    ("sigo", "sigo-cli"),
    ("sigo", "sigo-daemon"),
    ("sigo", "sigo-runtime"),
];

pub(crate) fn check(workspace: &Workspace) -> Vec<Violation> {
    workspace
        .members
        .iter()
        .filter(|member| !OUTSIDE_DAG.contains(&member.package.name.as_str()))
        .flat_map(|member| {
            let mut violations = member_violations(workspace, member);
            if DESKTOP_BRANCH_CRATES.contains(&member.package.name.as_str())
                && !matches!(member.package.name.as_str(), "sigo-native" | "sigo-desktop-supervisor")
                && let Some(path) = sqlite_path(workspace, &member.package.id)
            {
                violations.push(Violation::new(
                    &member.manifest.path,
                    1,
                    format!("Desktop and Web client crates must not link SQLite (ADR-0107 section 1): {path}"),
                ));
            }
            violations
        })
        .collect()
}

/// Follow the resolved graph, which excludes dev dependencies. ADR-0107 allows the Desktop
/// supervisor to read the instance lock through sigo-store, and native to link it.
fn sqlite_path(workspace: &Workspace, start: &str) -> Option<String> {
    let mut visited = BTreeSet::new();
    let mut pending = vec![(start, workspace.package_name(start)?.to_owned())];
    while let Some((id, path)) = pending.pop() {
        if !visited.insert(id) {
            continue;
        }
        for dep in workspace.resolved_deps(id) {
            let name = workspace.package_name(dep)?;
            let next = format!("{path} -> {name}");
            if matches!(name, "rusqlite" | "libsqlite3-sys" | "sigo-store") {
                return Some(next);
            }
            pending.push((dep, next));
        }
    }
    None
}

fn member_violations(workspace: &Workspace, member: &Member) -> Vec<Violation> {
    let from = member.package.name.as_str();
    let manifest = &member.manifest;
    let Some(from_layer) = layer(from) else {
        return vec![Violation::new(
            manifest.path.as_str(),
            1,
            format!(
                "crate '{from}' has no layer in the crate DAG: add it to CRATE_LAYERS in tooling/xtask/src/rules/layers.rs with its ADR-0107 section 1 layer"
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
    let production: BTreeSet<_> = member
        .package
        .dependencies
        .iter()
        .filter(|dep| dep.kind.as_deref() != Some("dev"))
        .map(|dep| dep.name.as_str())
        .collect();
    targets
        .into_iter()
        .filter_map(|to| {
            let message = edge_violation(from, from_layer, to).or_else(|| {
                (production.contains(to) && !owner_dependency(from, to)).then(|| format!(
                    "forbidden production edge '{from} -> {to}' (ADR-0107 sections 2-4): use the owner's allowed dependencies or update the architecture decision"
                ))
            })?;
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
            "forbidden crate edge '{from} -> {to}' (ADR-0107 section 1): remove the dependency and move the shared code into a lower-layer crate both may use"
        ));
    }
    let allowed = from_layer > to_layer
        || (from_layer == to_layer && ALLOWED_SAME_LAYER_EDGES.contains(&(from, to)));
    (!allowed).then(|| {
        format!(
            "crate edge '{from} -> {to}' goes from Layer {from_layer} to Layer {to_layer} (ADR-0107 section 1): depend only on lower layers; a same-layer edge needs an ADR decision and an entry in ALLOWED_SAME_LAYER_EDGES"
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
        || (to == "sigo-updater" && !matches!(from, "sigo-cli" | "sigo"))
        || (to == "sigo-os-service"
            && !matches!(
                from,
                "sigo-cli" | "sigo-updater" | "sigo-desktop-supervisor"
            ))
        || (to == "sigo-web-bindings" && from != "sigo-web-bindings")
        || (DESKTOP_BRANCH_CRATES.contains(&from) && DAEMON_BRANCH_CRATES.contains(&to))
        || (from == "sigo-web-bindings"
            && !matches!(
                to,
                "sigo-types"
                    | "sigo-terminal-input"
                    | "sigo-terminal-machine"
                    | "sigo-layout-machine"
                    | "sigo-terminal-renderer"
            ))
        || (from == "sigo-daemon" && RUNTIME_DOMAIN_CRATES.contains(&to))
        || (DAEMON_BRANCH_CRATES.contains(&from) && DESKTOP_BRANCH_CRATES.contains(&to))
}

// Product owners have narrower production dependencies than the layer DAG permits.
// The DAG itself still applies to every dependency kind.
fn owner_dependency(from: &str, to: &str) -> bool {
    let allowed: &[&str] = match from {
        "sigo-host-state" | "sigo-logging" => &["sigo-types", "sigo-platform"],
        "sigo-git" => &[],
        "sigo-attempts" => &[
            "sigo-types",
            "sigo-platform",
            "sigo-store",
            "sigo-git",
            "sigo-host-state",
            "herdr-client",
            "sigo-tasks",
        ],
        "sigo-environment-store" => &[
            "sigo-types",
            "sigo-platform",
            "sigo-host-state",
            "sigo-store",
            "sigo-service-client",
        ],
        "sigo-daemon-client" => &[
            "sigo-types",
            "sigo-host-state",
            "sigo-channel",
            "sigo-rpc",
            "sigo-protocol",
            "sigo-service-client",
        ],
        "sigo-os-service" => &[
            "sigo-types",
            "sigo-platform",
            "sigo-host-state",
            "sigo-logging",
            "sigo-service-client",
        ],
        "sigo-updater" => &[
            "sigo-types",
            "sigo-platform",
            "sigo-host-state",
            "sigo-store",
            "sigo-release",
            "sigo-daemon-client",
            "sigo-os-service",
        ],
        "sigo-explainers" => &[
            "sigo-types",
            "sigo-protocol",
            "sigo-rpc",
            "sigo-access",
            "sigo-conversations",
            "sigo-files",
            "sigo-inbox",
            "sigo-terminal-streams",
            "sigo-environment-store",
            "sigo-explainer-capture",
            "sigo-git",
            "sigo-service-client",
            "sigo-store",
            "sigo-platform",
            "herdr-client",
        ],
        "sigo-live-preview" => &["sigo-types", "sigo-protocol", "sigo-rpc", "sigo-access"],
        "sigo-relay-host" => &[
            "sigo-types",
            "sigo-protocol",
            "sigo-rpc",
            "sigo-access",
            "sigo-environment-store",
            "sigo-channel",
            "sigo-host-state",
            "sigo-service-client",
            "sigo-platform",
            "sigo-live-preview",
        ],
        "sigo-environment" => &[
            "sigo-types",
            "sigo-protocol",
            "sigo-rpc",
            "sigo-access",
            "sigo-inbox",
            "sigo-terminal-streams",
            "sigo-workbench",
            "sigo-environment-store",
            "sigo-host-state",
            "sigo-logging",
            "sigo-service-client",
            "herdr-client",
            "sigo-explainers",
            "sigo-relay-host",
        ],
        "sigo-runtime-supervisor" => &[
            "sigo-types",
            "sigo-protocol",
            "sigo-rpc",
            "sigo-access",
            "sigo-notifications",
            "sigo-service-client",
            "sigo-environment-store",
            "sigo-host-state",
            "sigo-channel",
            "sigo-platform",
            "sigo-coding-plans",
            "sigo-live-preview",
            "sigo-relay-host",
        ],
        "sigo-desktop-updater" => &[
            "sigo-types",
            "sigo-platform",
            "sigo-release",
            "sigo-service-client",
            "sigo-account-client",
            "sigo-environment-client",
        ],
        "sigo-desktop-supervisor" => &[
            "sigo-types",
            "sigo-platform",
            "sigo-store",
            "sigo-host-state",
            "sigo-os-service",
            "sigo-daemon-client",
            "sigo-environment-client",
        ],
        "sigo-scratch-client" => &[
            "sigo-types",
            "sigo-platform",
            "sigo-environment-client",
            "sigo-terminal-client",
            "sigo-layout-client",
        ],
        "sigo-command-client" => &[
            "sigo-types",
            "sigo-platform",
            "sigo-terminal-client",
            "sigo-layout-client",
        ],
        "sigo-web-surface-client" => &[
            "sigo-types",
            "sigo-platform",
            "sigo-account-client",
            "sigo-environment-client",
            "sigo-layout-machine",
        ],
        "sigo-live-preview-client" => &[
            "sigo-types",
            "sigo-service-client",
            "sigo-environment-client",
        ],
        "sigo-shell-client" => &[
            "sigo-types",
            "sigo-platform",
            "sigo-host-state",
            "sigo-service-client",
            "sigo-environment-client",
            "sigo-layout-client",
            "sigo-layout-machine",
            "sigo-terminal-client",
        ],
        _ => return true,
    };
    allowed.contains(&to)
}
