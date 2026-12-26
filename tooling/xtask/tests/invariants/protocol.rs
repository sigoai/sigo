//! Generated `sigo_protocol` types stay out of client public APIs and `sigo-native`
//! (ADR-0087 section 10).

use crate::support::{Fixture, crate_manifest};
use xtask::Rule;

const RULES: &[Rule] = &[Rule::ProtocolLeakage];
const DOC: &str = "//! Fixture.\n";

fn client(name: &str, source: &str) -> Fixture {
    let fixture = Fixture::new(name);
    fixture.member("sigo-terminal-client", "").write(
        "crates/sigo-terminal-client/src/lib.rs",
        &format!("{DOC}{source}"),
    );
    fixture
}

#[test]
fn a_re_export_fails_with_its_line_and_fix() {
    let fixture = client(
        "protocol-reexport",
        "pub use sigo_protocol::TerminalEvent;\n",
    );
    assert_eq!(
        fixture.violations(RULES),
        [
            "crates/sigo-terminal-client/src/lib.rs:2: client crate 'sigo-terminal-client' must not re-export generated sigo_protocol types in its public API: re-export a domain type and convert at a private boundary (ADR-0087 section 10)"
        ]
    );
}

#[test]
fn public_signatures_fields_and_aliases_that_name_protocol_types_fail() {
    let fixture = client(
        "protocol-public",
        "use sigo_protocol::{TerminalEvent, v1::{self}, Frame as Wire};\npub fn handle(_event: sigo_protocol::TerminalEvent) {}\npub struct Wrapper(pub TerminalEvent);\npub enum Event { Raw(Wire) }\npub type Alias = v1::Snapshot;\npub struct Domain;\nimpl Domain {\n    pub fn raw(&self) -> Option<TerminalEvent> { None }\n}\n",
    );
    assert_eq!(
        fixture.violations(RULES),
        [
            "crates/sigo-terminal-client/src/lib.rs:3: client crate 'sigo-terminal-client' public fn must not expose generated sigo_protocol types: take and return domain types, and convert in a private or pub(crate) function (ADR-0087 section 10)",
            "crates/sigo-terminal-client/src/lib.rs:4: client crate 'sigo-terminal-client' public struct must not expose generated sigo_protocol types: take and return domain types, and convert in a private or pub(crate) function (ADR-0087 section 10)",
            "crates/sigo-terminal-client/src/lib.rs:5: client crate 'sigo-terminal-client' public enum must not expose generated sigo_protocol types: take and return domain types, and convert in a private or pub(crate) function (ADR-0087 section 10)",
            "crates/sigo-terminal-client/src/lib.rs:6: client crate 'sigo-terminal-client' public type must not expose generated sigo_protocol types: take and return domain types, and convert in a private or pub(crate) function (ADR-0087 section 10)",
            "crates/sigo-terminal-client/src/lib.rs:9: client crate 'sigo-terminal-client' public fn must not expose generated sigo_protocol types: take and return domain types, and convert in a private or pub(crate) function (ADR-0087 section 10)",
        ]
    );
}

#[test]
fn private_boundaries_bodies_and_service_clients_pass() {
    let fixture = client(
        "protocol-private",
        "use sigo_protocol::TerminalEvent;\npub struct DomainEvent { raw: TerminalEvent }\npub(crate) fn translate(_raw: TerminalEvent) -> DomainEvent { todo() }\nfn todo() -> DomainEvent { loop {} }\npub fn handle() -> u32 { let _ = sigo_protocol::VERSION; 0 }\nimpl From<TerminalEvent> for DomainEvent { fn from(raw: TerminalEvent) -> Self { Self { raw } } }\n#[cfg(test)]\npub fn fixture() -> TerminalEvent { todo!() }\n",
    );
    fixture.member("sigo-service-client", "").write(
        "crates/sigo-service-client/src/lib.rs",
        "//! Fixture.\npub use sigo_protocol::Request;\n",
    );
    assert_eq!(fixture.violations(RULES), Vec::<String>::new());
}

#[test]
fn sigo_native_never_names_the_protocol() {
    let fixture = Fixture::new("protocol-native");
    fixture
        .workspace_member("apps/desktop/ext/sigo-native")
        .write(
            "apps/desktop/ext/sigo-native/Cargo.toml",
            &crate_manifest("sigo-native", ""),
        )
        .write(
            "apps/desktop/ext/sigo-native/src/lib.rs",
            "//! Fixture.\nfn bad() {\n    let _ = sigo_protocol::VERSION;\n}\n",
        );
    assert_eq!(
        fixture.violations(RULES),
        [
            "apps/desktop/ext/sigo-native/src/lib.rs:3: generated protocol types (sigo_protocol) must never appear in sigo-native bindings: take the domain types from the client crate that owns the RPC (ADR-0087 section 10)"
        ]
    );
}

#[test]
fn only_protocol_and_rpc_generate_protobuf_in_production() {
    let fixture = Fixture::new("protocol-generation");
    fixture.member("prost-build", "");
    let generator = r#"[build-dependencies]
codegen = { package = "prost-build", path = "../prost-build" }
"#;
    for name in ["sigo-protocol", "sigo-rpc", "sigo-messages"] {
        fixture.member(name, generator);
    }
    fixture.member(
        "sigo-files",
        &generator.replace("build-dependencies", "dev-dependencies"),
    );
    let errors = fixture.violations(&[Rule::ProtocolGeneration]);
    assert_eq!(errors.len(), 1, "{errors:?}");
    assert!(errors[0].contains("sigo-messages/Cargo.toml:6"));
    assert!(errors[0].contains("sigo-protocol"));
}
