//! No crate-level or module-level exemption from the zero-panic lints or `indexing_slicing`
//! (ADR-0080, ADR-0096 section 5).

use crate::support::Fixture;
use xtask::Rule;

const RULES: &[Rule] = &[Rule::PanicLintExemptions];
const DOC: &str = "//! Fixture.\n";

fn store(name: &str, files: &[(&str, &str)]) -> Fixture {
    let fixture = Fixture::new(name);
    fixture.member("sigo-store", "");
    for (path, contents) in files {
        fixture.write(&format!("crates/sigo-store/{path}"), contents);
    }
    fixture
}

#[test]
fn a_crate_level_allow_fails_with_its_line_and_fix() {
    let fixture = store(
        "panic-lints-crate",
        &[(
            "src/lib.rs",
            &format!("{DOC}#![allow(clippy::panic, clippy::expect_used)]\n"),
        )],
    );
    assert_eq!(
        fixture.violations(RULES),
        [
            "crates/sigo-store/src/lib.rs:2: production code must not declare #![allow(...)] for clippy::expect_used, clippy::panic: put a #[expect(<lint>, reason = \"<proof>\")] on the single item that needs it, or remove the panic (ADR-0080, ADR-0096 section 5)"
        ]
    );
}

#[test]
fn every_banned_lint_and_cfg_attr_form_fails() {
    for (index, attribute) in [
        "#![allow(clippy::unwrap_used)]",
        "#![allow(clippy::expect_used)]",
        "#![allow(clippy::panic)]",
        "#![allow(clippy::unreachable)]",
        "#![allow(clippy::indexing_slicing)]",
        "#![cfg_attr(not(test), allow(clippy::unwrap_used))]",
        "#![expect(clippy::indexing_slicing, reason = \"hot path\")]",
    ]
    .iter()
    .enumerate()
    {
        let fixture = store(
            &format!("panic-lints-form-{index}"),
            &[("src/lib.rs", &format!("{DOC}{attribute}\n"))],
        );
        let violations = fixture.violations(RULES);
        assert_eq!(violations.len(), 1, "{attribute}: {violations:?}");
        assert!(
            violations[0].starts_with(
                "crates/sigo-store/src/lib.rs:2: production code must not declare #!["
            ),
            "{attribute}: {violations:?}"
        );
    }
}

#[test]
fn module_level_inner_and_outer_exemptions_fail() {
    let fixture = store(
        "panic-lints-module",
        &[
            (
                "src/lib.rs",
                &format!(
                    "{DOC}pub mod db;\n#[expect(clippy::indexing_slicing, reason = \"whole module\")]\nmod hot;\nmod inline {{\n    #![allow(clippy::unwrap_used)]\n}}\n"
                ),
            ),
            (
                "src/db.rs",
                "#! [expect(clippy::expect_used, reason = \"crate wide\")]\npub fn load() {}\n",
            ),
            ("src/hot.rs", ""),
        ],
    );
    assert_eq!(
        fixture.violations(RULES),
        [
            "crates/sigo-store/src/db.rs:1: production code must not declare #![expect(...)] for clippy::expect_used: put a #[expect(<lint>, reason = \"<proof>\")] on the single item that needs it, or remove the panic (ADR-0080, ADR-0096 section 5)",
            "crates/sigo-store/src/lib.rs:3: production code must not declare #[expect(...)] on a module for clippy::indexing_slicing: put a #[expect(<lint>, reason = \"<proof>\")] on the single item that needs it, or remove the panic (ADR-0080, ADR-0096 section 5)",
            "crates/sigo-store/src/lib.rs:6: production code must not declare #![allow(...)] for clippy::unwrap_used: put a #[expect(<lint>, reason = \"<proof>\")] on the single item that needs it, or remove the panic (ADR-0080, ADR-0096 section 5)",
        ]
    );
}

#[test]
fn local_expects_test_code_other_lints_and_literals_pass() {
    let fixture = store(
        "panic-lints-pass",
        &[
            (
                "src/lib.rs",
                &format!(
                    "{DOC}#![allow(dead_code)]\n#![deny(clippy::unwrap_used)]\n#![cfg_attr(test, allow(clippy::unwrap_used))]\n#[expect(clippy::expect_used, reason = \"static invariant\")]\npub fn load() -> &'static str {{ \"ok\" }}\n#[cfg(test)]\nmod tests {{\n    #![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]\n}}\n#[cfg(test)]\nmod lib_tests;\nconst TEXT: &str = \"#![allow(clippy::unwrap_used)]\";\n// #![allow(clippy::panic)]\n"
                ),
            ),
            ("src/lib_tests.rs", "#![allow(clippy::unwrap_used)]\n"),
            ("tests/db.rs", "#![allow(clippy::unwrap_used)]\n"),
        ],
    );
    assert_eq!(fixture.violations(RULES), Vec::<String>::new());
}
