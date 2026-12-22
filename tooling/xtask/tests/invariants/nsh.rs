//! One NSH version across `nsh.json`, the workspace pins and both locks (ADR-0097 section 2).

use crate::support::{Fixture, lock};
use xtask::Rule;

const RULES: &[Rule] = &[Rule::NshVersion];

const PINS: &str = "nsh-core = \"=0.10.1\"\nnsh-platform-macos = { version = \"=0.10.1\", default-features = false }\n";

/// A fixture where every NSH version agrees on 0.10.1; tests replace one place.
fn fixture(name: &str) -> Fixture {
    let fixture = Fixture::new(name);
    fixture
        .workspace_dependencies(PINS)
        .write(
            "apps/desktop/nsh.json",
            "{\n  \"name\": \"Sigo\",\n  \"nsh\": \"=0.10.1\"\n}\n",
        )
        .write(
            "Cargo.lock",
            &lock(
                &[("libc", "0.2.180"), ("nsh-core", "0.10.1")],
                &["sigo-types"],
            ),
        )
        .write(
            "apps/desktop/Cargo.lock",
            &lock(
                &[("nsh-core", "0.10.1"), ("nsh-js", "0.10.1")],
                &["nsh-app-sigo-native-hack"],
            ),
        );
    fixture
}

#[test]
fn agreeing_versions_pass() {
    assert_eq!(fixture("nsh-pass").violations(RULES), Vec::<String>::new());
}

#[test]
fn an_open_range_in_nsh_json_fails() {
    let fixture = fixture("nsh-range");
    fixture.write(
        "apps/desktop/nsh.json",
        "{\n  \"name\": \"Sigo\",\n  \"nsh\": \"^0.10\"\n}\n",
    );
    assert_eq!(
        fixture.violations(RULES),
        [
            "apps/desktop/nsh.json:3: \"nsh\" must pin an exact version like \"=0.10.1\", got \"^0.10\": set the exact version CI installs (ADR-0097 section 2)"
        ]
    );
}

#[test]
fn a_workspace_pin_that_differs_fails_at_its_line() {
    let fixture = fixture("nsh-pin");
    fixture.write("apps/desktop/nsh.json", "{\n  \"nsh\": \"=0.10.2\"\n}\n");
    fixture.write("Cargo.lock", &lock(&[], &[]));
    fixture.write("apps/desktop/Cargo.lock", &lock(&[], &[]));
    assert_eq!(
        fixture.violations(RULES),
        [
            "Cargo.toml:14: workspace dependency 'nsh-core' requires \"=0.10.1\" but apps/desktop/nsh.json pins NSH \"=0.10.2\": set it to \"=0.10.2\" (ADR-0097 section 2)",
            "Cargo.toml:15: workspace dependency 'nsh-platform-macos' requires \"=0.10.1\" but apps/desktop/nsh.json pins NSH \"=0.10.2\": set it to \"=0.10.2\" (ADR-0097 section 2)",
        ]
    );
}

#[test]
fn a_locked_nsh_crate_that_differs_fails_in_either_lock() {
    let fixture = fixture("nsh-lock");
    fixture
        .write("Cargo.lock", &lock(&[("nsh-core", "0.10.0")], &[]))
        .write(
            "apps/desktop/Cargo.lock",
            &lock(&[("nsh-core", "0.10.1"), ("nsh-js", "0.9.0")], &[]),
        );
    assert_eq!(
        fixture.violations(RULES),
        [
            "Cargo.lock:3: locks 'nsh-core' 0.10.0 but apps/desktop/nsh.json pins NSH \"=0.10.1\": run `cargo update -p nsh-core --precise 0.10.1` (ADR-0097 section 2)",
            "apps/desktop/Cargo.lock:8: locks 'nsh-js' 0.9.0 but apps/desktop/nsh.json pins NSH \"=0.10.1\": run `cargo update --manifest-path apps/desktop/.nsh/rust-describe/Cargo.toml -p nsh-js --precise 0.10.1` and copy that lock to apps/desktop/Cargo.lock (ADR-0097 section 2)",
        ]
    );
}

#[test]
fn pins_without_nsh_json_fail() {
    let fixture = Fixture::new("nsh-missing");
    fixture.workspace_dependencies(PINS);
    assert_eq!(
        fixture.violations(RULES),
        [
            "apps/desktop/nsh.json:1: cannot read apps/desktop/nsh.json, the single source of the NSH version, while Cargo.toml pins NSH crates: restore it with \"nsh\": \"=X.Y.Z\" (ADR-0097 section 2)"
        ]
    );
}

#[test]
fn a_workspace_without_nsh_has_nothing_to_agree_on() {
    assert_eq!(
        Fixture::new("nsh-none").violations(RULES),
        Vec::<String>::new()
    );
}
