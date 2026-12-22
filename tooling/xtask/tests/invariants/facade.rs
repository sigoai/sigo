//! Layer 3 crate roots expose a minimal facade (ADR-0082).

use crate::support::Fixture;
use xtask::Rule;

const RULES: &[Rule] = &[Rule::FacadeEncapsulation];

#[test]
fn a_layer_3_root_exporting_store_or_rpc_fails_with_its_line_and_fix() {
    let fixture = Fixture::new("facade-fail");
    fixture.member("sigo-inbox", "").write(
        "crates/sigo-inbox/src/lib.rs",
        "//! Fixture.\npub mod store;\npub mod rpc {\n    pub fn open() {}\n}\n",
    );
    assert_eq!(
        fixture.violations(RULES),
        [
            "crates/sigo-inbox/src/lib.rs:2: Layer 3 crate lib.rs must not export 'pub mod store': make the module private and re-export a minimal facade from lib.rs (ADR-0082)",
            "crates/sigo-inbox/src/lib.rs:3: Layer 3 crate lib.rs must not export 'pub mod rpc': make the module private and re-export a minimal facade from lib.rs (ADR-0082)",
        ]
    );
}

#[test]
fn private_modules_facades_and_other_layers_pass() {
    let fixture = Fixture::new("facade-pass");
    fixture
        .member("sigo-inbox", "")
        .write(
            "crates/sigo-inbox/src/lib.rs",
            "//! Fixture.\nmod store;\npub(crate) mod rpc;\npub mod settings;\npub fn schema_plan() {}\n#[cfg(test)]\npub mod store_tests {}\n",
        )
        .member("sigo-store", "")
        .write("crates/sigo-store/src/lib.rs", "//! Fixture.\npub mod store;\n")
        .member("sigo-daemon", "")
        .write("crates/sigo-daemon/src/lib.rs", "//! Fixture.\npub mod rpc;\n");
    assert_eq!(fixture.violations(RULES), Vec::<String>::new());
}
