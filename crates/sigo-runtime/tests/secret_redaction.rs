use sigo_runtime::connectors::ConnectorVault;
use sigo_runtime::connectors::http::generate_pkce_pair;
use sigo_runtime::connectors::store::StoredConnectionSecret;
use sigo_runtime::model_access::store::SaveCredentialInput;
use sigo_runtime::routines::crypto::generate_webhook_crypto_material;
use sigo_runtime::routines::store::WebhookEndpointRecord;
use sigo_runtime::snapshots::crypto::{SnapshotKeyMaterial, load_or_create_snapshot_key};
use sigo_runtime::turns::provider::ResolvedBrainTarget;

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
fn model_credentials_never_render() {
    assert_redacted(&SaveCredentialInput {
        provider: "openai".to_owned(),
        mode: "api_key".to_owned(),
        api_key: sentinel(),
        base_url: None,
        status: "ready".to_owned(),
        checked_at: None,
        region: None,
        protocol: None,
        now_ms: 1,
    });
    assert_redacted(&ResolvedBrainTarget::HttpApi {
        credential_id: "cred_1".to_owned(),
        provider: "openai".to_owned(),
        protocol: "openai-chat".to_owned(),
        base_url: "http://127.0.0.1".to_owned(),
        api_key: sentinel(),
        model_id: "m".to_owned(),
    });
}

#[test]
fn connector_credentials_and_vault_key_never_render() {
    assert_redacted(&StoredConnectionSecret {
        access_token: Some(sentinel()),
        refresh_token: Some(sentinel()),
        token_type: Some("Bearer".to_owned()),
        expires_at: None,
        bearer_token: Some(sentinel()),
    });
    assert!(format!("{:?}", generate_pkce_pair().unwrap()).contains("code_verifier: [REDACTED]"));

    let vault = ConnectorVault::from_bytes(&[0xA7; 32]).unwrap();
    let rendered = format!("{vault:?}");
    assert!(rendered.contains("[REDACTED]"), "{rendered}");
    assert!(!rendered.contains("167"), "{rendered}");
}

#[test]
fn routine_webhook_secrets_never_render() {
    assert_redacted(&WebhookEndpointRecord {
        route_id: "route".to_owned(),
        routine_id: "routine".to_owned(),
        bot_id: "bot".to_owned(),
        environment_id: "env".to_owned(),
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

#[test]
fn snapshot_key_is_redacted_in_debug_and_keeps_its_file_format() {
    assert_redacted(&SnapshotKeyMaterial {
        key_id: "skey_1".to_owned(),
        key_base64_url: sentinel(),
    });

    let dir = std::env::temp_dir().join(format!("sigo-snapshot-key-{}", uuid::Uuid::new_v4()));
    let created = load_or_create_snapshot_key(&dir).unwrap();
    let raw = std::fs::read_to_string(dir.join("snapshot-key.json")).unwrap();
    let parsed: serde_json::Value = serde_json::from_str(&raw).unwrap();
    let key = parsed["keyBase64Url"].as_str().unwrap();
    assert_eq!(key.len(), 43);
    assert_eq!(
        raw,
        format!(
            "{{\n  \"keyId\": \"{}\",\n  \"keyBase64Url\": \"{key}\"\n}}\n",
            created.key_id
        )
    );
    let _ = std::fs::remove_dir_all(&dir);
}
