//! `sigo-*-machine` crates reach no async or I/O crate, directly or transitively, and their
//! production source names no std file system, network, thread, process or clock API
//! (ADR-0087 section 10).

use std::collections::{HashMap, VecDeque};

use syn::UseTree;
use syn::visit::{self, Visit};

use crate::Violation;
use crate::metadata::{Member, Workspace};
use crate::source::{Sources, line};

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

pub(crate) fn check(workspace: &Workspace) -> Vec<Violation> {
    workspace
        .members
        .iter()
        .filter(|member| is_machine(&member.package.name))
        .flat_map(|member| member_violations(workspace, member))
        .collect()
}

fn is_machine(name: &str) -> bool {
    name.strip_prefix("sigo-")
        .and_then(|rest| rest.strip_suffix("-machine"))
        .is_some_and(|middle| !middle.is_empty())
}

fn is_io(name: &str) -> bool {
    IO_CRATES.contains(&name) || name == "nsh" || name.starts_with("nsh-")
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

/// `std` modules that perform I/O or own threads.
const STD_IO_MODULES: &[&str] = &["fs", "net", "thread", "process"];
/// Clock types whose `now` reads the wall or monotonic clock.
const CLOCKS: &[&str] = &["Instant", "SystemTime"];

/// Production source of machine crates names no std I/O, thread or clock API.
pub(crate) fn check_source(sources: &Sources) -> Vec<Violation> {
    let mut violations = Vec::new();
    for krate in sources
        .crates
        .iter()
        .filter(|krate| is_machine(&krate.name))
    {
        for (path, file) in krate.production() {
            let mut finder = SourceFinder {
                krate: &krate.name,
                path,
                violations: &mut violations,
            };
            finder.visit_file(file);
        }
    }
    violations
}

struct SourceFinder<'a> {
    krate: &'a str,
    path: &'a str,
    violations: &'a mut Vec<Violation>,
}

impl SourceFinder<'_> {
    fn check(&mut self, segments: &[syn::Ident]) {
        let names: Vec<String> = segments.iter().map(ToString::to_string).collect();
        let found = match names.as_slice() {
            [std, module, ..] if std == "std" && STD_IO_MODULES.contains(&module.as_str()) => {
                segments.get(1).map(|at| (at, format!("std::{module}")))
            }
            _ => names
                .windows(2)
                .zip(segments)
                .find_map(|(pair, at)| match pair {
                    [clock, now] if CLOCKS.contains(&clock.as_str()) && now == "now" => {
                        Some((at, format!("{clock}::now")))
                    }
                    _ => None,
                }),
        };
        if let Some((at, api)) = found {
            let krate = self.krate;
            self.violations.push(Violation::new(
                self.path,
                line(at.span()),
                format!(
                    "machine crate '{krate}' must stay sans-IO and cannot use {api} in production code: take the value as an input or event, and do the I/O in the client crate that drives the machine (ADR-0087 section 10)"
                ),
            ));
        }
    }

    fn use_tree(&mut self, tree: &UseTree, prefix: &mut Vec<syn::Ident>) {
        match tree {
            UseTree::Path(path) => {
                prefix.push(path.ident.clone());
                self.use_tree(&path.tree, prefix);
                prefix.pop();
            }
            UseTree::Name(name) => {
                prefix.push(name.ident.clone());
                self.check(prefix);
                prefix.pop();
            }
            UseTree::Rename(rename) => {
                prefix.push(rename.ident.clone());
                self.check(prefix);
                prefix.pop();
            }
            UseTree::Glob(_) => self.check(prefix),
            UseTree::Group(group) => {
                for tree in &group.items {
                    self.use_tree(tree, prefix);
                }
            }
        }
    }
}

impl<'ast> Visit<'ast> for SourceFinder<'_> {
    fn visit_path(&mut self, path: &'ast syn::Path) {
        let segments: Vec<syn::Ident> = path
            .segments
            .iter()
            .map(|segment| segment.ident.clone())
            .collect();
        self.check(&segments);
        visit::visit_path(self, path);
    }

    fn visit_item_use(&mut self, item: &'ast syn::ItemUse) {
        self.use_tree(&item.tree, &mut Vec::new());
    }
}
