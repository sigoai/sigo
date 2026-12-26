//! Service boundary fixtures for typed identifiers.

use sigo_service_client::desktop_sign_in::DesktopSignInRequest;
use sigo_service_client::signing::{ChannelKeyCertificate, channel_key_certificate_message};
use sigo_types::id::{EnvironmentId, SignInRequestId};

#[test]
fn sign_in_references_are_validated_when_decoding_the_response() {
    let mut response = serde_json::json!({
        "version": 1,
        "requestId": "a".repeat(43),
        "expiresAt": 1_700_000_000,
        "browserUrl": "https://example.test/browser"
    });
    let request: DesktopSignInRequest = serde_json::from_value(response.clone()).unwrap();
    assert_eq!(
        request.request_id,
        SignInRequestId::from_static("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
    );
    for invalid in ["a".repeat(42), "a".repeat(44), "/".repeat(43)] {
        response["requestId"] = invalid.into();
        assert!(serde_json::from_value::<DesktopSignInRequest>(response.clone()).is_err());
    }
}

#[test]
fn environment_certificates_preserve_the_signed_bytes_and_reject_invalid_ids() {
    let json = r#"{"environmentId":"env-1","protocolVersion":1,"publicKey":"key","notAfter":42,"signature":"sig"}"#;
    let certificate: ChannelKeyCertificate = serde_json::from_str(json).unwrap();
    assert_eq!(
        certificate.environment_id,
        EnvironmentId::from_static("env-1")
    );
    assert_eq!(serde_json::to_string(&certificate).unwrap(), json);
    assert_eq!(
        channel_key_certificate_message(&certificate.environment_id, 1, "key", 42),
        concat!("Sigo channel key certificate\0env-1\0", "1\0key\0", "42")
    );
    assert!(
        serde_json::from_str::<ChannelKeyCertificate>(&json.replace("env-1", "env 1")).is_err()
    );
}
