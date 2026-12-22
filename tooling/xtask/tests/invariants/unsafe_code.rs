//! `expect(unsafe_code)` appears only at the unsafe quarantine (ADR-0096 section 3).

use crate::support::{Fixture, crate_manifest};
use xtask::Rule;

const RULES: &[Rule] = &[Rule::UnsafeAllowlist];
const EXPECT: &str = "expect(unsafe_code, reason = \"quarantine\")";
const FIX: &str = "move the unsafe code into crates/sigo-platform behind a safe function and call that; a new quarantine needs an ADR decision and an entry in ALLOWLIST in tooling/xtask/src/rules/unsafe_code.rs (ADR-0096 section 3)";

/// The quarantine as the repository declares it.
fn quarantine(name: &str) -> Fixture {
    let fixture = Fixture::new(name);
    fixture
        .member("sigo-platform", "")
        .write(
            "crates/sigo-platform/src/lib.rs",
            &format!("//! Fixture.\n#![{EXPECT}]\n"),
        )
        .member("sigo-vt-sys", "")
        .write(
            "crates/sigo-vt-sys/src/lib.rs",
            &format!("//! Fixture.\n#![{EXPECT}]\n"),
        )
        .member("sigo", "")
        .write(
            "crates/sigo/src/main.rs",
            &format!("#![cfg_attr(all(target_os = \"linux\", target_env = \"musl\"), {EXPECT})]\nfn main() {{}}\n"),
        )
        .workspace_member("apps/desktop/ext/sigo-native")
        .write(
            "apps/desktop/ext/sigo-native/Cargo.toml",
            &crate_manifest("sigo-native", ""),
        )
        .write(
            "apps/desktop/ext/sigo-native/src/lib.rs",
            &format!("//! Fixture.\n#[cfg(target_os = \"macos\")]\n#[{EXPECT}]\nmod appkit;\n"),
        )
        .write("apps/desktop/ext/sigo-native/src/appkit.rs", "");
    fixture
}

#[test]
fn the_quarantine_passes() {
    assert_eq!(
        quarantine("unsafe-pass").violations(RULES),
        Vec::<String>::new()
    );
}

#[test]
fn an_expect_outside_the_quarantine_fails_with_its_line_and_fix() {
    let fixture = quarantine("unsafe-outside");
    fixture
        .member("sigo-store", "")
        .write(
            "crates/sigo-store/src/lib.rs",
            &format!("//! Fixture.\n#![{EXPECT}]\n"),
        )
        .write(
            "crates/sigo-platform/src/lib.rs",
            &format!("//! Fixture.\n#![{EXPECT}]\n#[{EXPECT}]\nmod raw {{}}\n"),
        )
        .write(
            "crates/sigo-store/tests/ffi.rs",
            &format!("#[test]\n#[{EXPECT}]\nfn calls_c() {{}}\n"),
        )
        .write(
            "apps/desktop/ext/sigo-native/src/lib.rs",
            &format!("//! Fixture.\n#[{EXPECT}]\nmod appkit;\n#[{EXPECT}]\nmod web_surface;\n"),
        )
        .write("apps/desktop/ext/sigo-native/src/web_surface.rs", "");
    let only = format!(
        "`expect(unsafe_code)` is allowed only at the unsafe quarantine (the sigo-platform and sigo-vt-sys crate roots, the sigo-native `appkit` module, the musl allocator in crates/sigo/src/main.rs): {FIX}"
    );
    assert_eq!(
        fixture.violations(RULES),
        [
            format!("apps/desktop/ext/sigo-native/src/lib.rs:4: {only}"),
            format!("crates/sigo-platform/src/lib.rs:3: {only}"),
            format!("crates/sigo-store/src/lib.rs:2: {only}"),
            format!("crates/sigo-store/tests/ffi.rs:2: {only}"),
        ]
    );
}

#[test]
fn allow_is_rejected_even_at_the_quarantine() {
    let fixture = quarantine("unsafe-allow");
    fixture.write(
        "crates/sigo-vt-sys/src/lib.rs",
        "//! Fixture.\n#![allow(unsafe_code, reason = \"quarantine\")]\n",
    );
    assert_eq!(
        fixture.violations(RULES),
        [format!(
            "crates/sigo-vt-sys/src/lib.rs:2: `allow(unsafe_code)` is not allowed: the quarantine uses `expect(unsafe_code, reason = \"...\")` so a stale opt-in fails the build; {FIX}"
        )]
    );
}
