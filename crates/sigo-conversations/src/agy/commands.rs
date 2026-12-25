//! The commands of Antigravity, from a table that Sigo keeps.

use crate::adapter::{AdapterPaths, TerminalFacts};
use crate::commands::{Listed, built_in};
use crate::query::Queries;

const BUILT_IN: &[(&str, &str)] = &[
    ("clear", "Start a new conversation"),
    ("resume", "Resume an earlier conversation"),
    ("model", "Choose the model"),
    ("effort", "Choose how long it thinks"),
    ("usage", "Show how much of the plan is used"),
    ("config", "Open settings"),
];

#[expect(clippy::unnecessary_wraps, reason = "every agent has the same lister")]
pub(super) fn list(_: &TerminalFacts, _: &AdapterPaths, _: &Queries) -> Listed {
    Ok(built_in(BUILT_IN))
}
