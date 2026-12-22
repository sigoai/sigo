//! Repository invariants for the Rust workspace, run as `cargo xtask invariants` (ADR-0096 section 4).
//!
//! Each rule reads `cargo metadata`, manifests or lock files and reports [`Violation`]s that name a
//! location and the fix. The crate is a workspace member outside the crate layer DAG.

mod lock;
mod macos;
mod manifest;
mod metadata;
mod rules;

use std::fmt;
use std::path::Path;

pub use macos::macos_crates;

/// One broken rule at a file location, printed as `path:line: message`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Violation {
    /// Path relative to the workspace root, with `/` separators.
    pub file: String,
    /// 1-based line number.
    pub line: usize,
    /// What is wrong and how to fix it, ending with the ADR that owns the rule.
    pub message: String,
}

impl Violation {
    pub(crate) fn new(file: impl Into<String>, line: usize, message: impl Into<String>) -> Self {
        Self {
            file: file.into(),
            line,
            message: message.into(),
        }
    }
}

impl fmt::Display for Violation {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}:{}: {}", self.file, self.line, self.message)
    }
}

/// A repository invariant checked by [`invariants`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Rule {
    /// Every member declares workspace lints and inherits every dependency (ADR-0080).
    Manifests,
    /// The crate layer DAG and its allowlisted and forbidden edges (ADR-0082 section 1).
    CrateLayers,
    /// Machine crates reach no async or I/O crate, directly or transitively (ADR-0087 section 10).
    MachineSansIo,
    /// `nsh.json`, the workspace NSH pins and both locks name one NSH version (ADR-0096 section 2).
    NshVersion,
    /// The root and Desktop locks resolve every shared semver-compatible line alike (ADR-0096 section 1).
    LockAgreement,
    /// Machine crates declare `no_std`, so the compiler keeps std I/O, threads and clocks out
    /// (ADR-0087 section 10, ADR-0096 section 8).
    MachineNoStd,
    /// A `clippy.toml` below the root keeps every root entry, since clippy reads only the nearest
    /// one (ADR-0096 section 8).
    ClippyConfig,
}

impl Rule {
    /// Every rule, in report order.
    pub const ALL: &'static [Self] = &[
        Self::Manifests,
        Self::CrateLayers,
        Self::MachineSansIo,
        Self::NshVersion,
        Self::LockAgreement,
        Self::MachineNoStd,
        Self::ClippyConfig,
    ];

    const fn check(self) -> Check {
        match self {
            Self::Manifests => Check::Metadata(rules::manifests::check),
            Self::CrateLayers => Check::Metadata(rules::layers::check),
            Self::MachineSansIo => Check::Metadata(rules::machine::check),
            Self::NshVersion => Check::Files(rules::nsh::check),
            Self::LockAgreement => Check::Files(rules::locks::check),
            Self::MachineNoStd => Check::Metadata(rules::no_std::check),
            Self::ClippyConfig => Check::Metadata(rules::clippy_config::check),
        }
    }
}

/// How a rule reads the workspace: through `cargo metadata`, or from files under the root.
enum Check {
    Metadata(fn(&metadata::Workspace) -> Vec<Violation>),
    Files(fn(&Path) -> Vec<Violation>),
}

/// Checks `rules` against the workspace at `root` and returns every violation.
///
/// `cargo metadata` runs once, and only when a selected rule needs it; its failure is reported as
/// one violation and stops the remaining rules.
pub fn invariants(root: &Path, rules: &[Rule]) -> Vec<Violation> {
    let mut violations = Vec::new();
    let mut workspace = None;
    for rule in rules {
        match rule.check() {
            Check::Files(check) => violations.extend(check(root)),
            Check::Metadata(check) => {
                match workspace.get_or_insert_with(|| metadata::Workspace::load(root)) {
                    Ok(workspace) => violations.extend(check(workspace)),
                    Err(violation) => {
                        violations.push(violation.clone());
                        return violations;
                    }
                }
            }
        }
    }
    violations
}
