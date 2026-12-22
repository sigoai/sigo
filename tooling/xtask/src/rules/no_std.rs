//! Machine crates declare `no_std`, so the compiler keeps std I/O, threads and clocks out of their
//! production code (ADR-0087 section 10, ADR-0096 section 8).

use std::fs;

use crate::Violation;
use crate::metadata::{Member, Workspace};
use crate::rules::machine::is_machine;

/// Unit tests link std through the test harness; production builds do not.
const ATTRIBUTE: &str = "#![cfg_attr(not(test), no_std)]";

pub(crate) fn check(workspace: &Workspace) -> Vec<Violation> {
    workspace
        .members
        .iter()
        .filter(|member| is_machine(&member.package.name))
        .filter_map(|member| violation(workspace, member))
        .collect()
}

fn violation(workspace: &Workspace, member: &Member) -> Option<Violation> {
    let path = format!("{}/src/lib.rs", member.dir);
    let text = match fs::read_to_string(workspace.root.join(&path)) {
        Ok(text) => text,
        Err(error) => {
            return Some(Violation::new(
                path.as_str(),
                1,
                format!("cannot read {path}: {error}"),
            ));
        }
    };
    let declared = text
        .lines()
        .map(str::trim)
        .any(|line| line == ATTRIBUTE || line == "#![no_std]");
    (!declared).then(|| {
        Violation::new(
            path.as_str(),
            1,
            format!(
                "machine crate '{}' must declare `{ATTRIBUTE}` and `extern crate alloc;` in src/lib.rs so the compiler keeps std I/O, threads and clocks out; import `alloc`/`core` items instead of `std` ones (ADR-0087 section 10, ADR-0096 section 8)",
                member.package.name
            ),
        )
    })
}
