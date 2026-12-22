//! Two-layer `WKContentRuleList` network policy for `sigo.webview` (ADR-0087 §5, `SIGO-1061`).
//!
//! Enforces a default-block external request policy as a second layer behind the scheme handler's
//! `Content-Security-Policy` header:
//! - Blocks all `http://`, `https://`, `ws://`, and `wss://` requests by default (with the
//!   documented exception of `https:` images for account avatars and Markdown images).
//! - Allowlists `sigo-app://web` and the active Service origin's HTTP(S) and WS(S) endpoints via
//!   `ignore-previous-rules`.
//! - CRITICAL macOS WebKit invariant: Safari/WebKit Content Blocker rejects regex disjunction (`|`).
//!   Every allowed origin therefore emits separate non-disjunction suffix rules (`/`, `\?`, `$`).
//! - Compiled and attached to `WKUserContentController` BEFORE the first navigation, and supports
//!   dynamic recompilation/replacement when the active Service origin changes (self-host switch).

use std::cell::Cell;
use std::rc::Rc;

use block2::RcBlock;
use nsh_platform_macos::objc2::msg_send;
use nsh_platform_macos::objc2::rc::Retained;
use nsh_platform_macos::objc2::runtime::{AnyClass, AnyObject};
use nsh_platform_macos::objc2_foundation::NSString;

use crate::appkit::webview::policy::{BUNDLED_ORIGIN, account_store_uuid, derive_service_origins};

