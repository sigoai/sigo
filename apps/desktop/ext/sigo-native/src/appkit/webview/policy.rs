//! Pure origin, navigation, external-URL, and per-account data-store UUID policy for `sigo.webview`.
//!
//! Zero `unsafe` code; unit-tested directly without requiring a macOS GUI session.

use std::path::PathBuf;

use sha2::{Digest as _, Sha256};
use url::Url;

/// Bundled custom scheme reserved for Stage 9 (`SIGO-1061`).
pub const BUNDLED_SCHEME: &str = "sigo-app";
/// Bundled custom host reserved for Stage 9 (`SIGO-1061`).
pub const BUNDLED_HOST: &str = "web";
/// Canonical bundled origin prefix (`SIGO-1061`).
pub const BUNDLED_ORIGIN_PREFIX: &str = "sigo-app://web/";

/// Configures where `sigo.webview` loads the embedded `apps/web` SPA from.
///
/// `SIGO-1059` uses `DevOrigin` (Vite dev / static HTTP origin) and keeps the `BundledScheme`
/// hook ready for `SIGO-1061`'s `WKURLSchemeHandler` + `WKContentRuleList` with zero refactor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WebOriginMode {
    DevOrigin(String),
    BundledScheme { root: PathBuf },
}

/// Parsed HTTP(S) origin parts used for exact origin comparisons.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedHttpOrigin {
    pub is_https: bool,
    pub host: String,
    pub port: Option<u16>,
    pub origin: String,
}

/// Decision returned by `classify_navigation` for `WKNavigationDelegate` and `WKUIDelegate`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NavigationDecision {
    Allow,
    Cancel,
    CancelAndOpenExternal,
}

/// Parses an `http://` or `https://` origin string, rejecting credentials or control characters.
#[must_use]
pub fn parse_http_origin(raw: &str) -> Option<ParsedHttpOrigin> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let parsed = Url::parse(trimmed).ok()?;
    let is_https = match parsed.scheme() {
        "https" => true,
        "http" => false,
        _ => return None,
    };
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    let port = parsed.port();
    let scheme = if is_https { "https" } else { "http" };
    let origin = match port {
        Some(p) => format!("{scheme}://{host}:{p}"),
        None => format!("{scheme}://{host}"),
    };
    Some(ParsedHttpOrigin {
        is_https,
        host,
        port,
        origin,
    })
}

/// Validates that an external URL uses `http` or `https` strictly (rejecting `file://`,
/// `javascript:`, `sigo://`, `data:`, etc.).
#[must_use]
pub fn is_valid_external_http_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    let Ok(parsed) = Url::parse(trimmed) else {
        return false;
    };
    matches!(parsed.scheme(), "http" | "https") && parsed.host_str().is_some()
}

fn strip_bundled_origin_prefix(url: &str) -> Option<&str> {
    let scheme_end = url.find("://")?;
    if !url[..scheme_end].eq_ignore_ascii_case(BUNDLED_SCHEME) {
        return None;
    }
    let after_scheme = &url[scheme_end + 3..];
    let path_start = after_scheme
        .find(['/', '?', '#'])
        .unwrap_or(after_scheme.len());
    let host = &after_scheme[..path_start];
    if !host.eq_ignore_ascii_case(BUNDLED_HOST) {
        return None;
    }
    Some(&after_scheme[path_start..])
}

fn is_allowed_app_url(url: &str, origin_mode: &WebOriginMode) -> bool {
    match origin_mode {
        WebOriginMode::BundledScheme { .. } => strip_bundled_origin_prefix(url).is_some(),
        WebOriginMode::DevOrigin(dev_raw) => {
            let Some(dev) = parse_http_origin(dev_raw) else {
                return false;
            };
            let Some(target) = parse_http_origin(url) else {
                return false;
            };
            target.is_https == dev.is_https && target.host == dev.host && target.port == dev.port
        }
    }
}

fn is_allowed_blob_subframe_url(url: &str, origin_mode: &WebOriginMode) -> bool {
    let Some(inner) = url.strip_prefix("blob:") else {
        return false;
    };
    is_allowed_app_url(inner, origin_mode)
}

