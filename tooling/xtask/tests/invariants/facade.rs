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

#[test]
fn indirect_aliases_follow_the_defining_module_across_files() {
    let fixture = Fixture::new("facade-indirect");
    fixture
        .member("sigo-environment", "")
        .write(
            "crates/sigo-environment/src/lib.rs",
            r"
mod internal;
mod api { pub use super::internal::storage as data; }
pub use crate::internal::transport as api_transport;
pub use self::api::data;
pub use internal::Client;
pub use internal::transport::Service;
pub use internal::gateway::data as alias;
pub use internal::gateway as public_api;
",
        )
        .write(
            "crates/sigo-environment/src/internal/mod.rs",
            r"
pub mod rpc { pub struct Service; }
pub use self::rpc::{self as transport, Service as Client};
pub mod nested;
pub use nested::data as storage;
pub use nested as gateway;
",
        )
        .write(
            "crates/sigo-environment/src/internal/nested.rs",
            r"
pub mod store {}
pub use self::store as data;
",
        );
    let errors = fixture.violations(RULES);
    assert_eq!(errors.len(), 4, "{errors:?}");
    assert!(errors[0].contains("lib.rs:4:") && errors[0].contains("'rpc'"));
    assert!(errors[1].contains("lib.rs:5:") && errors[1].contains("'store'"));
    assert!(errors[2].contains("lib.rs:8:") && errors[2].contains("'store'"));
    assert!(errors[3].contains("lib.rs:9:") && errors[3].contains("'store'"));
}

#[test]
fn glob_exports_follow_aliases_but_keep_individual_items_available() {
    let fixture = Fixture::new("facade-glob");
    fixture.member("sigo-inbox", "").write(
        "crates/sigo-inbox/src/lib.rs",
        r"
mod internal {
    pub mod rpc { pub struct Client; }
    pub use self::rpc as transport;
}
mod safe {
    pub struct Transport;
    pub use super::internal::rpc::Client;
}
pub use safe::Transport;
pub use internal::*;
",
    );
    let errors = fixture.violations(RULES);
    assert_eq!(errors.len(), 1, "{errors:?}");
    assert!(errors[0].contains("lib.rs:11:") && errors[0].contains("'rpc'"));
}
