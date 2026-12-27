use sigo_channel::handshake::{KeySelection, StaticEnvironmentKey};

#[test]
fn static_environment_key_debug_redacts_the_private_scalar() {
    let key = StaticEnvironmentKey {
        environment_id: "env-1".parse().unwrap(),
        public_key: [4; 65],
        private_scalar: [0xA7; 32].into(),
    };
    let rendered = format!("{key:?} {:?}", KeySelection::EnvironmentKey(key.clone()));
    assert!(
        rendered.contains("private_scalar: [REDACTED]"),
        "{rendered}"
    );
    assert!(!rendered.contains("167"), "{rendered}");
}