/// Classifies a `WKWebView` navigation request according to ADR-0087 §5:
/// - Main-frame and `target=_blank` navigations allow only the configured Web surface origin.
/// - External `http://` / `https://` navigations are cancelled and routed to the system browser.
/// - Non-HTTP schemes (`file://`, `javascript:`, `sigo://`, `data:`) are unconditionally cancelled.
/// - Subframes allow same-origin, `about:blank`, `about:srcdoc`, and same-origin `blob:` URLs
///   (supporting sandboxed Explainer iframes without letting them load arbitrary remote frames).
#[must_use]
pub fn classify_navigation(
    url: &str,
    is_main_frame: bool,
    is_new_window: bool,
    origin_mode: &WebOriginMode,
) -> NavigationDecision {
    if is_new_window || is_main_frame {
        if is_allowed_app_url(url, origin_mode) {
            return NavigationDecision::Allow;
        }
        if is_valid_external_http_url(url) {
            return NavigationDecision::CancelAndOpenExternal;
        }
        return NavigationDecision::Cancel;
    }

    if is_allowed_app_url(url, origin_mode)
        || url.eq_ignore_ascii_case("about:blank")
        || url.eq_ignore_ascii_case("about:srcdoc")
        || is_allowed_blob_subframe_url(url, origin_mode)
    {
        NavigationDecision::Allow
    } else {
        NavigationDecision::Cancel
    }
}

/// Verifies that an incoming `WKScriptMessage` originates strictly from the main frame at the
/// trusted Web surface origin. Rejects sandboxed Explainer iframes (`is_main_frame = false` or
/// opaque `null` origin) and all foreign origins.
#[must_use]
pub fn is_trusted_bridge_origin(
    is_main_frame: bool,
    protocol: &str,
    host: &str,
    port: isize,
    origin_mode: &WebOriginMode,
) -> bool {
    if !is_main_frame {
        return false;
    }
    match origin_mode {
        WebOriginMode::BundledScheme { .. } => {
            protocol.eq_ignore_ascii_case(BUNDLED_SCHEME) && host.eq_ignore_ascii_case(BUNDLED_HOST)
        }
        WebOriginMode::DevOrigin(dev_raw) => {
            let Some(dev) = parse_http_origin(dev_raw) else {
                return false;
            };
            let expected_proto = if dev.is_https { "https" } else { "http" };
            let expected_port = dev.port.map_or(0_isize, |p| p as isize);
            let default_port: isize = if dev.is_https { 443 } else { 80 };
            let port_ok = if expected_port == 0 {
                port == 0 || port == default_port
            } else {
                port == expected_port
            };
            protocol.eq_ignore_ascii_case(expected_proto)
                && host.eq_ignore_ascii_case(&dev.host)
                && port_ok
        }
    }
}

fn is_valid_uuid(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.len() != 36 {
        return false;
    }
    for (i, &b) in bytes.iter().enumerate() {
        if matches!(i, 8 | 13 | 18 | 23) {
            if b != b'-' {
                return false;
            }
        } else if !b.is_ascii_hexdigit() {
            return false;
        }
    }
    true
}

/// Derives a deterministic RFC 4122 UUIDv5 string from `account_id` for per-account
/// `WKWebsiteDataStore.dataStoreForIdentifier:`. Canonical UUIDs are normalized to lowercase.
#[must_use]
pub fn account_store_uuid(account_id: &str) -> String {
    let trimmed = account_id.trim();
    if is_valid_uuid(trimmed) {
        return trimmed.to_ascii_lowercase();
    }
    let mut hasher = Sha256::new();
    hasher.update(b"sigo.webview.store.v1:");
    hasher.update(trimmed.as_bytes());
    let digest = hasher.finalize();
    let mut b = [0u8; 16];
    b.copy_from_slice(&digest[..16]);
    b[6] = (b[6] & 0x0f) | 0x50;
    b[8] = (b[8] & 0x3f) | 0x80;
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        b[0],
        b[1],
        b[2],
        b[3],
        b[4],
        b[5],
        b[6],
        b[7],
        b[8],
        b[9],
        b[10],
        b[11],
        b[12],
        b[13],
        b[14],
        b[15]
    )
}

