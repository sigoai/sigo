use sigo_bots::{ResolvedBrainTarget, SnapshotKeyMaterial, load_or_create_snapshot_key};
use sigo_routines::{WebhookEndpointRecord, generate_webhook_crypto_material};

/// The version of the read snapshots that this build publishes.
const CURRENT: u32 = sigo_protocol::BOT_CONVERSATION_PROTOCOL_VERSION;

const SENTINEL: &str = "sentinel-runtime-credential";

fn assert_redacted(value: &impl std::fmt::Debug) {
    let rendered = format!("{value:?} {value:#?}");
    assert!(!rendered.contains(SENTINEL), "{rendered}");
    assert!(rendered.contains("[REDACTED]"), "{rendered}");
}

fn sentinel<T: From<String>>() -> T {
    SENTINEL.to_owned().into()
}

#[test]
fn runtime_provider_target_secret_never_renders() {
    assert_redacted(&ResolvedBrainTarget::HttpApi {
        credential_id: "cred_1".parse().unwrap(),
        provider: "openai".to_owned(),
        protocol: "openai-chat".to_owned(),
        base_url: "http://127.0.0.1".to_owned(),
        api_key: sentinel(),
        model_id: "m".parse().unwrap(),
        sees_images: false,
    });
}

#[test]
fn routine_webhook_secrets_never_render() {
    assert_redacted(&WebhookEndpointRecord {
        route_id: "route".parse().unwrap(),
        routine_id: "routine".parse().unwrap(),
        bot_id: "bot".parse().unwrap(),
        environment_id: "env".parse().unwrap(),
        token_hash: "hash".to_owned(),
        url_origin: "http://127.0.0.1".to_owned(),
        ingress_public_key: "public".to_owned(),
        ingress_private_key_pkcs8_b64: sentinel(),
        hmac_secret: Some(sentinel()),
        hmac_header: None,
        hmac_algorithm: "sha256".to_owned(),
        relay_registered: false,
    });
    let material = generate_webhook_crypto_material().unwrap();
    let rendered = format!("{material:?}");
    assert!(rendered.contains("raw_token: [REDACTED]"), "{rendered}");
    assert!(
        rendered.contains("ingress_private_key_pkcs8_b64: [REDACTED]"),
        "{rendered}"
    );
}

#[tokio::test]
async fn snapshot_key_is_redacted_in_debug_and_keeps_its_file_format() {
    assert_redacted(&SnapshotKeyMaterial {
        key_id: "skey_1".parse().unwrap(),
        key_base64_url: sentinel(),
    });

    let dir = std::env::temp_dir().join(format!("sigo-snapshot-key-{}", uuid::Uuid::new_v4()));
    let created = load_or_create_snapshot_key(&dir, 0).await.unwrap();
    let raw = std::fs::read_to_string(dir.join("snapshot-key.json")).unwrap();
    let parsed: serde_json::Value = serde_json::from_str(&raw).unwrap();
    let key = parsed["keyBase64Url"].as_str().unwrap();
    assert_eq!(key.len(), 43);
    assert_eq!(
        raw,
        format!(
            "{{\n  \"keyId\": \"{}\",\n  \"keyBase64Url\": \"{key}\",\n  \"revocationEpoch\": 0,\n  \"published\": false,\n  \"snapshotVersion\": {CURRENT}\n}}\n",
            created.material.key_id
        )
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn an_idle_upgrade_republishes_snapshots_without_replacing_the_key() {
    let dir = std::env::temp_dir().join(format!("sigo-snapshot-key-{}", uuid::Uuid::new_v4()));
    let original = load_or_create_snapshot_key(&dir, 3).await.unwrap();
    let path = dir.join("snapshot-key.json");
    let mut file: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    file["published"] = serde_json::json!(true);
    for version in [None, Some(CURRENT - 1), Some(CURRENT)] {
        if let Some(version) = version {
            file["snapshotVersion"] = serde_json::json!(version);
        } else {
            file.as_object_mut().unwrap().remove("snapshotVersion");
        }
        std::fs::write(&path, file.to_string()).unwrap();
        let restored = load_or_create_snapshot_key(&dir, 3).await.unwrap();
        assert_eq!(restored.material.key_id, original.material.key_id);
        assert_eq!(restored.published, version == Some(CURRENT));
    }
    std::fs::remove_dir_all(dir).unwrap();
}
