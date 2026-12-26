//! The workspace as `cargo metadata` resolves it, with each member's manifest parsed.

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Deserialize;

use crate::Violation;
use crate::manifest::Toml;

/// `cargo metadata --format-version 1`, reduced to the fields the rules read.
#[derive(Deserialize)]
struct Metadata {
    packages: Vec<Package>,
    workspace_members: Vec<String>,
    workspace_root: PathBuf,
    resolve: Option<Resolve>,
}

#[derive(Deserialize)]
pub(crate) struct Package {
    pub(crate) id: String,
    pub(crate) name: String,
    manifest_path: PathBuf,
    pub(crate) dependencies: Vec<Dependency>,
}

/// A declared dependency of a package.
#[derive(Deserialize)]
pub(crate) struct Dependency {
    pub(crate) kind: Option<String>,
    /// Package name, also when the dependency is renamed.
    pub(crate) name: String,
    /// `cfg(...)` expression or target triple of a `[target.*]` table.
    pub(crate) target: Option<String>,
    pub(crate) path: Option<PathBuf>,
}

#[derive(Deserialize)]
struct Resolve {
    nodes: Vec<Node>,
}

#[derive(Deserialize)]
struct Node {
    id: String,
    deps: Vec<NodeDep>,
}

#[derive(Deserialize)]
struct NodeDep {
    pkg: String,
    #[serde(default)]
    dep_kinds: Vec<DepKind>,
}

#[derive(Deserialize)]
struct DepKind {
    kind: Option<String>,
}

/// A workspace member with its manifest.
pub(crate) struct Member {
    pub(crate) package: Package,
    /// Directory relative to the workspace root, with `/` separators.
    pub(crate) dir: String,
    pub(crate) manifest: Toml,
}

/// The resolved workspace: members and the non-dev dependency graph.
pub(crate) struct Workspace {
    pub(crate) root: PathBuf,
    pub(crate) members: Vec<Member>,
    names: HashMap<String, String>,
    /// Non-dev (normal and build) resolved dependencies by package id.
    graph: HashMap<String, Vec<String>>,
}

impl Workspace {
    /// Runs `cargo metadata` in `root`, `--locked` when a lock exists so a stale lock fails here.
    pub(crate) fn load(root: &Path) -> Result<Self, Violation> {
        let metadata = run_cargo_metadata(root)?;
        let workspace_root = metadata.workspace_root;
        let names = metadata
            .packages
            .iter()
            .map(|package| (package.id.clone(), package.name.clone()))
            .collect();
        let graph = metadata
            .resolve
            .map(|resolve| {
                resolve
                    .nodes
                    .into_iter()
                    .map(|node| {
                        let deps = node
                            .deps
                            .into_iter()
                            .filter(|dep| {
                                dep.dep_kinds.is_empty()
                                    || dep
                                        .dep_kinds
                                        .iter()
                                        .any(|kind| kind.kind.as_deref() != Some("dev"))
                            })
                            .map(|dep| dep.pkg)
                            .collect();
                        (node.id, deps)
                    })
                    .collect()
            })
            .unwrap_or_default();
        let member_ids = metadata.workspace_members;
        let mut members = Vec::new();
        for package in metadata.packages {
            if !member_ids.contains(&package.id) {
                continue;
            }
            let dir = relative(&workspace_root, package.manifest_path.parent());
            let manifest_path = if dir.is_empty() {
                "Cargo.toml".to_owned()
            } else {
                format!("{dir}/Cargo.toml")
            };
            let manifest = Toml::load(&workspace_root, &manifest_path)?;
            members.push(Member {
                package,
                dir,
                manifest,
            });
        }
        members.sort_by(|a, b| a.dir.cmp(&b.dir));
        Ok(Self {
            root: workspace_root,
            members,
            names,
            graph,
        })
    }

    /// The member whose directory is `dir` (absolute, as `cargo metadata` reports paths).
    pub(crate) fn member_at(&self, dir: &Path) -> Option<&Member> {
        let dir = relative(&self.root, Some(dir));
        self.members.iter().find(|member| member.dir == dir)
    }

    pub(crate) fn package_name(&self, id: &str) -> Option<&str> {
        self.names.get(id).map(String::as_str)
    }

    /// Resolved normal and build dependencies of a package id.
    pub(crate) fn resolved_deps(&self, id: &str) -> &[String] {
        self.graph.get(id).map_or(&[], Vec::as_slice)
    }
}

fn run_cargo_metadata(root: &Path) -> Result<Metadata, Violation> {
    let cargo = std::env::var_os("CARGO").unwrap_or_else(|| OsString::from("cargo"));
    let lock_flag = if root.join("Cargo.lock").exists() {
        "--locked"
    } else {
        "--offline"
    };
    let args = ["metadata", "--format-version", "1", lock_flag];
    let failure = |detail: String| {
        Violation::new(
            "Cargo.toml",
            1,
            format!(
                "`cargo {}` failed: {detail}; fix the manifest or lock it names and rerun `cargo xtask invariants`",
                args.join(" ")
            ),
        )
    };
    let output = Command::new(cargo)
        .args(args)
        .current_dir(root)
        .output()
        .map_err(|error| failure(error.to_string()))?;
    if !output.status.success() {
        return Err(failure(
            String::from_utf8_lossy(&output.stderr).trim().to_owned(),
        ));
    }
    serde_json::from_slice(&output.stdout).map_err(|error| failure(error.to_string()))
}

/// `path` relative to `root` with `/` separators; empty for the root itself.
fn relative(root: &Path, path: Option<&Path>) -> String {
    let path = path.unwrap_or(root);
    let relative = path.strip_prefix(root).unwrap_or(path);
    relative
        .components()
        .map(|component| component.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}
