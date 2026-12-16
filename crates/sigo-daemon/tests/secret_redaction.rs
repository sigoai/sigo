use std::fs;

use sigo_daemon::live_preview::IssuedPreviewGrant;
use sigo_daemon::logging::{LogRotationConfig, build_daemon_subscriber, daemon_log_path};
use sigo_daemon::loopback::{LOCAL_CREDENTIAL_FILE, LocalOwnerAuth, LocalOwnerInfo};
use sigo_daemon::notifications::crypto::PushPlatform;
use sigo_daemon::notifications::store::{
    GatewayCredentialInput, LiveActivityKeyInput, PushRegistrationInput, Recipient,
};
use sigo_daemon::relay_link::LinkedEnvironmentSnapshot;
use sigo_daemon::workspace_replica::StoredReplicaCredential;

const SENTINEL: &str = "sentinel-daemon-credential";

fn sentinel<T: From<String>>() -> T {
    SENTINEL.to_owned().into()
}

fn credential_carriers() -> Vec<Box<dyn std::fmt::Debug>> {
    vec![
        Box::new(LocalOwnerInfo {
            origin: "http://127.0.0.1:1".to_owned(),
            secret: sentinel(),
        }),
        Box::new(StoredReplicaCredential {
            bearer: sentinel(),
            account_id: "acc".to_owned(),
            receipt_id: "receipt".to_owned(),
        }),
        Box::new(PushRegistrationInput {
            registration: "reg".to_owned(),
            encryption_key: sentinel(),
            token: sentinel(),
            platform: PushPlatform::Ios,
            done_only_when_away: false,
            live_activity: Some(LiveActivityKeyInput {
                installation: "install".to_owned(),
                display_key: sentinel(),
            }),
            gateway_credential: Some(GatewayCredentialInput {
                gateway: "https://push.example".to_owned(),
                credential: sentinel(),
            }),
        }),
        Box::new(Recipient {
            device: "dev".to_owned(),
            registration: "reg".to_owned(),
            encryption_key: sentinel(),
            token: sentinel(),
            platform: PushPlatform::Android,
            registered_at: 1,
            done_only_when_away: false,
        }),
        Box::new(IssuedPreviewGrant {
            grant_token: sentinel(),
            redeem_path: sentinel(),
            preview_origin: None,
            expires_at: 1,
        }),
    ]
}

#[test]
fn credential_carriers_render_only_redacted_in_debug_and_logs() {
    let state = std::env::temp_dir().join(format!("sigo-redaction-{}", uuid::Uuid::new_v4()));
    let subscriber =
        build_daemon_subscriber(LogRotationConfig::for_state_dir(&state), Some("trace")).unwrap();
    tracing::subscriber::with_default(subscriber, || {
        for carrier in credential_carriers() {
            let rendered = format!("{carrier:?} {carrier:#?}");
            assert!(!rendered.contains(SENTINEL), "{rendered}");
            assert!(rendered.contains("[REDACTED]"), "{rendered}");
            tracing::info!(value = ?carrier, "credential carrier");
        }
    });
    let log = fs::read_to_string(daemon_log_path(&state)).unwrap();
    assert!(log.contains("credential carrier"));
    assert!(!log.contains(SENTINEL), "{log}");
    let _ = fs::remove_dir_all(&state);
}

#[test]
fn environment_identity_key_debug_is_redacted() {
    let rendered = format!(
        "{:?}",
        LinkedEnvironmentSnapshot {
            environment_id: "env".to_owned(),
            service_origin: "http://127.0.0.1".to_owned(),
            account_id: "acc".to_owned(),
            linked_at: 1,
            unlinked_at: None,
            identity_pkcs8: Some(vec![0xA7; 4].into()),
            trusted_devices: 0,
        }
    );
    assert!(
        rendered.contains("identity_pkcs8: Some([REDACTED])"),
        "{rendered}"
    );
}

#[test]
fn published_local_credential_keeps_its_file_format() {
    let state = std::env::temp_dir().join(format!("sigo-owner-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&state).unwrap();
    let secret = "A".repeat(43);
    let auth = LocalOwnerAuth::new(state.clone(), secret.clone().into()).unwrap();
    auth.publish("http://127.0.0.1:4242").unwrap();
    assert_eq!(
        fs::read_to_string(state.join(LOCAL_CREDENTIAL_FILE)).unwrap(),
        format!(r#"{{"origin":"http://127.0.0.1:4242","secret":"{secret}"}}"#)
    );
    let _ = fs::remove_dir_all(&state);
}
