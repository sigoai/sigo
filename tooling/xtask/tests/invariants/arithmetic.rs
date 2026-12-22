//! Untrusted-input crates deny `clippy::arithmetic_side_effects` at their root (ADR-0097 section 5).

use crate::support::Fixture;
use xtask::Rule;

const RULES: &[Rule] = &[Rule::ArithmeticSideEffects];
const DENY: &str = "//! Fixture.\n#![cfg_attr(not(test), deny(clippy::arithmetic_side_effects))]\n";
const MISSING: &str = "must declare `#![cfg_attr(not(test), deny(clippy::arithmetic_side_effects))]` in src/lib.rs and use checked_*, saturating_* or wrapping_* arithmetic with typed errors (ADR-0097 section 5)";
const LOWERED: &str = "untrusted-input crates must not lower clippy::arithmetic_side_effects for a file or module: put a #[expect(clippy::arithmetic_side_effects, reason = \"<proof>\")] on the single item that needs it (ADR-0097 section 5)";

#[test]
fn untrusted_input_crates_that_deny_at_the_root_pass_and_other_crates_are_free() {
    let fixture = Fixture::new("arithmetic-pass");
    fixture
        .member("sigo-channel", "")
        .write("crates/sigo-channel/src/lib.rs", DENY)
        .member("sigo-rpc", "")
        .write(
            "crates/sigo-rpc/src/lib.rs",
            "//! Fixture.\n#![forbid(clippy::arithmetic_side_effects)]\n#[expect(clippy::arithmetic_side_effects, reason = \"bounded by the frame cap\")]\npub fn add(a: u8, b: u8) -> u8 { a + b }\n#[cfg(test)]\nmod tests {\n    #![allow(clippy::arithmetic_side_effects)]\n}\n",
        )
        .member("sigo-files", "")
        .write(
            "crates/sigo-files/src/lib.rs",
            "//! Fixture.\n#![deny(clippy::arithmetic_side_effects)]\n",
        )
        .member("sigo-daemon", "");
    assert_eq!(fixture.violations(RULES), Vec::<String>::new());
}

#[test]
fn a_missing_or_test_only_declaration_fails_at_the_crate_root() {
    let fixture = Fixture::new("arithmetic-missing");
    fixture
        .member("sigo-files", "")
        .member("sigo-protocol", "")
        .write(
            "crates/sigo-protocol/src/lib.rs",
            "//! Fixture.\n#![cfg_attr(test, deny(clippy::arithmetic_side_effects))]\n#![warn(clippy::arithmetic_side_effects)]\n",
        );
    assert_eq!(
        fixture.violations(RULES),
        [
            format!("crates/sigo-files/src/lib.rs:1: untrusted-input crate 'sigo-files' {MISSING}"),
            format!(
                "crates/sigo-protocol/src/lib.rs:1: untrusted-input crate 'sigo-protocol' {MISSING}"
            ),
            format!("crates/sigo-protocol/src/lib.rs:3: {LOWERED}"),
        ]
    );
}

#[test]
fn a_file_or_module_level_exemption_fails_with_its_line() {
    let fixture = Fixture::new("arithmetic-lowered");
    fixture
        .member("sigo-relay-initiator", "")
        .write(
            "crates/sigo-relay-initiator/src/lib.rs",
            "//! Fixture.\n#![deny(clippy::arithmetic_side_effects)]\nmod frame;\n#[expect(clippy::arithmetic_side_effects, reason = \"whole module\")]\nmod math {}\n",
        )
        .write(
            "crates/sigo-relay-initiator/src/frame.rs",
            "#![allow(clippy::arithmetic_side_effects)]\n",
        );
    assert_eq!(
        fixture.violations(RULES),
        [
            format!("crates/sigo-relay-initiator/src/frame.rs:1: {LOWERED}"),
            format!("crates/sigo-relay-initiator/src/lib.rs:4: {LOWERED}"),
        ]
    );
}
