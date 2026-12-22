//! Every member inherits the workspace lint set and every dependency version (ADR-0080).

use toml_edit::Item;

use crate::Violation;
use crate::metadata::{Member, Workspace};

pub(crate) fn check(workspace: &Workspace) -> Vec<Violation> {
    workspace
        .members
        .iter()
        .flat_map(|member| {
            let mut violations = lints(member);
            violations.extend(dependencies(member));
            violations
        })
        .collect()
}

fn lints(member: &Member) -> Vec<Violation> {
    let manifest = &member.manifest;
    let lints = manifest.root().get("lints").and_then(Item::as_table_like);
    let inherits = lints.is_some_and(|table| {
        table.len() == 1 && table.get("workspace").and_then(Item::as_bool) == Some(true)
    });
    if inherits {
        return Vec::new();
    }
    let line = manifest.key_line(manifest.root(), "lints");
    vec![Violation::new(
        manifest.path.as_str(),
        line,
        format!(
            "crate '{}' must declare `[lints] workspace = true` (and no other lint table) so the workspace lint set applies (ADR-0080)",
            member.package.name
        ),
    )]
}

fn dependencies(member: &Member) -> Vec<Violation> {
    let manifest = &member.manifest;
    manifest
        .dependency_entries()
        .into_iter()
        .filter_map(|entry| {
            let key = entry.key;
            // Cargo itself rejects `workspace = true` for a key missing from the root table.
            (!entry.inherits_workspace()).then(|| {
                Violation::new(
                    manifest.path.as_str(),
                    entry.line,
                    format!(
                        "dependency '{key}' must inherit from [workspace.dependencies]: declare `{key} = {{ workspace = true }}` and move its version or path to the root Cargo.toml (ADR-0080)"
                    ),
                )
            })
        })
        .collect()
}
