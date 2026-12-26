use std::fs;

use crate::live_preview::IssuedPreviewGrant;
use crate::relay_link::LinkedEnvironmentSnapshot;
use sigo_host_core::{LogRotationConfig, build_daemon_subscriber, daemon_log_path};
use sigo_notifications::{
    GatewayCredentialInput, LiveActivityKeyInput, PushPlatform, PushRegistrationInput, Recipient,
};
use sigo_types::id::DeviceId;
use sigo_types::time::UnixMs;
use sigo_workspace_replica::StoredReplicaCredential;

const SENTINEL: &str = "sentinel-daemon-credential";

fn sentinel<T: From<String>>() -> T {
    SENTINEL.to_owned().into()
}

fn credential_carriers() -> Vec<Box<dyn std::fmt::Debug>> {
    vec![
        Box::new(StoredReplicaCredential {
            bearer: sentinel(),
            account_id: "acc".parse().unwrap(),
            receipt_id: "receipt".parse().unwrap(),
        }),
        Box::new(PushRegistrationInput {
            registration: "a4500000-1111-4222-8333-444444444444".parse().unwrap(),
            encryption_key: sentinel(),
            token: sentinel(),
            platform: PushPlatform::Ios,
            done_only_when_away: false,
            live_activity: Some(LiveActivityKeyInput {
                installation: "a4500000-1111-4222-8333-555555555555".parse().unwrap(),
                display_key: sentinel(),
            }),
            gateway_credential: Some(GatewayCredentialInput {
                gateway: "https://push.example".to_owned(),
                credential: sentinel(),
            }),
        }),
        Box::new(Recipient {
            device: DeviceId::try_from("a".repeat(64)).unwrap(),
            registration: "a4500000-1111-4222-8333-444444444444".parse().unwrap(),
            encryption_key: sentinel(),
            token: sentinel(),
            platform: PushPlatform::Android,
            registered_at: UnixMs(1),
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
            environment_id: "env".parse().unwrap(),
            service_origin: "http://127.0.0.1".to_owned(),
            account_id: "acc".parse().unwrap(),
            linked_at: 1,
            ended: None,
            identity_pkcs8: Some(vec![0xA7; 4].into()),
            trusted_devices: 0,
        }
    );
    assert!(
        rendered.contains("identity_pkcs8: Some([REDACTED])"),
        "{rendered}"
    );
}
