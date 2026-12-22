//! Manifest governance: workspace lints and workspace dependency inheritance (ADR-0080).

use crate::support::Fixture;
use xtask::Rule;

const RULES: &[Rule] = &[Rule::Manifests];

#[test]
fn a_member_inheriting_lints_and_dependencies_passes() {
    let fixture = Fixture::new("manifest-passes");
    fixture.member(
        "sigo-store",
        "[dependencies]\nsigo-types = { workspace = true, features = [] }\n\n[dev-dependencies.sigo-types]\nworkspace = true\n",
    );
    assert_eq!(fixture.violations(RULES), Vec::<String>::new());
}

#[test]
fn a_member_without_workspace_lints_fails_at_its_manifest() {
    let fixture = Fixture::new("manifest-lints");
    fixture
        .write(
            "crates/sigo-store/Cargo.toml",
            "[package]\nname = \"sigo-store\"\nversion = \"0.1.0\"\nedition = \"2024\"\n\n[lints.clippy]\nunwrap_used = \"deny\"\n",
        )
        .write("crates/sigo-store/src/lib.rs", "//! Fixture.\n");
    assert_eq!(
        fixture.violations(RULES),
        [
            "crates/sigo-store/Cargo.toml:6: crate 'sigo-store' must declare `[lints] workspace = true` (and no other lint table) so the workspace lint set applies (ADR-0080)"
        ]
    );
}

#[test]
fn dependencies_that_do_not_inherit_fail_with_their_line() {
    let fixture = Fixture::new("manifest-dependencies");
    fixture
        .write(
            "vendor/helper/Cargo.toml",
            "[package]\nname = \"helper\"\nversion = \"0.1.0\"\nedition = \"2024\"\n\n[lints]\nworkspace = true\n",
        )
        .write("vendor/helper/src/lib.rs", "")
        .member(
            "sigo-store",
            "[dependencies]\nhelper = { path = \"../../vendor/helper\" }\n\n[target.'cfg(unix)'.build-dependencies]\nhelper = { path = \"../../vendor/helper\" }\n",
        );
    let inherit = "dependency 'helper' must inherit from [workspace.dependencies]: declare `helper = { workspace = true }` and move its version or path to the root Cargo.toml (ADR-0080)";
    assert_eq!(
        fixture.violations(RULES),
        [
            format!("crates/sigo-store/Cargo.toml:6: {inherit}"),
            format!("crates/sigo-store/Cargo.toml:9: {inherit}"),
        ]
    );
}

#[test]
fn every_workspace_member_is_governed() {
    let fixture = Fixture::new("manifest-every-member");
    fixture
        .workspace_member("tooling/xtask")
        .write(
            "tooling/xtask/Cargo.toml",
            "[package]\nname = \"xtask\"\nversion = \"0.1.0\"\nedition = \"2024\"\n",
        )
        .write("tooling/xtask/src/main.rs", "fn main() {}\n");
    assert_eq!(
        fixture.violations(RULES),
        [
            "tooling/xtask/Cargo.toml:1: crate 'xtask' must declare `[lints] workspace = true` (and no other lint table) so the workspace lint set applies (ADR-0080)"
        ]
    );
}
