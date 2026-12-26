//! Repository invariants for the Rust workspace, run as `cargo xtask invariants` (ADR-0097 section 4).
//!
//! Each rule reads `cargo metadata`, manifests, lock files or source parsed with `syn`, and reports
//! [`Violation`]s that name a location and the fix. The crate is a workspace member outside the
//! crate layer DAG.

mod lock;
mod macos;
mod manifest;
mod metadata;
mod rules;
mod source;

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

/// Declares [`Rule`], [`Rule::ALL`] and each rule's [`Check`] from one list, so a rule cannot be
/// added to the enum without a check or left out of `ALL`.
macro_rules! rules {
    ($($(#[doc = $doc:literal])+ $rule:ident => $check:expr,)+) => {
        /// A repository invariant checked by [`invariants`].
        #[derive(Debug, Clone, Copy, PartialEq, Eq)]
        pub enum Rule {
            $($(#[doc = $doc])+ $rule,)+
        }

        impl Rule {
            /// Every rule, in report order.
            pub const ALL: &'static [Self] = &[$(Self::$rule,)+];

            const fn check(self) -> Check {
                match self {
                    $(Self::$rule => $check,)+
                }
            }
        }
    };
}

rules! {
    /// Every member declares workspace lints and inherits every dependency (ADR-0080).
    Manifests => Check::Metadata(rules::manifests::check),
    /// The crate layer DAG and its allowlisted and forbidden edges (ADR-0082 section 1).
    CrateLayers => Check::Metadata(rules::layers::check),
    /// Machine crates reach no async, I/O or browser crate, directly or transitively (ADR-0087
    /// section 10, ADR-0098).
    MachineSansIo => Check::Metadata(rules::machine::check),
    /// Only `sigo-web-bindings` depends on browser crates (ADR-0098).
    BrowserBindings => Check::Metadata(rules::browser::check),
    /// `nsh.json`, the workspace NSH pins and both locks name one NSH version (ADR-0097 section 2).
    NshVersion => Check::Files(rules::nsh::check),
    /// The root and Desktop locks resolve every shared semver-compatible line alike (ADR-0097 section 1).
    LockAgreement => Check::Files(rules::locks::check),
    /// Process shells assemble services, and AppKit stays behind ports (ADR-0103 sections 3 and 4).
    Assembly => Check::Source(rules::assembly::check),
    /// Generated messages and services have one owning crate (ADR-0103 section 5).
    ProtocolGeneration => Check::Metadata(rules::protocol::generators),
    /// Client crates keep `sigo_protocol` out of their public API; `sigo-native` never names it
    /// (ADR-0087 section 10).
    ProtocolLeakage => Check::Source(rules::protocol::check),
    /// Channel reasons, typed IDs, blocking work and wire boundaries (ADR-0103 section 6).
    Boundaries => Check::Source(rules::boundaries::check),
    /// Only owner crates can link SQLite storage (ADR-0103 section 2).
    SqliteDependencies => Check::Metadata(rules::sqlite::dependencies),
    /// SQLite opens belong to their store owner (ADR-0103 sections 2 and 8).
    SqliteOwnership => Check::Source(rules::sqlite::check),
    /// Layer 3 and 4 crate roots keep their `store` and `rpc` modules private (ADR-0103).
    FacadeEncapsulation => Check::Source(rules::facade::check),
    /// Production code returns typed errors, not `Result<_, String>` (ADR-0080).
    StringErrors => Check::Source(rules::string_errors::check),
    /// File, function and composition-root line budgets (ADR-0103 section 8).
    Structure => Check::Source(rules::structure::check),
    /// Production code has no crate-level or module-level panic lint exemption (ADR-0080,
    /// ADR-0097 section 5).
    PanicLintExemptions => Check::Source(rules::panic_lints::check),
    /// The untrusted-input crates deny `clippy::arithmetic_side_effects` at their crate root
    /// (ADR-0097 section 5).
    ArithmeticSideEffects => Check::Source(rules::arithmetic::check),
    /// `expect(unsafe_code)` appears only at the unsafe quarantine (ADR-0097 section 3).
    UnsafeAllowlist => Check::Source(rules::unsafe_code::check),
    /// Machine crates declare `no_std`, so the compiler keeps std I/O, threads and clocks out
    /// (ADR-0087 section 10, ADR-0097 section 8).
    MachineNoStd => Check::Source(rules::no_std::check),
    /// A `clippy.toml` below the root keeps every root entry, since clippy reads only the nearest
    /// one (ADR-0097 section 8).
    ClippyConfig => Check::Metadata(rules::clippy_config::check),
}

/// How a rule reads the workspace: through `cargo metadata`, from files under the root, or from
/// the members' parsed source.
enum Check {
    Metadata(fn(&metadata::Workspace) -> Vec<Violation>),
    Files(fn(&Path) -> Vec<Violation>),
    Source(fn(&source::Sources) -> Vec<Violation>),
}

/// Checks `rules` against the workspace at `root` and returns every violation.
///
/// `cargo metadata` runs once, and only when a selected rule needs it; its failure is reported as
/// one violation and stops the remaining rules. Member source is parsed once, when a source rule
/// first needs it; a file that does not parse is reported once.
pub fn invariants(root: &Path, rules: &[Rule]) -> Vec<Violation> {
    let mut violations = Vec::new();
    let mut workspace = None;
    let mut sources = None;
    for rule in rules {
        match rule.check() {
            Check::Files(check) => violations.extend(check(root)),
            Check::Metadata(check) => match loaded(&mut workspace, root) {
                Ok(workspace) => violations.extend(check(workspace)),
                Err(violation) => {
                    violations.push(violation);
                    return violations;
                }
            },
            Check::Source(check) => match loaded(&mut workspace, root) {
                Ok(workspace) => {
                    let sources = sources.get_or_insert_with(|| {
                        let sources = source::Sources::load(workspace);
                        violations.extend(sources.errors.iter().cloned());
                        sources
                    });
                    violations.extend(check(sources));
                }
                Err(violation) => {
                    violations.push(violation);
                    return violations;
                }
            },
        }
    }
    violations
}

/// Loads `cargo metadata` into `slot` on first use and returns it, or the load failure.
fn loaded<'a>(
    slot: &'a mut Option<Result<metadata::Workspace, Violation>>,
    root: &Path,
) -> Result<&'a metadata::Workspace, Violation> {
    slot.get_or_insert_with(|| metadata::Workspace::load(root))
        .as_ref()
        .map_err(Clone::clone)
}
