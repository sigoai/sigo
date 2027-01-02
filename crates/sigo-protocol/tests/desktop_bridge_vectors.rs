use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use prost::Message as _;
use serde_json::Value;
use sigo_protocol::desktop_bridge::v1::{
    AccountTokenStatus, NativeToWeb, OpenLivePreviewIntent, PaletteSearchItemKind,
    SensitiveActionErrorCode, WebToNative, native_to_web, owner_access_action_request,
    owner_access_action_response, sensitive_account_action_request,
    sensitive_account_action_response, web_to_native,
};

fn decode_hex(hex: &str) -> Vec<u8> {
    assert_eq!(hex.len() % 2, 0, "hex string must have even length");
    let bytes = hex.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() / 2);
    for pair in bytes.as_chunks::<2>().0 {
        let hi = (pair[0] as char).to_digit(16).expect("valid hex digit");
        let lo = (pair[1] as char).to_digit(16).expect("valid hex digit");
        out.push(u8::try_from((hi << 4) | lo).unwrap());
    }
    out
}

fn load_vectors() -> Value {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../packages/golden-vectors/vectors/desktop-bridge/envelopes.json"
    );
    let raw = std::fs::read_to_string(path).expect("read desktop-bridge/envelopes.json");
    serde_json::from_str(&raw).expect("parse desktop-bridge/envelopes.json")
}

