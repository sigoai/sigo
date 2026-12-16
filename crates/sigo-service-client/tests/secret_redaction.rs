use sigo_service_client::account::{BrowserTokenExchange, DeviceCode, DeviceTokenPoll};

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
}
