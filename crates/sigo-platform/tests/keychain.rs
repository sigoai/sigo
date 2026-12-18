#![cfg(unix)]

use sigo_platform::keychain::{FakeKeychain, KeychainBackend, KeychainError};

fn store_replace_and_delete(keychain: &dyn KeychainBackend, service: &str, name: &str) {
    let read = || {
        let secret = keychain.get(service, name).unwrap();
        secret.map(|secret| secret.expose_secret().to_owned())
    };
    assert_eq!(read(), None);
    keychain.set(service, name, "secret-v1").unwrap();
    assert_eq!(read().as_deref(), Some("secret-v1"));
    keychain.set(service, name, "secret-v2").unwrap();
    assert_eq!(read().as_deref(), Some("secret-v2"));
    assert!(keychain.delete(service, name).unwrap());
    assert_eq!(read(), None);
    assert!(!keychain.delete(service, name).unwrap());
}

#[cfg(target_os = "macos")]
#[test]
fn system_keychain_stores_replaces_and_deletes_a_secret() {
    use std::time::{SystemTime, UNIX_EPOCH};

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let name = format!("test-{}-{nanos}", std::process::id());
    let keychain = sigo_platform::keychain::SystemKeychain;
    store_replace_and_delete(&keychain, "sh.sigo.cli.unit-test", &name);
}

#[test]
fn fake_keychain_behaves_like_the_system_store() {
    store_replace_and_delete(&FakeKeychain::default(), "service", "name");
}

#[test]
fn failing_fake_refuses_every_call() {
    let error = KeychainError::AccessDenied("locked".to_owned());
    let keychain = FakeKeychain::failing(error.clone());
    assert_eq!(keychain.get("s", "n").unwrap_err(), error);
    assert_eq!(keychain.set("s", "n", "v").unwrap_err(), error);
    assert_eq!(keychain.delete("s", "n").unwrap_err(), error);
}
