//! Layer 3 and 4 crate roots expose a minimal facade (ADR-0103).

use crate::support::Fixture;
use xtask::Rule;

const RULES: &[Rule] = &[Rule::FacadeEncapsulation];

#[test]
fn public_store_and_rpc_modules_fail_with_their_line_and_fix() {
    for (name, layer) in [
        ("sigo-inbox", 3),
        ("sigo-environment", 4),
        ("sigo-shell-client", 4),
    ] {
        let fixture = Fixture::new(&format!("facade-{name}"));
        let path = format!("crates/{name}/src/lib.rs");
        fixture.member(name, "").write(
            &path,
            r"//! Fixture.
pub mod store;
pub mod rpc { pub fn open() {} }
pub use crate::internal::store as storage;
pub use crate::internal::rpc::{self as transport, Client};
",
        );
        let errors = fixture.violations(RULES);
        assert_eq!(errors.len(), 4, "{errors:?}");
        for (index, error) in errors.iter().enumerate() {
            assert!(error.starts_with(&format!("{path}:{}: Layer {layer}", index + 2)));
            assert!(error.contains("keep it private"));
        }
    }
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
        .member("sigo-environment", "")
        .write("crates/sigo-environment/src/lib.rs", "mod store; mod rpc; pub use store::State; pub use rpc::Client as Api;")
        .member("sigo-store", "")
        .write("crates/sigo-store/src/lib.rs", "//! Fixture.\npub mod store;\n")
        .member("sigo-daemon", "")
        .write("crates/sigo-daemon/src/lib.rs", "//! Fixture.\npub mod rpc;\n");
    assert_eq!(fixture.violations(RULES), Vec::<String>::new());
}
