//! The root lock and the committed Desktop lock resolve every shared semver-compatible line to the
//! same version (ADR-0097 section 1). Desktop may also hold older majors that only NSH crates use,
//! and the root may hold crates Desktop never links.

use std::collections::BTreeMap;
use std::path::Path;

use crate::Violation;
use crate::lock::{
    DESKTOP_LOCK, LockedPackage, NSH_JSON, ROOT_LOCK, desktop_update_hint, third_party,
};

/// Locked versions of one `(name, compatible line)`, with the line of the first entry.
type Lines = BTreeMap<(String, String), (Vec<String>, usize)>;

pub(crate) fn check(root: &Path) -> Vec<Violation> {
    if !root.join(NSH_JSON).exists() {
        return Vec::new();
    }
    if !root.join(DESKTOP_LOCK).exists() {
        return vec![Violation::new(
            DESKTOP_LOCK,
            1,
            "the committed Desktop lock is missing: run `pnpm --filter @sigo/desktop check`, which writes it, and commit it (ADR-0097 section 1)",
        )];
    }
    let (root_lock, desktop_lock) = match (
        third_party(root, ROOT_LOCK),
        third_party(root, DESKTOP_LOCK),
    ) {
        (Ok(root_lock), Ok(desktop_lock)) => (lines(root_lock), lines(desktop_lock)),
        (root_lock, desktop_lock) => {
            return root_lock
                .err()
                .into_iter()
                .chain(desktop_lock.err())
                .collect();
        }
    };
    let mut violations: Vec<Violation> = desktop_lock
        .iter()
        .filter_map(|((name, compatible), (desktop_versions, desktop_line))| {
            let (root_versions, root_line) = root_lock.get(&(name.clone(), compatible.clone()))?;
            (root_versions != desktop_versions).then(|| {
                let here = desktop_versions.join(", ");
                let there = root_versions.join(", ");
                Violation::new(
                    DESKTOP_LOCK,
                    *desktop_line,
                    format!(
                        "'{name}' {compatible} resolves to {here} here but to {there} in {ROOT_LOCK}:{root_line}: both locks must resolve each shared semver-compatible line alike; run `cargo update -p {name}@{there} --precise {here}` at the root, or {} (ADR-0097 section 1)",
                        desktop_update_hint(name, &format!("@{here}"), &there)
                    ),
                )
            })
        })
        .collect();
    violations.sort_by_key(|violation| violation.line);
    violations
}

fn lines(packages: Vec<LockedPackage>) -> Lines {
    let mut lines = Lines::new();
    for package in packages {
        let key = (package.name, compatible_line(&package.version));
        let (versions, _) = lines
            .entry(key)
            .or_insert_with(|| (Vec::new(), package.line));
        versions.push(package.version);
    }
    for (versions, _) in lines.values_mut() {
        versions.sort();
    }
    lines
}

/// The semver-compatible line of a version: `1` for `1.2.3`, `0.2` for `0.2.3`, `0.0.3` for `0.0.3`.
fn compatible_line(version: &str) -> String {
    let core = version.split(['-', '+']).next().unwrap_or(version);
    let mut parts = core.split('.');
    match (parts.next(), parts.next(), parts.next()) {
        (Some("0"), Some("0"), Some(patch)) => format!("0.0.{patch}"),
        (Some("0"), Some(minor), _) => format!("0.{minor}"),
        (Some(major), _, _) => major.to_owned(),
        (None, _, _) => version.to_owned(),
    }
}