/// Escapes regex metacharacters for WebKit Content Blocker `url-filter` patterns.
fn escape_webkit_regex(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 8);
    for c in input.chars() {
        if matches!(
            c,
            '.' | '+' | '*' | '?' | '^' | '$' | '(' | ')' | '[' | ']' | '{' | '}' | '|' | '\\'
        ) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// Builds the JSON string for `WKContentRuleListStore.compileContentRuleListForIdentifier:`.
///
/// Never emits regex disjunction (`|`) because macOS WebKit Content Blocker rejects disjunctions.
#[must_use]
pub(crate) fn build_content_rule_list(service_origin: Option<&str>) -> String {
    let mut rules: Vec<serde_json::Value> = vec![
        serde_json::json!({
            "trigger": {
                "url-filter": "^http://",
                "resource-type": [
                    "document",
                    "script",
                    "style-sheet",
                    "font",
                    "raw",
                    "media",
                    "popup",
                    "svg-document",
                    "image"
                ]
            },
            "action": { "type": "block" }
        }),
        serde_json::json!({
            "trigger": {
                "url-filter": "^https://",
                "resource-type": [
                    "document",
                    "script",
                    "style-sheet",
                    "font",
                    "raw",
                    "media",
                    "popup",
                    "svg-document"
                ]
            },
            "action": { "type": "block" }
        }),
        serde_json::json!({
            "trigger": {
                "url-filter": "^ws://",
                "resource-type": ["raw"]
            },
            "action": { "type": "block" }
        }),
        serde_json::json!({
            "trigger": {
                "url-filter": "^wss://",
                "resource-type": ["raw"]
            },
            "action": { "type": "block" }
        }),
    ];

    // Explicitly allow the built-in bundled origin without regex disjunction (`|`).
    let bundled_base = escape_webkit_regex(BUNDLED_ORIGIN);
    for suffix in ["/", "\\?", "$"] {
        rules.push(serde_json::json!({
            "trigger": {
                "url-filter": format!("^{bundled_base}{suffix}")
            },
            "action": { "type": "ignore-previous-rules" }
        }));
    }

    if let Some(svc) = service_origin.and_then(derive_service_origins) {
        // Safari/WebKit Content Blocker rejects regex disjunctions (`|`), so emit separate
        // path, query, and exact-origin suffix rules for the active Service HTTP(S) and WS(S)
        // origins.
        let http_base = escape_webkit_regex(&svc.http);
        let ws_base = escape_webkit_regex(&svc.ws);
        for suffix in ["/", "\\?", "$"] {
            rules.push(serde_json::json!({
                "trigger": {
                    "url-filter": format!("^{http_base}{suffix}"),
                    "resource-type": ["raw", "image"]
                },
                "action": { "type": "ignore-previous-rules" }
            }));
            rules.push(serde_json::json!({
                "trigger": {
                    "url-filter": format!("^{ws_base}{suffix}"),
                    "resource-type": ["raw"]
                },
                "action": { "type": "ignore-previous-rules" }
            }));
        }
    }

    serde_json::to_string(&rules).unwrap_or_else(|_| "[]".to_owned())
}

/// Deterministic content-rule-list store identifier derived from the serialized rule list JSON.
#[must_use]
pub(crate) fn rule_list_identifier(rule_list_json: &str) -> String {
    format!("sigo-web-policy-{}", account_store_uuid(rule_list_json))
}

/// Compiles and attaches `WKContentRuleList` onto `content_controller` on the AppKit main thread,
/// replacing any previously attached rule lists, then invokes `on_ready()` (e.g. to trigger the
/// very first `WKWebView.loadRequest:`).
///
/// # Safety
/// Must be called on the macOS AppKit main thread with a valid `WKUserContentController`.
pub(crate) unsafe fn compile_and_attach_content_rules<F>(
    content_controller: Retained<AnyObject>,
    service_origin: Option<&str>,
    alive: Rc<Cell<bool>>,
    on_ready: F,
) where
    F: FnOnce() + 'static,
{
    let rule_list_json = build_content_rule_list(service_origin);
    let rule_id = rule_list_identifier(&rule_list_json);
    let Some(store_cls) = AnyClass::get(c"WKContentRuleListStore") else {
        tracing::error!(
            rule_id = %rule_id,
            "sigo.webview: WKContentRuleListStore class unavailable; failing closed without navigation"
        );
        return;
    };

    let on_ready_cell = std::cell::RefCell::new(Some(on_ready));
    let content_cb = content_controller;
    let alive_cb = alive;
    let id_for_log = rule_id.clone();

    let block = RcBlock::new(move |rule_list: *mut AnyObject, error: *mut AnyObject| {
        if !alive_cb.get() {
            return;
        }
        if !error.is_null() {
            // SAFETY: Non-null NSError passed by WebKit compilation completion handler on main thread.
            let desc: Retained<NSString> = unsafe { msg_send![error, localizedDescription] };
            tracing::error!(
                rule_id = %id_for_log,
                error = %desc,
                "sigo.webview WKContentRuleList compilation failed; failing closed"
            );
            return;
        }
        if rule_list.is_null() {
            tracing::error!(
                rule_id = %id_for_log,
                "sigo.webview WKContentRuleList compilation returned null rule list; failing closed"
            );
            return;
        }
        // Main-thread WKUserContentController rule-list replacement with the compiled rule list.
        // SAFETY: `removeAllContentRuleLists` takes no arguments and returns void.
        let _: () = unsafe { msg_send![&content_cb, removeAllContentRuleLists] };
        // SAFETY: `rule_list` is the non-null WKContentRuleList WebKit passed to this completion.
        let _: () = unsafe { msg_send![&content_cb, addContentRuleList: rule_list] };
        tracing::info!(
            rule_id = %id_for_log,
            "sigo.webview WKContentRuleList compiled and attached"
        );
        if let Some(callback) = on_ready_cell.borrow_mut().take() {
            callback();
        }
    });

    // SAFETY: Main-thread `+[WKContentRuleListStore defaultStore]` returns a retained store.
    let store: Retained<AnyObject> = unsafe { msg_send![store_cls, defaultStore] };
    // SAFETY: `compileContentRuleListForIdentifier:encodedContentRuleList:completionHandler:` takes
    // two NSStrings and a live completion block and returns void.
    unsafe {
        let _: () = msg_send![
            &store,
            compileContentRuleListForIdentifier: &*NSString::from_str(&rule_id),
            encodedContentRuleList: &*NSString::from_str(&rule_list_json),
            completionHandler: &*block
        ];
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn content_rule_list_has_zero_disjunctions_and_allowlists_bundled_and_service_origins() {
        let json = build_content_rule_list(Some("https://api.sigo.sh"));
        let rules: serde_json::Value = serde_json::from_str(&json).expect("valid JSON");
        let arr = rules.as_array().expect("JSON rule array");
        assert!(arr.len() >= 13);

        // CRITICAL macOS WebKit rule: zero regex disjunction (`|`) anywhere in url-filter.
        for rule in arr {
            let filter = rule["trigger"]["url-filter"]
                .as_str()
                .expect("url-filter string");
            assert!(
                !filter.contains('|'),
                "WebKit Content Blocker rejects regex disjunction `|`: {filter}"
            );
        }

        // Bundled sigo-app://web origin is allowlisted with non-disjunction suffixes.
        for suffix in ["/", "\\?", "$"] {
            let expected = format!("^sigo-app://web{suffix}");
            assert!(
                arr.iter().any(|r| {
                    r["trigger"]["url-filter"] == expected
                        && r["action"]["type"] == "ignore-previous-rules"
                }),
                "missing bundled allowlist rule: {expected}"
            );
        }

        // Service HTTPS and WSS origins are allowlisted with non-disjunction suffixes.
        for suffix in ["/", "\\?", "$"] {
            let expected_http = format!("^https://api\\.sigo\\.sh{suffix}");
            let expected_ws = format!("^wss://api\\.sigo\\.sh{suffix}");
            assert!(
                arr.iter().any(|r| {
                    r["trigger"]["url-filter"] == expected_http
                        && r["action"]["type"] == "ignore-previous-rules"
                }),
                "missing service HTTP allowlist rule: {expected_http}"
            );
            assert!(
                arr.iter().any(|r| {
                    r["trigger"]["url-filter"] == expected_ws
                        && r["action"]["type"] == "ignore-previous-rules"
                }),
                "missing service WS allowlist rule: {expected_ws}"
            );
        }

        // HTTPS default block intentionally excludes `image` (ADR-0087 §5 exception).
        let https_block = arr
            .iter()
            .find(|r| r["trigger"]["url-filter"] == "^https://" && r["action"]["type"] == "block")
            .expect("https block rule");
        let https_types = https_block["trigger"]["resource-type"]
            .as_array()
            .expect("resource-type array");
        assert!(!https_types.iter().any(|t| t == "image"));
        assert!(https_types.iter().any(|t| t == "raw"));
        assert!(https_types.iter().any(|t| t == "script"));

        // HTTP default block includes `image`.
        let http_block = arr
            .iter()
            .find(|r| r["trigger"]["url-filter"] == "^http://" && r["action"]["type"] == "block")
            .expect("http block rule");
        let http_types = http_block["trigger"]["resource-type"]
            .as_array()
            .expect("resource-type array");
        assert!(http_types.iter().any(|t| t == "image"));

        // WS and WSS are blocked by default.
        assert!(
            arr.iter().any(|r| {
                r["trigger"]["url-filter"] == "^ws://" && r["action"]["type"] == "block"
            })
        );
        assert!(arr.iter().any(|r| {
            r["trigger"]["url-filter"] == "^wss://" && r["action"]["type"] == "block"
        }));
    }

    #[test]
    fn content_rule_list_supports_local_port_and_rejects_malformed_service_origin() {
        let local_json = build_content_rule_list(Some("http://127.0.0.1:18787/v1"));
        let local: serde_json::Value = serde_json::from_str(&local_json).expect("valid JSON");
        let arr = local.as_array().expect("rule array");
        assert!(arr.iter().any(|r| {
            r["trigger"]["url-filter"] == "^http://127\\.0\\.0\\.1:18787/"
                && r["action"]["type"] == "ignore-previous-rules"
        }));
        assert!(arr.iter().any(|r| {
            r["trigger"]["url-filter"] == "^ws://127\\.0\\.0\\.1:18787/"
                && r["action"]["type"] == "ignore-previous-rules"
        }));
        for rule in arr {
            let filter = rule["trigger"]["url-filter"].as_str().unwrap();
            assert!(!filter.contains('|'));
        }

        // Malformed or injection origin emits only default blocks + sigo-app://web rules (7 rules).
        let bad_json = build_content_rule_list(Some("https://api.sigo.sh; script-src *"));
        let bad: serde_json::Value = serde_json::from_str(&bad_json).expect("valid JSON");
        assert_eq!(bad.as_array().unwrap().len(), 7);
    }

    #[test]
    fn content_rule_list_identifier_changes_when_service_origin_changes() {
        let id_official =
            rule_list_identifier(&build_content_rule_list(Some("https://api.sigo.sh")));
        let id_self_host =
            rule_list_identifier(&build_content_rule_list(Some("https://sigo.internal.test")));
        assert_ne!(id_official, id_self_host);
        assert!(id_official.starts_with("sigo-web-policy-"));
        assert!(id_self_host.starts_with("sigo-web-policy-"));
    }
}
