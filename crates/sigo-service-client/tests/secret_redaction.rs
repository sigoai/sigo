use sigo_service_client::account::{
    AddDeviceLogin, BrowserTokenExchange, DeviceCode, DeviceTokenPoll,
};
use sigo_service_client::pat::CreatedPersonalAccessToken;

const SENTINEL: &str = "sentinel-account-credential";

fn assert_redacted(value: &impl std::fmt::Debug) {
    let rendered = format!("{value:?} {value:#?}");
    assert!(!rendered.contains(SENTINEL), "{rendered}");
    assert!(rendered.contains("[REDACTED]"), "{rendered}");
}

#[test]
fn account_responses_never_render_credentials() {
    let exchange: BrowserTokenExchange = serde_json::from_value(serde_json::json!({
        "token": SENTINEL,
        "user": { "id": "acc-1", "name": "A", "email": "a@example.com" },
    }))
    .unwrap();
    assert_redacted(&exchange);

    let code: DeviceCode = serde_json::from_value(serde_json::json!({
        "device_code": SENTINEL,
        "user_code": "ABCD1234",
        "verification_uri": "http://127.0.0.1/device",
        "verification_uri_complete": "http://127.0.0.1/device?code=ABCD1234",
        "expires_in": 300,
        "interval": 1,
    }))
    .unwrap();
    assert_redacted(&code);

    assert_redacted(&DeviceTokenPoll::Token(SENTINEL.to_owned().into()));

    let add_device: AddDeviceLogin = serde_json::from_value(serde_json::json!({
        "token": SENTINEL,
        "expiresAt": 1_800_000_000_000_i64,
    }))
    .unwrap();
    assert_redacted(&add_device);

    let pat: CreatedPersonalAccessToken = serde_json::from_value(serde_json::json!({
        "id": "pat-1",
        "name": "CI",
        "displayPrefix": "sigo_pat_0000",
        "expiresAt": null,
        "createdAt": 1_700_000_000_000_i64,
        "token": SENTINEL,
    }))
    .unwrap();
    assert_redacted(&pat);
}