/// Builds the full initial URL to load in `WKWebView` for the given relative route and origin mode.
#[must_use]
pub fn initial_url(route: &str, origin_mode: &WebOriginMode) -> Option<String> {
    let trimmed = route.trim();
    let rel = trimmed.trim_start_matches('/');
    match origin_mode {
        WebOriginMode::DevOrigin(dev_raw) => {
            let dev = parse_http_origin(dev_raw)?;
            if rel.is_empty() {
                Some(format!("{}/", dev.origin))
            } else {
                Some(format!("{}/{rel}", dev.origin))
            }
        }
        WebOriginMode::BundledScheme { .. } => {
            if rel.is_empty() {
                Some(BUNDLED_ORIGIN_PREFIX.to_owned())
            } else {
                Some(format!("{BUNDLED_ORIGIN_PREFIX}{rel}"))
            }
        }
    }
}

/// Safely serializes a Rust string into a double-quoted JavaScript string literal.
#[must_use]
pub fn js_string_literal(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\u{2028}' => out.push_str("\\u2028"),
            '\u{2029}' => out.push_str("\\u2029"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn navigation_policy_enforces_origin_and_rejects_dangerous_schemes() {
        let dev = WebOriginMode::DevOrigin("http://127.0.0.1:5173".into());
        assert_eq!(
            classify_navigation("http://127.0.0.1:5173/?workspaces=ws-1", true, false, &dev),
            NavigationDecision::Allow
        );
        assert_eq!(
            classify_navigation("https://docs.sigo.sh/guide", true, false, &dev),
            NavigationDecision::CancelAndOpenExternal
        );
        assert_eq!(
            classify_navigation("http://example.com/", true, true, &dev),
            NavigationDecision::CancelAndOpenExternal
        );
        assert_eq!(
            classify_navigation("file:///etc/passwd", true, false, &dev),
            NavigationDecision::Cancel
        );
        assert_eq!(
            classify_navigation("javascript:alert(1)", true, false, &dev),
            NavigationDecision::Cancel
        );
        assert_eq!(
            classify_navigation("sigo://auth?code=1", true, false, &dev),
            NavigationDecision::Cancel
        );
        assert_eq!(
            classify_navigation("data:text/html,<h1>hi</h1>", true, false, &dev),
            NavigationDecision::Cancel
        );
        assert_eq!(
            classify_navigation("about:srcdoc", false, false, &dev),
            NavigationDecision::Allow
        );
        assert_eq!(
            classify_navigation("https://evil.example/embed", false, false, &dev),
            NavigationDecision::Cancel
        );
    }

    #[test]
    fn bridge_origin_requires_main_frame_and_matching_origin() {
        let dev = WebOriginMode::DevOrigin("http://127.0.0.1:5173".into());
        assert!(is_trusted_bridge_origin(
            true,
            "http",
            "127.0.0.1",
            5173,
            &dev
        ));
        assert!(!is_trusted_bridge_origin(
            false,
            "http",
            "127.0.0.1",
            5173,
            &dev
        ));
        assert!(!is_trusted_bridge_origin(
            true,
            "http",
            "127.0.0.1",
            5174,
            &dev
        ));
        assert!(!is_trusted_bridge_origin(true, "null", "", 0, &dev));
        assert!(!is_trusted_bridge_origin(
            true,
            "https",
            "api.sigo.sh",
            443,
            &dev
        ));

        let bundled = WebOriginMode::BundledScheme {
            root: PathBuf::from("/tmp"),
        };
        assert!(is_trusted_bridge_origin(
            true, "sigo-app", "web", 0, &bundled
        ));
        assert!(!is_trusted_bridge_origin(
            false, "sigo-app", "web", 0, &bundled
        ));
        assert!(!is_trusted_bridge_origin(
            true,
            "http",
            "127.0.0.1",
            5173,
            &bundled
        ));
    }

    #[test]
    fn account_store_uuid_is_deterministic_uuidv5() {
        let u1 = account_store_uuid("acct-1059");
        let u2 = account_store_uuid("acct-1059");
        let u3 = account_store_uuid("acct-other");
        assert_eq!(u1, u2);
        assert_ne!(u1, u3);
        assert_eq!(u1.len(), 36);
        assert_eq!(&u1[14..15], "5");
        assert!(matches!(&u1[19..20], "8" | "9" | "a" | "b"));
        assert_eq!(
            account_store_uuid("550E8400-E29B-41D4-A716-446655440000"),
            "550e8400-e29b-41d4-a716-446655440000"
        );
    }
}
