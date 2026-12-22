//! The macOS-specific crate set for the CI plan (ADR-0096 sections 4 and 7).

use crate::support::Fixture;

#[test]
fn macos_cfg_in_any_source_or_a_macos_target_dependency_marks_a_crate() {
    let fixture = Fixture::new("macos-set");
    fixture
        .member("sigo-platform", "")
        .write(
            "crates/sigo-platform/src/lib.rs",
            "//! Fixture.\n#[cfg(target_os = \"macos\")]\nmod apple {}\n",
        )
        .member(
            "sigo-native",
            "[target.'cfg(target_os = \"macos\")'.dependencies]\nsigo-types.workspace = true\n",
        )
        .member("sigo-vt", "")
        .write(
            "crates/sigo-vt/tests/render.rs",
            "#[test]\nfn renders() {\n    if cfg!(not(target_os = \"macos\")) {}\n}\n",
        )
        .member("sigo-store", "")
        .write(
            "crates/sigo-store/src/lib.rs",
            "//! Mentions target_os = \"macos\" only in prose.\n// #[cfg(target_os = \"macos\")]\npub const CFG: &str = \"target_os = \\\"macos\\\"\";\n",
        )
        .member("sigo-daemon", "")
        .write(
            "crates/sigo-daemon/src/lib.rs",
            "//! Fixture.\n#[cfg(target_os = \"linux\")]\nmod linux {}\n",
        );
    assert_eq!(
        xtask::macos_crates(fixture.root()),
        Ok(vec![
            "sigo-native".to_owned(),
            "sigo-platform".to_owned(),
            "sigo-vt".to_owned(),
        ])
    );
}
