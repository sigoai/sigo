//! The crates that parse untrusted input deny `clippy::arithmetic_side_effects` at their crate root
//! and never lower it for a file or module, so an oversized length field cannot wrap or abort the
//! process silently (ADR-0097 section 5). A proven exception is a local `expect` on the one item.

use syn::visit::{self, Visit};
use syn::{AttrStyle, Attribute};

use crate::Violation;
use crate::source::{CrateSources, Sources, line, lint_levels};

/// Crates that decode bytes or paths from the network, the relay or the file system.
const UNTRUSTED_INPUT_CRATES: &[&str] = &[
    "sigo-channel",
    "sigo-rpc",
    "sigo-protocol",
    "sigo-files",
    "sigo-relay-initiator",
];

const LINT: &str = "clippy::arithmetic_side_effects";
/// Unit tests run with overflow checks, so the deny applies to production builds only.
const ATTRIBUTE: &str = "#![cfg_attr(not(test), deny(clippy::arithmetic_side_effects))]";

pub(crate) fn check(sources: &Sources) -> Vec<Violation> {
    let mut violations = Vec::new();
    for krate in sources
        .crates
        .iter()
        .filter(|krate| UNTRUSTED_INPUT_CRATES.contains(&krate.name.as_str()))
    {
        if !declares_deny(krate) {
            violations.push(Violation::new(
                format!("{}/src/lib.rs", krate.dir),
                1,
                format!(
                    "untrusted-input crate '{}' must declare `{ATTRIBUTE}` in src/lib.rs and use checked_*, saturating_* or wrapping_* arithmetic with typed errors (ADR-0097 section 5)",
                    krate.name
                ),
            ));
        }
        for (path, file) in krate.production() {
            Lowering {
                path,
                violations: &mut violations,
            }
            .visit_file(file);
        }
    }
    violations
}

/// The crate root carries a `deny` or `forbid` of the lint that holds outside tests, directly or
/// under a `cfg_attr` whose predicate is not test-only.
fn declares_deny(krate: &CrateSources) -> bool {
    let root = format!("{}/src/lib.rs", krate.dir);
    krate
        .production()
        .find(|(path, _)| *path == root)
        .is_some_and(|(_, file)| {
            file.attrs.iter().any(|attr| {
                matches!(attr.style, AttrStyle::Inner(_))
                    && lint_levels(attr).iter().any(|(level, lints)| {
                        (level == "deny" || level == "forbid") && lints.iter().any(|l| l == LINT)
                    })
            })
        })
}

/// Finds file-level and module-level attributes that lower the lint below `deny`.
struct Lowering<'a> {
    path: &'a str,
    violations: &'a mut Vec<Violation>,
}

impl Lowering<'_> {
    fn check(&mut self, attr: &Attribute) {
        let lowered = lint_levels(attr).into_iter().any(|(level, lints)| {
            matches!(level.as_str(), "allow" | "expect" | "warn") && lints.iter().any(|l| l == LINT)
        });
        if lowered {
            self.violations.push(Violation::new(
                self.path,
                line(attr.pound_token.span),
                "untrusted-input crates must not lower clippy::arithmetic_side_effects for a file or module: put a #[expect(clippy::arithmetic_side_effects, reason = \"<proof>\")] on the single item that needs it (ADR-0097 section 5)",
            ));
        }
    }
}

impl<'ast> Visit<'ast> for Lowering<'_> {
    fn visit_file(&mut self, file: &'ast syn::File) {
        for attr in &file.attrs {
            self.check(attr);
        }
        visit::visit_file(self, file);
    }

    fn visit_item_mod(&mut self, module: &'ast syn::ItemMod) {
        for attr in &module.attrs {
            self.check(attr);
        }
        visit::visit_item_mod(self, module);
    }
}
