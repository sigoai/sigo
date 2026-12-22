//! The root and Desktop locks resolve every shared semver-compatible line alike (ADR-0096 section 1).

use crate::support::{Fixture, lock};
use xtask::Rule;

const RULES: &[Rule] = &[Rule::LockAgreement];

fn fixture(name: &str, root: &str, desktop: &str) -> Fixture {
    let fixture = Fixture::new(name);
    fixture
        .write("apps/desktop/nsh.json", "{\n  \"nsh\": \"=0.10.1\"\n}\n")
        .write("Cargo.lock", root)
        .write("apps/desktop/Cargo.lock", desktop);
    fixture
}

#[test]
fn shared_lines_that_agree_pass_and_extra_lines_are_free() {
    let fixture = fixture(
        "locks-pass",
        // The root may hold crates Desktop never links.
        &lock(
            &[
                ("libc", "0.2.180"),
                ("thiserror", "2.0.17"),
                ("sigo-only", "1.0.0"),
            ],
            &["sigo-types"],
        ),
        // Desktop may hold older majors that only NSH uses, and its own path crates.
        &lock(
            &[
                ("libc", "0.2.180"),
                ("thiserror", "1.0.69"),
                ("thiserror", "2.0.17"),
            ],
            &["sigo-types", "nsh-app-sigo-native-hack"],
        ),
    );
    assert_eq!(fixture.violations(RULES), Vec::<String>::new());
}

#[test]
fn a_shared_line_that_resolves_differently_fails_at_both_locations() {
    let fixture = fixture(
        "locks-drift",
        &lock(&[("libc", "0.2.177"), ("syn", "2.0.119")], &[]),
        &lock(&[("syn", "2.0.119"), ("libc", "0.2.180")], &[]),
    );
    assert_eq!(
        fixture.violations(RULES),
        [
            "apps/desktop/Cargo.lock:8: 'libc' 0.2 resolves to 0.2.180 here but to 0.2.177 in Cargo.lock:3: both locks must resolve each shared semver-compatible line alike; run `cargo update -p libc@0.2.177 --precise 0.2.180` at the root, or `cargo update --manifest-path apps/desktop/.nsh/rust-describe/Cargo.toml -p libc@0.2.180 --precise 0.2.177` and copy that lock to apps/desktop/Cargo.lock (ADR-0096 section 1)"
        ]
    );
}

#[test]
fn zero_major_lines_compare_by_minor_and_patch() {
    let fixture = fixture(
        "locks-zero",
        &lock(&[("wasm-bindgen", "0.2.129"), ("tiny", "0.0.3")], &[]),
        // 0.3 is a different line from 0.2, and 0.0.4 from 0.0.3: no shared line, no drift.
        &lock(&[("wasm-bindgen", "0.3.0"), ("tiny", "0.0.4")], &[]),
    );
    assert_eq!(fixture.violations(RULES), Vec::<String>::new());
}

#[test]
fn a_missing_desktop_lock_fails() {
    let fixture = Fixture::new("locks-missing");
    fixture
        .write("apps/desktop/nsh.json", "{\n  \"nsh\": \"=0.10.1\"\n}\n")
        .write("Cargo.lock", &lock(&[], &[]));
    assert_eq!(
        fixture.violations(RULES),
        [
            "apps/desktop/Cargo.lock:1: the committed Desktop lock is missing: run `pnpm --filter @sigo/desktop check`, which writes it, and commit it (ADR-0096 section 1)"
        ]
    );
}

#[test]
fn a_workspace_without_desktop_has_no_second_lock() {
    assert_eq!(
        Fixture::new("locks-none").violations(RULES),
        Vec::<String>::new()
    );
}