#[test]
fn replays_all_desktop_bridge_golden_vectors_byte_for_byte() {
    let vectors = load_vectors();

    let web_cases = vectors["webToNative"]
        .as_array()
        .expect("webToNative array");
    assert_eq!(web_cases.len(), 27);
    for case in web_cases {
        let name = case["name"].as_str().expect("name");
        let wire = decode_hex(case["wireHex"].as_str().expect("wireHex"));
        let b64 = BASE64_STD
            .decode(case["wireBase64"].as_str().expect("wireBase64"))
            .expect("valid base64");
        assert_eq!(wire, b64, "base64/hex mismatch for {name}");

        let decoded = WebToNative::decode(wire.as_slice())
            .unwrap_or_else(|e| panic!("decode WebToNative `{name}` failed: {e}"));
        let expected = &case["expected"];
        assert_eq!(
            decoded.request_id,
            expected["requestId"].as_str().expect("requestId"),
            "request_id mismatch for {name}"
        );

        match expected["payloadCase"].as_str().expect("payloadCase") {
            "requestAccountToken" => match &decoded.payload {
                Some(web_to_native::Payload::RequestAccountToken(req)) => {
                    assert_eq!(
                        req.service_origin,
                        expected["serviceOrigin"].as_str().unwrap()
                    );
                    assert_eq!(
                        req.force_refresh,
                        expected["forceRefresh"].as_bool().unwrap()
                    );
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "requestNativeSignIn" => match &decoded.payload {
                Some(web_to_native::Payload::RequestNativeSignIn(req)) => {
                    assert_eq!(
                        req.service_origin,
                        expected["serviceOrigin"].as_str().unwrap()
                    );
                    assert_eq!(req.reason, expected["reason"].as_str().unwrap());
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "requestSignOut" => match &decoded.payload {
                Some(web_to_native::Payload::RequestSignOut(req)) => {
                    assert_eq!(
                        req.service_origin,
                        expected["serviceOrigin"].as_str().unwrap()
                    );
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "sensitiveAccountAction" => {
                match &decoded.payload {
                    Some(web_to_native::Payload::SensitiveAccountAction(req)) => {
                        assert_eq!(
                            req.service_origin,
                            expected["serviceOrigin"].as_str().unwrap()
                        );
                        match expected["actionCase"].as_str().unwrap() {
                        "createPersonalAccessToken" => match &req.action {
                            Some(
                                sensitive_account_action_request::Action::CreatePersonalAccessToken(
                                    pat,
                                ),
                            ) => {
                                assert_eq!(pat.name, expected["name"].as_str().unwrap());
                                let exp_days = expected["expiresInDays"].as_u64().map(|v| u32::try_from(v).unwrap());
                                assert_eq!(pat.expires_in_days, exp_days);
                            }
                            other => panic!("unexpected action for {name}: {other:?}"),
                        },
                        "approveDeviceCode" => match &req.action {
                            Some(sensitive_account_action_request::Action::ApproveDeviceCode(
                                dev,
                            )) => {
                                assert_eq!(dev.user_code, expected["userCode"].as_str().unwrap());
                                assert_eq!(dev.approve, expected["approve"].as_bool().unwrap());
                            }
                            other => panic!("unexpected action for {name}: {other:?}"),
                        },
                        "deleteAccount" => match &req.action {
                            Some(sensitive_account_action_request::Action::DeleteAccount(_)) => {}
                            other => panic!("unexpected action for {name}: {other:?}"),
                        },
                        other => panic!("unhandled actionCase {other}"),
                    }
                    }
                    other => panic!("unexpected payload for {name}: {other:?}"),
                }
            }
            "openLivePreview" => match &decoded.payload {
                Some(web_to_native::Payload::OpenLivePreview(req)) => {
                    // Without `..`, a new field such as a URL or a grant does not compile here.
                    let OpenLivePreviewIntent {
                        environment_id,
                        bot_id,
                        attempt_id,
                        title,
                        wake,
                    } = req;
                    assert_eq!(environment_id, expected["environmentId"].as_str().unwrap());
                    assert_eq!(bot_id, expected["botId"].as_str().unwrap());
                    assert_eq!(attempt_id, expected["attemptId"].as_str().unwrap());
                    assert_eq!(title, expected["title"].as_str().unwrap());
                    assert_eq!(*wake, expected["wake"].as_bool().unwrap());
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "reportFindInView" => match &decoded.payload {
                Some(web_to_native::Payload::ReportFindInView(report)) => {
                    assert_eq!(report.available, expected["available"].as_bool().unwrap());
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "searchEverywhere" => match &decoded.payload {
                Some(web_to_native::Payload::SearchEverywhere(intent)) => {
                    assert_eq!(intent.query, expected["query"].as_str().unwrap());
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "openTerminalPane" => match &decoded.payload {
                Some(web_to_native::Payload::OpenTerminalPane(req)) => {
                    assert_eq!(
                        req.environment_id,
                        expected["environmentId"].as_str().unwrap()
                    );
                    assert_eq!(req.terminal_id, expected["terminalId"].as_str().unwrap());
                    assert_eq!(req.core_id, expected["coreId"].as_str().unwrap());
                    assert_eq!(req.peek, expected["peek"].as_bool().unwrap());
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "reportWebRoute" => match &decoded.payload {
                Some(web_to_native::Payload::ReportWebRoute(req)) => {
                    assert_eq!(req.tab_id, expected["tabId"].as_str().unwrap());
                    assert_eq!(req.route, expected["route"].as_str().unwrap());
                    assert_eq!(req.title, expected["title"].as_str().unwrap());
                    assert_eq!(req.peek, expected["peek"].as_bool().unwrap());
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "reportRightPanel" => match &decoded.payload {
                Some(web_to_native::Payload::ReportRightPanel(req)) => {
                    assert_eq!(req.tab_id, expected["tabId"].as_str().unwrap());
                    assert_eq!(i64::from(req.state), expected["state"].as_i64().unwrap());
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "updatePreferences" => match &decoded.payload {
                Some(web_to_native::Payload::UpdatePreferences(req)) => {
                    assert_eq!(
                        req.theme,
                        i32::try_from(expected["theme"].as_i64().unwrap()).unwrap()
                    );
                    assert_eq!(
                        req.density,
                        i32::try_from(expected["density"].as_i64().unwrap()).unwrap()
                    );
                    assert_eq!(req.reduced_motion, expected["reducedMotion"].as_bool());
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "updateShortcuts" => match &decoded.payload {
                Some(web_to_native::Payload::UpdateShortcuts(req)) => {
                    assert_eq!(
                        req.preferences_json,
                        expected["preferencesJson"].as_str().unwrap()
                    );
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "webSurfaceReady" => match &decoded.payload {
                Some(web_to_native::Payload::WebSurfaceReady(req)) => {
                    assert_eq!(req.route, expected["route"].as_str().unwrap());
                    assert_eq!(
                        req.mounted_tabs,
                        u32::try_from(expected["mountedTabs"].as_u64().unwrap()).unwrap()
                    );
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "paletteSearchResponse" => match &decoded.payload {
                Some(web_to_native::Payload::PaletteSearchResponse(resp)) => {
                    assert_eq!(resp.query, expected["query"].as_str().unwrap());
                    let [item] = resp.items.as_slice() else {
                        panic!("one item in {name}: {resp:?}");
                    };
                    assert_eq!(
                        PaletteSearchItemKind::try_from(item.kind).map(|kind| kind.as_str_name()),
                        Ok(expected["itemKind"].as_str().unwrap())
                    );
                    assert_eq!(item.id, expected["itemId"].as_str().unwrap());
                    assert_eq!(item.route, expected["itemRoute"].as_str().unwrap());
                    let labels: Vec<String> = item
                        .labels
                        .iter()
                        .map(|label| format!("{} {}", label.name, label.color))
                        .collect();
                    assert_eq!(
                        labels.join(", "),
                        expected["itemLabels"].as_str().unwrap_or_default()
                    );
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "carrierOpenStream" => match &decoded.payload {
                Some(web_to_native::Payload::CarrierOpenStream(req)) => {
                    assert_eq!(
                        req.stream_id,
                        u32::try_from(expected["streamId"].as_u64().unwrap()).unwrap()
                    );
                    assert_eq!(
                        req.environment_id,
                        expected["environmentId"].as_str().unwrap()
                    );
                    assert_eq!(
                        req.priority,
                        u32::try_from(expected["priority"].as_u64().unwrap()).unwrap()
                    );
                    assert_eq!(
                        req.compressible,
                        expected["compressible"].as_bool().unwrap()
                    );
                    assert_eq!(
                        req.open_header,
                        decode_hex(expected["openHeaderHex"].as_str().unwrap())
                    );
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "carrierStreamFrame" => match &decoded.payload {
                Some(web_to_native::Payload::CarrierStreamFrame(req)) => {
                    assert_eq!(
                        req.stream_id,
                        u32::try_from(expected["streamId"].as_u64().unwrap()).unwrap()
                    );
                    assert_eq!(req.data, decode_hex(expected["dataHex"].as_str().unwrap()));
                    assert_eq!(req.end_stream, expected["endStream"].as_bool().unwrap());
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "carrierCloseStream" => match &decoded.payload {
                Some(web_to_native::Payload::CarrierCloseStream(req)) => {
                    assert_eq!(
                        req.stream_id,
                        u32::try_from(expected["streamId"].as_u64().unwrap()).unwrap()
                    );
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "carrierResetStream" => match &decoded.payload {
                Some(web_to_native::Payload::CarrierResetStream(req)) => {
                    assert_eq!(
                        req.stream_id,
                        u32::try_from(expected["streamId"].as_u64().unwrap()).unwrap()
                    );
                    assert_eq!(req.reason, expected["reason"].as_str().unwrap());
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "ownerAccessAction" => match &decoded.payload {
                Some(web_to_native::Payload::OwnerAccessAction(req)) => {
                    assert_eq!(
                        req.environment_id,
                        expected["environmentId"].as_str().unwrap()
                    );
                    match expected["actionCase"].as_str().unwrap() {
                        "listOwnerDevices" => match &req.action {
                            Some(owner_access_action_request::Action::ListOwnerDevices(_)) => {}
                            other => panic!("unexpected action for {name}: {other:?}"),
                        },
                        "approveOwnerDevice" => match &req.action {
                            Some(owner_access_action_request::Action::ApproveOwnerDevice(app)) => {
                                assert_eq!(app.device_id, expected["deviceId"].as_str().unwrap());
                                assert_eq!(
                                    app.expected_code,
                                    expected["expectedCode"].as_str().unwrap()
                                );
                                assert_eq!(
                                    app.has_expected_approval,
                                    expected["hasExpectedApproval"].as_bool().unwrap()
                                );
                                assert_eq!(
                                    app.expected_expires_at_ms,
                                    expected["expectedExpiresAtMs"].as_i64().unwrap()
                                );
                            }
                            other => panic!("unexpected action for {name}: {other:?}"),
                        },
                        "setOwnerPolicy" => match &req.action {
                            Some(owner_access_action_request::Action::SetOwnerPolicy(pol)) => {
                                assert_eq!(pol.policy, expected["policy"].as_str().unwrap());
                            }
                            other => panic!("unexpected action for {name}: {other:?}"),
                        },
                        other => panic!("unhandled ownerAccess actionCase {other}"),
                    }
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            other => panic!("unhandled payloadCase {other}"),
        }

        // Canonical protobuf re-encode must match TypeScript bytes identically.
        assert_eq!(
            decoded.encode_to_vec(),
            wire,
            "Rust re-encode diverged from TS wire bytes for {name}"
        );
    }

    let native_cases = vectors["nativeToWeb"]
        .as_array()
        .expect("nativeToWeb array");
    assert_eq!(native_cases.len(), 22);
    for case in native_cases {
        let name = case["name"].as_str().expect("name");
        let wire = decode_hex(case["wireHex"].as_str().expect("wireHex"));
        let b64 = BASE64_STD
            .decode(case["wireBase64"].as_str().expect("wireBase64"))
            .expect("valid base64");
        assert_eq!(wire, b64, "base64/hex mismatch for {name}");

        let decoded = NativeToWeb::decode(wire.as_slice())
            .unwrap_or_else(|e| panic!("decode NativeToWeb `{name}` failed: {e}"));
        let expected = &case["expected"];
        assert_eq!(
            decoded.request_id,
            expected["requestId"].as_str().expect("requestId"),
            "request_id mismatch for {name}"
        );

        match expected["payloadCase"].as_str().expect("payloadCase") {
            "accountToken" => match &decoded.payload {
                Some(native_to_web::Payload::AccountToken(tok)) => {
                    assert_eq!(tok.status, i32::try_from(expected["status"].as_i64().unwrap()).unwrap());
                    if tok.status == AccountTokenStatus::Authenticated as i32 {
                        assert_eq!(tok.token, expected["token"].as_str().unwrap());
                        assert_eq!(tok.expires_at_ms, expected["expiresAtMs"].as_i64().unwrap());
                        assert_eq!(tok.account_id, expected["accountId"].as_str().unwrap());
                    }
                    assert_eq!(tok.service_origin, expected["serviceOrigin"].as_str().unwrap());
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "sessionCleared" => match &decoded.payload {
                Some(native_to_web::Payload::SessionCleared(cleared)) => {
                    assert_eq!(
                        cleared.service_origin,
                        expected["serviceOrigin"].as_str().unwrap()
                    );
                    assert_eq!(cleared.reason, expected["reason"].as_str().unwrap());
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "sensitiveAccountAction" => match &decoded.payload {
                Some(native_to_web::Payload::SensitiveAccountAction(resp)) => {
                    match expected["outcomeCase"].as_str().unwrap() {
                        "createdPersonalAccessToken" => match &resp.outcome {
                            Some(
                                sensitive_account_action_response::Outcome::CreatedPersonalAccessToken(
                                    pat,
                                ),
                            ) => {
                                assert_eq!(pat.id, expected["id"].as_str().unwrap());
                                assert_eq!(pat.name, expected["name"].as_str().unwrap());
                                assert_eq!(
                                    pat.display_prefix,
                                    expected["displayPrefix"].as_str().unwrap()
                                );
                                assert_eq!(
                                    pat.expires_at_ms,
                                    expected["expiresAtMs"].as_i64()
                                );
                                assert_eq!(
                                    pat.created_at_ms,
                                    expected["createdAtMs"].as_i64().unwrap()
                                );
                                assert_eq!(pat.token, expected["token"].as_str().unwrap());
                            }
                            other => panic!("unexpected outcome for {name}: {other:?}"),
                        },
                        "error" => match &resp.outcome {
                            Some(sensitive_account_action_response::Outcome::Error(err)) => {
                                assert_eq!(
                                    err.code,
                                    SensitiveActionErrorCode::Cancelled as i32
                                );
                                assert_eq!(err.message, expected["message"].as_str().unwrap());
                                assert_eq!(
                                    err.http_status,
                                    u32::try_from(expected["httpStatus"].as_u64().unwrap()).unwrap()
                                );
                            }
                            other => panic!("unexpected outcome for {name}: {other:?}"),
                        },
                        other => panic!("unhandled outcomeCase {other}"),
                    }
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "error" => match &decoded.payload {
                Some(native_to_web::Payload::Error(err)) => {
                    assert_eq!(err.code, expected["code"].as_str().unwrap());
                    assert_eq!(err.message, expected["message"].as_str().unwrap());
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "navigateWebSurface" => match &decoded.payload {
                Some(native_to_web::Payload::NavigateWebSurface(nav)) => {
                    assert_eq!(nav.tab_id, expected["tabId"].as_str().unwrap());
                    assert_eq!(nav.route, expected["route"].as_str().unwrap());
                    assert_eq!(nav.activate, expected["activate"].as_bool().unwrap());
                    assert_eq!(nav.peek, expected["peek"].as_bool().unwrap());
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "closeWebTab" => match &decoded.payload {
                Some(native_to_web::Payload::CloseWebTab(close)) => {
                    assert_eq!(close.tab_id, expected["tabId"].as_str().unwrap());
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "syncPreferences" => match &decoded.payload {
                Some(native_to_web::Payload::SyncPreferences(sync)) => {
                    assert_eq!(sync.theme, i32::try_from(expected["theme"].as_i64().unwrap()).unwrap());
                    assert_eq!(sync.density, i32::try_from(expected["density"].as_i64().unwrap()).unwrap());
                    assert_eq!(
                        sync.reduced_motion,
                        expected["reducedMotion"].as_bool().unwrap()
                    );
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "syncShortcuts" => match &decoded.payload {
                Some(native_to_web::Payload::SyncShortcuts(sync)) => {
                    assert_eq!(
                        sync.preferences_json,
                        expected["preferencesJson"].as_str().unwrap()
                    );
                    let expected_keys: Vec<&str> = expected["globalKeystrokes"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|v| v.as_str().unwrap())
                        .collect();
                    assert_eq!(sync.global_keystrokes, expected_keys);
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "focusWebSurface" => match &decoded.payload {
                Some(native_to_web::Payload::FocusWebSurface(focus)) => {
                    assert_eq!(focus.tab_id, expected["tabId"].as_str().unwrap());
                    assert_eq!(
                        focus.restore_caret,
                        expected["restoreCaret"].as_bool().unwrap()
                    );
                    if let Some(generation) = expected["generation"].as_u64() {
                        assert_eq!(focus.generation, generation);
                    }
                    if let Some(route) = expected["route"].as_str() {
                        assert_eq!(focus.route, route);
                    }
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "webFocusState" => match &decoded.payload {
                Some(native_to_web::Payload::WebFocusState(state)) => {
                    assert_eq!(
                        state.page_focused,
                        expected["pageFocused"].as_bool().unwrap()
                    );
                    assert_eq!(
                        state.generation,
                        expected["generation"].as_u64().unwrap()
                    );
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "toggleRightPanel" => match &decoded.payload {
                Some(native_to_web::Payload::ToggleRightPanel(toggle)) => {
                    assert_eq!(toggle.tab_id, expected["tabId"].as_str().unwrap());
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "findInView" => assert!(matches!(
                decoded.payload,
                Some(native_to_web::Payload::FindInView(_))
            )),
            "sendKeptMessages" => assert!(matches!(
                decoded.payload,
                Some(native_to_web::Payload::SendKeptMessages(_))
            )),
            "connectorSignInReturned" => match &decoded.payload {
                Some(native_to_web::Payload::ConnectorSignInReturned(returned)) => {
                    assert_eq!(returned.answer, expected["answer"].as_str().unwrap());
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "carrierStreamOpened" => match &decoded.payload {
                Some(native_to_web::Payload::CarrierStreamOpened(opened)) => {
                    assert_eq!(
                        opened.stream_id,
                        u32::try_from(expected["streamId"].as_u64().unwrap()).unwrap()
                    );
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "carrierStreamData" => match &decoded.payload {
                Some(native_to_web::Payload::CarrierStreamData(frame)) => {
                    assert_eq!(
                        frame.stream_id,
                        u32::try_from(expected["streamId"].as_u64().unwrap()).unwrap()
                    );
                    assert_eq!(frame.data, decode_hex(expected["dataHex"].as_str().unwrap()));
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "carrierStreamClosed" => match &decoded.payload {
                Some(native_to_web::Payload::CarrierStreamClosed(closed)) => {
                    assert_eq!(
                        closed.stream_id,
                        u32::try_from(expected["streamId"].as_u64().unwrap()).unwrap()
                    );
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "carrierStreamReset" => match &decoded.payload {
                Some(native_to_web::Payload::CarrierStreamReset(reset)) => {
                    assert_eq!(
                        reset.stream_id,
                        u32::try_from(expected["streamId"].as_u64().unwrap()).unwrap()
                    );
                    assert_eq!(
                        reset.status_code,
                        i32::try_from(expected["statusCode"].as_i64().unwrap()).unwrap()
                    );
                    assert_eq!(
                        reset.domain_code,
                        expected["domainCode"].as_str().unwrap()
                    );
                    assert_eq!(reset.message, expected["message"].as_str().unwrap());
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            "ownerAccessAction" => match &decoded.payload {
                Some(native_to_web::Payload::OwnerAccessAction(resp)) => {
                    match expected["outcomeCase"].as_str().unwrap() {
                        "payloadJson" => match &resp.outcome {
                            Some(owner_access_action_response::Outcome::PayloadJson(bytes)) => {
                                assert_eq!(
                                    std::str::from_utf8(bytes).unwrap(),
                                    expected["payloadText"].as_str().unwrap()
                                );
                            }
                            other => panic!("unexpected outcome for {name}: {other:?}"),
                        },
                        "error" => match &resp.outcome {
                            Some(owner_access_action_response::Outcome::Error(err)) => {
                                assert_eq!(
                                    err.code,
                                    i32::try_from(expected["code"].as_i64().unwrap()).unwrap()
                                );
                                assert_eq!(err.message, expected["message"].as_str().unwrap());
                                assert_eq!(
                                    err.http_status,
                                    u32::try_from(expected["httpStatus"].as_u64().unwrap()).unwrap()
                                );
                            }
                            other => panic!("unexpected outcome for {name}: {other:?}"),
                        },
                        other => panic!("unhandled ownerAccess outcomeCase {other}"),
                    }
                }
                other => panic!("unexpected payload for {name}: {other:?}"),
            },
            other => panic!("unhandled payloadCase {other}"),
        }

        assert_eq!(
            decoded.encode_to_vec(),
            wire,
            "Rust re-encode diverged from TS wire bytes for {name}"
        );
    }
}

#[test]
fn desktop_bridge_schema_is_excluded_from_daemon_descriptor_registry() {
    let registry = sigo_protocol::descriptor::DescriptorRegistry::load();
    assert!(
        registry
            .methods()
            .iter()
            .all(|method| !method.full_path.contains("desktop_bridge")),
        "desktop_bridge must never register RPC methods in the daemon DescriptorRegistry"
    );
}
