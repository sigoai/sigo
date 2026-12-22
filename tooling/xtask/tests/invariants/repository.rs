//! The repository itself follows every rule.

use std::path::Path;

use xtask::Rule;

fn repository() -> &'static Path {
    Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."))
}

#[test]
fn the_repository_follows_every_rule() {
    let violations: Vec<String> = xtask::invariants(repository(), Rule::ALL)
        .iter()
        .map(ToString::to_string)
        .collect();
    assert_eq!(violations, Vec::<String>::new());
}

#[test]
fn the_repository_macos_set_holds_the_appkit_crates_only() {
    let crates = xtask::macos_crates(repository()).unwrap();
    for name in ["sigo-native", "sigo-platform"] {
        assert!(
            crates.iter().any(|c| c == name),
            "{name} missing from {crates:?}"
        );
    }
    for name in ["sigo-types", "sigo-channel", "xtask"] {
        assert!(!crates.iter().any(|c| c == name), "{name} in {crates:?}");
    }
}
