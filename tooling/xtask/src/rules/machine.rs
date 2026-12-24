//! `sigo-*-machine` crates reach no async, I/O or browser crate, directly or transitively (ADR-0087 section 10).
//! `no_std` (see `no_std.rs`) keeps std I/O, threads and clocks out of their source.

use std::collections::{HashMap, VecDeque};

use crate::Violation;
use crate::metadata::{Member, Workspace};

/// Async runtimes, network, storage, keychain and I/O-owning workspace crates.
const IO_CRATES: &[&str] = &[
    "tokio",
    "tokio-util",
    "tokio-stream",
    "tokio-tungstenite",
    "async-std",
    "smol",
    "futures",
    "futures-util",
    "futures-core",
    "futures-io",
    "futures-executor",
    "mio",
    "reqwest",
    "hyper",
    "hyper-util",
    "ureq",
    "rusqlite",
    "socket2",
    "rustls",
    "secret-service",
    "security-framework",
    "sigo-platform",
    "sigo-channel",
    "sigo-rpc",
    "sigo-service-client",
    "sigo-store",
    "herdr-client",
];

/// Crates that name browser types (ADR-0098).
pub(crate) const BROWSER_CRATES: &[&str] =
    &["js-sys", "wasm-bindgen", "wasm-bindgen-futures", "web-sys"];

pub(crate) fn check(workspace: &Workspace) -> Vec<Violation> {
    workspace
        .members
        .iter()
        .filter(|member| is_machine(&member.package.name))
        .flat_map(|member| member_violations(workspace, member))
        .collect()
}

pub(crate) fn is_machine(name: &str) -> bool {
    name.strip_prefix("sigo-")
        .and_then(|rest| rest.strip_suffix("-machine"))
        .is_some_and(|middle| !middle.is_empty())
}

fn is_io(name: &str) -> bool {
    IO_CRATES.contains(&name)
        || BROWSER_CRATES.contains(&name)
        || name == "nsh"
        || name.starts_with("nsh-")
}

/// Breadth-first over normal and build dependencies; each I/O crate is reported once, by its
/// shortest path, and not searched further.
fn member_violations(workspace: &Workspace, member: &Member) -> Vec<Violation> {
    let start = member.package.id.as_str();
    let mut parent: HashMap<&str, &str> = HashMap::new();
    let mut queue = VecDeque::from([start]);
    let mut violations = Vec::new();
    while let Some(id) = queue.pop_front() {
        for dep in workspace.resolved_deps(id) {
            let dep = dep.as_str();
            if dep == start || parent.contains_key(dep) {
                continue;
            }
            parent.insert(dep, id);
            let name = workspace.package_name(dep).unwrap_or(dep);
            if is_io(name) {
                violations.push(violation(member, &chain(workspace, &parent, start, dep)));
            } else {
                queue.push_back(dep);
            }
        }
    }
    violations
}

/// Package names from the machine crate to `end`.
fn chain<'a>(
    workspace: &'a Workspace,
    parent: &HashMap<&str, &'a str>,
    start: &str,
    end: &'a str,
) -> Vec<&'a str> {
    let mut ids = vec![end];
    let mut current = end;
    while let Some(&previous) = parent.get(current) {
        if previous == start {
            break;
        }
        ids.push(previous);
        current = previous;
    }
    ids.iter()
        .rev()
        .map(|id| workspace.package_name(id).unwrap_or(id))
        .collect()
}

fn violation(member: &Member, chain: &[&str]) -> Violation {
    let name = member.package.name.as_str();
    let manifest = &member.manifest;
    let line = chain
        .first()
        .map_or(1, |direct| manifest.dependency_line(direct));
    let io = chain.last().copied().unwrap_or_default();
    let path = std::iter::once(name)
        .chain(chain.iter().copied())
        .collect::<Vec<_>>()
        .join(" -> ");
    Violation::new(
        manifest.path.as_str(),
        line,
        format!(
            "machine crate '{name}' must stay sans-IO but reaches '{io}' through '{path}': remove the dependency, or move the I/O into a client crate that drives the machine (ADR-0087 section 10)"
        ),
    )
}
