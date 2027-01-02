//! Pure origin, navigation, external-URL, and per-account data-store UUID policy for `sigo.webview`.
//!
//! Zero `unsafe` code; unit-tested directly without requiring a macOS GUI session.

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use sha2::{Digest as _, Sha256};
use url::Url;

use sigo_shell_client::state::validate_link_url;
use sigo_types::page_address::{Page, parse_page_address};

/// Bundled custom scheme for Sigo's embedded Web surface (`ADR-0087 §5`, `SIGO-1061`).
pub(crate) const BUNDLED_SCHEME: &str = "sigo-app";
/// Bundled custom host for Sigo's embedded Web surface (`SIGO-1061`).
pub(crate) const BUNDLED_HOST: &str = "web";
/// Canonical bundled origin without trailing slash (`SIGO-1061`).
pub(crate) const BUNDLED_ORIGIN: &str = "sigo-app://web";
/// Canonical bundled origin prefix (`SIGO-1061`).
pub(crate) const BUNDLED_ORIGIN_PREFIX: &str = "sigo-app://web/";

/// Configures where `sigo.webview` loads the embedded `apps/web` SPA from.
///
/// Packaged builds serve `apps/web/dist` directly from `BundledScheme` (`sigo-app://web/`) via
/// `SigoSchemeHandler` with zero loopback HTTP listeners. Development launchers name a Vite dev
/// server (`DevOrigin`) through `launch::LaunchConfig`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum WebOriginMode {
    DevOrigin(String),
    BundledScheme { root: PathBuf },
}

/// Parsed HTTP(S) origin parts used for exact origin comparisons.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParsedHttpOrigin {
    pub is_https: bool,
    pub host: String,
    pub port: Option<u16>,
    pub origin: String,
}

/// Derived HTTP(S) and WS(S) Service origin pair for CSP `connect-src` and `WKContentRuleList`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ServiceOrigins {
    pub http: String,
    pub ws: String,
    pub host: String,
    pub port: Option<u16>,
    pub is_https: bool,
}

/// Resolved static asset inside the bundled `web-dist/` root.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ResolvedAsset {
    pub path: PathBuf,
    pub mime: &'static str,
}

/// Typed rejection reason for `sigo-app://web/` asset resolution.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AssetError {
    InvalidOrigin,
    InvalidPath,
    ReservedApiPath,
    NotFound,
}

/// Decision returned by `classify_navigation` for `WKNavigationDelegate` and `WKUIDelegate`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum NavigationDecision {
    Allow,
    Cancel,
    CancelAndOpenExternal,
    /// A `mailto:` link the user clicked goes to the mail app.
    CancelAndOpenLink,
}

/// `WKNavigationType.linkActivated`: the navigation comes from an activated link.
const NAVIGATION_TYPE_LINK_ACTIVATED: isize = 0;

/// Whether the user followed the link. A script's `link.click()` is `linkActivated` as well; only
/// a mouse button or Return on the focused link gives the navigation a `buttonNumber`.
#[must_use]
pub(crate) fn is_link_followed_by_user(navigation_type: isize, button_number: isize) -> bool {
    navigation_type == NAVIGATION_TYPE_LINK_ACTIVATED && button_number != 0
}

/// `WKPermissionDecision.deny`: refuses without a prompt.
pub(crate) const PERMISSION_DENY: isize = 2;

/// Answers a page that asks for the camera (`WKMediaCaptureType` 0), the microphone (1), or both
/// (2). No Web surface records media, so every origin and every kind is refused.
#[must_use]
pub(crate) const fn media_capture_decision(_capture_type: isize) -> isize {
    PERMISSION_DENY
}

/// Parses an `http://` or `https://` origin string, rejecting credentials or control characters.
#[must_use]
pub(crate) fn parse_http_origin(raw: &str) -> Option<ParsedHttpOrigin> {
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

/// Derives validated HTTP(S) and WS(S) Service origins for CSP `connect-src` and
/// `WKContentRuleList` allowlists. Rejects whitespace, control characters, quotes, semicolons,
/// commas, backslashes, credentials, and non-HTTP(S) schemes so untrusted input cannot inject
/// CSP directives or malformed content rules.
#[must_use]
pub(crate) fn derive_service_origins(service_origin: &str) -> Option<ServiceOrigins> {
    let trimmed = service_origin.trim();
    if trimmed.is_empty()
        || trimmed.bytes().any(|b| {
            b.is_ascii_whitespace()
                || b.is_ascii_control()
                || matches!(b, b';' | b',' | b'\'' | b'"' | b'\\')
        })
    {
        return None;
    }
    let parsed = parse_http_origin(trimmed)?;
    if !parsed
        .host
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'[' | b']' | b':'))
    {
        return None;
    }
    let host_port = match parsed.port {
        Some(p) => format!("{}:{p}", parsed.host),
        None => parsed.host.clone(),
    };
    let ws_scheme = if parsed.is_https { "wss" } else { "ws" };
    Some(ServiceOrigins {
        http: parsed.origin,
        ws: format!("{ws_scheme}://{host_port}"),
        host: parsed.host,
        port: parsed.port,
        is_https: parsed.is_https,
    })
}

/// Builds the strict `Content-Security-Policy` header served on every `sigo-app://web/` response
/// (ADR-0087 §5, `SIGO-1061`).
///
/// - Scripts come strictly from `'self'` (plus `'wasm-unsafe-eval'` for bundled wasm).
/// - `connect-src` admits `'self'` plus the active Service HTTP(S) and WS(S) origins only
///   (never Relay; Environment traffic goes through the Rust carrier).
/// - `img-src` allows `'self'`, any `https:` host (avatars/Markdown images), `data:`, and `blob:`.
/// - `media-src` adds `blob:` for a recording that the page read with the credential of the Account.
#[must_use]
pub(crate) fn build_csp(service_origin: Option<&str>) -> String {
    let connect_src = match service_origin.and_then(derive_service_origins) {
        Some(s) => format!("'self' {} {}", s.http, s.ws),
        None => "'self'".to_owned(),
    };
    format!(
        "default-src 'self'; \
         script-src 'self' 'wasm-unsafe-eval'; \
         style-src 'self' 'unsafe-inline'; \
         connect-src {connect_src}; \
         img-src 'self' https: data: blob:; \
         media-src 'self' blob:; \
         font-src 'self' data:; \
         worker-src 'self' blob:; \
         frame-src 'self' blob: data:; \
         object-src 'none'; \
         base-uri 'self'; \
         form-action 'self'"
    )
}

/// Maps a bundled asset path to its canonical `Content-Type` header value.
#[must_use]
pub(crate) fn mime_for_path(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("js" | "mjs" | "cjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json" | "map") => "application/json; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("avif") => "image/avif",
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("ttf") => "font/ttf",
        Some("otf") => "font/otf",
        Some("wasm") => "application/wasm",
        Some("txt") => "text/plain; charset=utf-8",
        Some("xml") => "application/xml; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn is_static_asset_extension(rel_path: &str) -> bool {
    let Some(ext) = Path::new(rel_path).extension().and_then(|e| e.to_str()) else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "html"
            | "htm"
            | "js"
            | "mjs"
            | "cjs"
            | "css"
            | "map"
            | "json"
            | "svg"
            | "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "avif"
            | "ico"
            | "woff"
            | "woff2"
            | "ttf"
            | "otf"
            | "wasm"
            | "txt"
            | "xml"
            | "pdf"
            | "zip"
            | "gz"
            | "mp3"
            | "mp4"
            | "webm"
    )
}

fn percent_decode(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while let Some(&byte) = bytes.get(i) {
        if byte == b'%' {
            let h = bytes
                .get(i + 1)
                .copied()
                .and_then(|b| (b as char).to_digit(16))?;
            let l = bytes
                .get(i + 2)
                .copied()
                .and_then(|b| (b as char).to_digit(16))?;
            out.push(u8::try_from((h << 4) | l).ok()?);
            i += 3;
        } else {
            out.push(byte);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn contains_encoded_separator_or_null(raw_path: &str) -> bool {
    let bytes = raw_path.as_bytes();
    let mut i = 0;
    while let Some(&[byte, b1, b2]) = bytes.get(i..i + 3) {
        if byte == b'%' {
            let (b1, b2) = (b1.to_ascii_lowercase(), b2.to_ascii_lowercase());
            if matches!((b1, b2), (b'2', b'f') | (b'5', b'c') | (b'0', b'0')) {
                return true;
            }
            i += 3;
        } else {
            i += 1;
        }
    }
    false
}

/// Resolves a `sigo-app://web/...` request against `root` with strict canonical path containment:
/// - Rejects non-`sigo-app://web` origins (`AssetError::InvalidOrigin`).
/// - Rejects `.` / `..` segments (raw or percent-encoded), encoded separators (`%2f`, `%5c`),
///   backslashes, null bytes, and symlinks escaping `root` (`AssetError::InvalidPath`).
/// - Rejects `/api` and `/api/*` (case-insensitive, including percent-encoded `/%61pi/...` and
///   extra leading slashes) with `AssetError::ReservedApiPath` (HTTP 404).
/// - Returns `AssetError::NotFound` for missing static asset extensions rather than falling back.
/// - Falls back to `index.html` for extensionless SPA routes.
pub(crate) fn resolve_asset_path(root: &Path, url: &str) -> Result<ResolvedAsset, AssetError> {
    let rest = strip_bundled_origin_prefix(url).ok_or(AssetError::InvalidOrigin)?;
    let raw_path = rest.split(['?', '#']).next().unwrap_or("");
    if is_page(raw_path) {
        let canonical_root = root.canonicalize().map_err(|_| AssetError::NotFound)?;
        return index_page(&canonical_root);
    }
    if raw_path.contains('\\')
        || raw_path.contains('\0')
        || contains_encoded_separator_or_null(raw_path)
    {
        return Err(AssetError::InvalidPath);
    }
    let decoded = percent_decode(raw_path).ok_or(AssetError::InvalidPath)?;
    if decoded.contains('\0') || decoded.contains('\\') {
        return Err(AssetError::InvalidPath);
    }
    for seg in raw_path.split('/').chain(decoded.split('/')) {
        if seg == "." || seg == ".." {
            return Err(AssetError::InvalidPath);
        }
    }

    let rel = decoded.trim_start_matches('/');
    if rel
        .split('/')
        .next()
        .is_some_and(|first| first.eq_ignore_ascii_case("api"))
    {
        return Err(AssetError::ReservedApiPath);
    }

    let canonical_root = root.canonicalize().map_err(|_| AssetError::NotFound)?;

    if !rel.is_empty() {
        let mut cursor = canonical_root.clone();
        for seg in rel.split('/').filter(|s| !s.is_empty()) {
            cursor.push(seg);
            if let Ok(meta) = cursor.symlink_metadata()
                && meta.file_type().is_symlink()
            {
                let target = cursor.canonicalize().map_err(|_| AssetError::InvalidPath)?;
                if !target.starts_with(&canonical_root) {
                    return Err(AssetError::InvalidPath);
                }
            }
        }
    }

    let candidate = if rel.is_empty() {
        canonical_root.join("index.html")
    } else {
        canonical_root.join(rel)
    };

    if let Ok(meta) = candidate.symlink_metadata()
        && (meta.file_type().is_symlink() || meta.is_file())
    {
        let canonical_file = candidate.canonicalize().map_err(|_| {
            if meta.file_type().is_symlink() {
                AssetError::InvalidPath
            } else {
                AssetError::NotFound
            }
        })?;
        if !canonical_file.starts_with(&canonical_root) {
            return Err(AssetError::InvalidPath);
        }
        if canonical_file.is_file() {
            let mime = mime_for_path(&canonical_file);
            return Ok(ResolvedAsset {
                path: canonical_file,
                mime,
            });
        }
    }

    if !rel.is_empty() && is_static_asset_extension(rel) {
        return Err(AssetError::NotFound);
    }

    index_page(&canonical_root)
}

/// Whether the path is the address of a page. The IDs in it are data, so a dot or an encoded slash
/// there names no file.
fn is_page(raw_path: &str) -> bool {
    parse_page_address(&format!(
        "/{}",
        raw_path.strip_prefix('/').unwrap_or(raw_path)
    ))
    .is_ok_and(|address| {
        !matches!(
            address.page,
            Page::Workspace { address }
                | Page::Tasks { address, .. }
                | Page::Task { address, .. }
                | Page::Projects { address }
                | Page::Project { address, .. }
                | Page::Documents { address }
                | Page::Document { address, .. }
                | Page::SharedExplainers { address }
                | Page::SharedExplainer { address, .. }
                if address.as_str().eq_ignore_ascii_case("api")
        )
    })
}

fn index_page(canonical_root: &Path) -> Result<ResolvedAsset, AssetError> {
    let path = canonical_root
        .join("index.html")
        .canonicalize()
        .map_err(|_| AssetError::NotFound)?;
    if !path.starts_with(canonical_root) || !path.is_file() {
        return Err(AssetError::NotFound);
    }
    Ok(ResolvedAsset {
        path,
        mime: "text/html; charset=utf-8",
    })
}

/// Locates the bundled `apps/web/dist` directory in the packaged macOS app bundle (`Sigo.app/Contents/Resources/web-dist/`).
#[must_use]
pub(crate) fn resolve_bundled_web_dist() -> Option<PathBuf> {
    if let Ok(exe) = std::env::current_exe()
        && let Some(contents_dir) = exe.parent().and_then(Path::parent)
    {
        let bundled = contents_dir.join("Resources").join("web-dist");
        if bundled.join("index.html").is_file() {
            return Some(bundled);
        }
    }
    None
}

/// Validates that an external URL uses `http` or `https` strictly (rejecting `file://`,
/// `javascript:`, `sigo://`, `data:`, etc.).
#[must_use]
pub(crate) fn is_valid_external_http_url(raw: &str) -> bool {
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

fn is_app_blob_url(url: &str, origin_mode: &WebOriginMode) -> bool {
    let Some(inner) = url.strip_prefix("blob:") else {
        return false;
    };
    is_allowed_app_url(inner, origin_mode)
}

/// Whether the page may save this file. Only the Web surface itself saves what it made: an Explainer
/// in a frame does not, and no address of another site becomes a file.
#[must_use]
pub(crate) fn is_app_download(
    url: &str,
    is_from_main_frame: bool,
    origin_mode: &WebOriginMode,
) -> bool {
    is_from_main_frame && is_app_blob_url(url, origin_mode)
}

/// Classifies a `WKWebView` navigation request according to ADR-0087 §5:
/// - Main-frame and `target=_blank` navigations allow only the configured Web surface origin.
/// - External `http://` / `https://` navigations are cancelled and routed to the system browser.
/// - `mailto:` goes to the mail app only when the user clicked a link (`link_clicked`).
/// - Other schemes (`file://`, `javascript:`, `sigo://`, `data:`) are unconditionally cancelled.
/// - Subframes allow same-origin, `about:blank`, `about:srcdoc`, and same-origin `blob:` URLs
///   (supporting sandboxed Explainer iframes without letting them load arbitrary remote frames).
#[must_use]
pub(crate) fn classify_navigation(
    url: &str,
    is_main_frame: bool,
    is_new_window: bool,
    link_clicked: bool,
    origin_mode: &WebOriginMode,
) -> NavigationDecision {
    if is_new_window || is_main_frame {
        if is_allowed_app_url(url, origin_mode) {
            return NavigationDecision::Allow;
        }
        if is_valid_external_http_url(url) {
            return NavigationDecision::CancelAndOpenExternal;
        }
        if link_clicked && validate_link_url(url).is_ok() {
            return NavigationDecision::CancelAndOpenLink;
        }
        return NavigationDecision::Cancel;
    }

    if is_allowed_app_url(url, origin_mode)
        || url.eq_ignore_ascii_case("about:blank")
        || url.eq_ignore_ascii_case("about:srcdoc")
        || is_app_blob_url(url, origin_mode)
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
pub(crate) fn is_trusted_bridge_origin(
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
            let expected_port = dev
                .port
                .map_or(0_isize, |p| isize::try_from(p).unwrap_or(isize::MAX));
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
pub(crate) fn account_store_uuid(seed: &str) -> String {
    let trimmed = seed.trim();
    if is_valid_uuid(trimmed) {
        return trimmed.to_ascii_lowercase();
    }
    let mut hasher = Sha256::new();
    hasher.update(b"sigo.webview.store.v1:");
    hasher.update(trimmed.as_bytes());
    let digest = hasher.finalize();
    let mut b: [u8; 16] = digest.first_chunk().copied().unwrap_or_default();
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
pub(crate) fn initial_url(route: &str, origin_mode: &WebOriginMode) -> Option<String> {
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
pub(crate) fn js_string_literal(s: &str) -> String {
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
            // Writing to a `String` cannot fail.
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// The part of a URL that may be logged: queries, fragments, credentials and opaque bodies
/// (`data:`, `javascript:`) can hold tokens or page content.
pub(crate) fn url_for_log(raw: &str) -> String {
    let Ok(url) = Url::parse(raw) else {
        return String::from("<invalid URL>");
    };
    match url.host_str() {
        Some(host) => {
            let port = url
                .port()
                .map(|port| format!(":{port}"))
                .unwrap_or_default();
            format!("{}://{host}{port}{}", url.scheme(), url.path())
        }
        None => format!("{}:", url.scheme()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn logged_urls_name_the_place_without_its_secrets() {
        for (raw, logged) in [
            (
                "https://user:pass@example.com:8443/callback?code=secret#state=secret",
                "https://example.com:8443/callback",
            ),
            (
                "sigo-app://web/?service=https%3A%2F%2Fapi.example.com",
                "sigo-app://web/",
            ),
            ("data:text/html,secret", "data:"),
            ("javascript:alert('secret')", "javascript:"),
            ("not a url secret", "<invalid URL>"),
        ] {
            assert_eq!(url_for_log(raw), logged);
        }
    }

    #[test]
    fn only_a_link_the_user_followed_counts_as_clicked() {
        // Measured in a WKWebView on macOS 27: (navigationType, buttonNumber).
        let mouse_click = (0, 1);
        let return_on_the_focused_link = (0, 1);
        let script_click = (0, 0);
        let script_navigation = (-1, 0);
        let followed = |(kind, button)| is_link_followed_by_user(kind, button);
        assert!(followed(mouse_click));
        assert!(followed(return_on_the_focused_link));
        assert!(!followed(script_click));
        assert!(!followed(script_navigation));
    }

    #[test]
    fn navigation_policy_enforces_origin_and_rejects_dangerous_schemes() {
        let dev = WebOriginMode::DevOrigin("http://127.0.0.1:5173".into());
        assert_eq!(
            classify_navigation(
                "http://127.0.0.1:5173/payments/tasks",
                true,
                false,
                true,
                &dev
            ),
            NavigationDecision::Allow
        );
        assert_eq!(
            classify_navigation("https://docs.sigo.sh/guide", true, false, true, &dev),
            NavigationDecision::CancelAndOpenExternal
        );
        assert_eq!(
            classify_navigation("http://example.com/", true, true, true, &dev),
            NavigationDecision::CancelAndOpenExternal
        );
        assert_eq!(
            classify_navigation("file:///etc/passwd", true, false, true, &dev),
            NavigationDecision::Cancel
        );
        assert_eq!(
            classify_navigation("javascript:alert(1)", true, false, true, &dev),
            NavigationDecision::Cancel
        );
        assert_eq!(
            classify_navigation("sigo://auth?code=1", true, false, true, &dev),
            NavigationDecision::Cancel
        );
        assert_eq!(
            classify_navigation("data:text/html,<h1>hi</h1>", true, false, true, &dev),
            NavigationDecision::Cancel
        );
        assert_eq!(
            classify_navigation("about:srcdoc", false, false, true, &dev),
            NavigationDecision::Allow
        );
        assert_eq!(
            classify_navigation("https://evil.example/embed", false, false, true, &dev),
            NavigationDecision::Cancel
        );
    }

    #[test]
    fn mail_links_open_only_when_the_user_clicked_them() {
        let dev = WebOriginMode::DevOrigin("http://127.0.0.1:5173".into());
        let classify = |url: &str, main, new_window, clicked| {
            classify_navigation(url, main, new_window, clicked, &dev)
        };
        for new_window in [false, true] {
            assert_eq!(
                classify("mailto:a@b.c", true, new_window, true),
                NavigationDecision::CancelAndOpenLink
            );
            assert_eq!(
                classify("mailto:a@b.c", true, new_window, false),
                NavigationDecision::Cancel
            );
        }
        assert_eq!(
            classify("mailto:a@b.c", false, false, true),
            NavigationDecision::Cancel
        );
    }

    #[test]
    fn media_capture_is_denied_for_camera_microphone_and_both() {
        const WK_PERMISSION_DECISION_DENY: isize = 2;
        for camera_microphone_or_both in [0, 1, 2] {
            assert_eq!(
                media_capture_decision(camera_microphone_or_both),
                WK_PERMISSION_DECISION_DENY
            );
        }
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

    fn make_temp_dist(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "sigo-webview-policy-{tag}-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(dir.join("assets")).unwrap();
        std::fs::write(dir.join("index.html"), "<!doctype html><title>Sigo</title>").unwrap();
        std::fs::write(dir.join("assets/app.js"), "console.log('ok')").unwrap();
        std::fs::write(dir.join("assets/mod.mjs"), "export default 1").unwrap();
        std::fs::write(dir.join("assets/style.css"), "body{}").unwrap();
        std::fs::write(dir.join("assets/logo.svg"), "<svg/>").unwrap();
        std::fs::write(dir.join("assets/icon.png"), b"\x89PNG").unwrap();
        std::fs::write(dir.join("assets/font.woff2"), b"wOF2").unwrap();
        std::fs::write(dir.join("assets/vt.wasm"), b"\0asm").unwrap();
        std::fs::write(dir.join("assets/app.js.map"), "{}").unwrap();
        std::fs::write(dir.join("favicon.ico"), b"\0\0\x01\0").unwrap();
        std::fs::write(dir.join("version.json"), "{}").unwrap();
        dir
    }

    #[test]
    fn resolve_asset_serves_mime_types_and_spa_fallback() {
        let root = make_temp_dist("mime");
        let canonical = root.canonicalize().unwrap();

        let cases = [
            ("sigo-app://web/", "index.html", "text/html; charset=utf-8"),
            (
                "sigo-app://web/assets/app.js?v=1#top",
                "assets/app.js",
                "text/javascript; charset=utf-8",
            ),
            (
                "sigo-app://web/assets/mod.mjs",
                "assets/mod.mjs",
                "text/javascript; charset=utf-8",
            ),
            (
                "sigo-app://web/assets/style.css",
                "assets/style.css",
                "text/css; charset=utf-8",
            ),
            (
                "sigo-app://web/assets/logo.svg",
                "assets/logo.svg",
                "image/svg+xml",
            ),
            (
                "sigo-app://web/assets/icon.png",
                "assets/icon.png",
                "image/png",
            ),
            (
                "sigo-app://web/assets/font.woff2",
                "assets/font.woff2",
                "font/woff2",
            ),
            (
                "sigo-app://web/assets/vt.wasm",
                "assets/vt.wasm",
                "application/wasm",
            ),
            (
                "sigo-app://web/assets/app.js.map",
                "assets/app.js.map",
                "application/json; charset=utf-8",
            ),
            ("sigo-app://web/favicon.ico", "favicon.ico", "image/x-icon"),
            (
                "sigo-app://web/version.json",
                "version.json",
                "application/json; charset=utf-8",
            ),
            // Extensionless SPA routes fall back to index.html.
            (
                "sigo-app://web/payments/tasks/PAY-1",
                "index.html",
                "text/html; charset=utf-8",
            ),
            (
                "sigo-app://web/settings/appearance?tab=theme",
                "index.html",
                "text/html; charset=utf-8",
            ),
            // An ID in the address of a page is no file name.
            (
                "sigo-app://web/computers/e-1/connectors/github.js",
                "index.html",
                "text/html; charset=utf-8",
            ),
            (
                "sigo-app://web/computers/e-1/bots/iris/tasks/a%2Fb",
                "index.html",
                "text/html; charset=utf-8",
            ),
        ];

        for (url, expected_rel, expected_mime) in cases {
            let resolved = resolve_asset_path(&root, url).unwrap();
            assert_eq!(resolved.path, canonical.join(expected_rel), "url={url}");
            assert_eq!(resolved.mime, expected_mime, "url={url}");
        }

        // Missing static assets return NotFound rather than SPA fallback.
        for missing in [
            "sigo-app://web/assets/missing.js",
            "sigo-app://web/assets/missing.css",
            "sigo-app://web/assets/missing.woff2",
            "sigo-app://web/missing.webp",
            "sigo-app://web/package.json",
        ] {
            assert_eq!(
                resolve_asset_path(&root, missing),
                Err(AssetError::NotFound),
                "url={missing}"
            );
        }

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn resolve_asset_rejects_reserved_api_paths() {
        let root = make_temp_dist("api");
        for api_url in [
            "sigo-app://web/api",
            "sigo-app://web/api/",
            "sigo-app://web/api/missing",
            "sigo-app://web/api/terminals",
            "sigo-app://web/%61pi/missing",
            "sigo-app://web/API/missing",
            "sigo-app://web/api/tasks/PAY-1",
            "sigo-app://web/%61pi/documents",
            "sigo-app://web//api/terminals",
        ] {
            assert_eq!(
                resolve_asset_path(&root, api_url),
                Err(AssetError::ReservedApiPath),
                "url={api_url}"
            );
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn resolve_asset_blocks_traversal_separators_null_bytes_and_symlink_escapes() {
        let root = make_temp_dist("sec");
        let outside_dir =
            std::env::temp_dir().join(format!("sigo-webview-outside-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&outside_dir).unwrap();
        let secret = outside_dir.join("secret.txt");
        std::fs::write(&secret, "top-secret").unwrap();

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&secret, root.join("assets/escape-file.txt")).unwrap();
            std::os::unix::fs::symlink(&outside_dir, root.join("assets/escape-dir")).unwrap();
            std::os::unix::fs::symlink(
                outside_dir.join("does-not-exist.txt"),
                root.join("assets/dangling.txt"),
            )
            .unwrap();
        }

        // Wrong origins.
        assert_eq!(
            resolve_asset_path(&root, "sigo-app://evil/index.html"),
            Err(AssetError::InvalidOrigin)
        );
        assert_eq!(
            resolve_asset_path(&root, "https://api.sigo.sh/index.html"),
            Err(AssetError::InvalidOrigin)
        );

        // Dot segments, encoded dot segments, encoded slashes, backslashes, null bytes.
        for bad in [
            "sigo-app://web/../etc/passwd",
            "sigo-app://web/../../etc/passwd",
            "sigo-app://web/./index.html",
            "sigo-app://web/assets/./app.js",
            "sigo-app://web/assets/../index.html",
            "sigo-app://web/%2e%2e/etc/passwd",
            "sigo-app://web/%2E%2E/secret.txt",
            "sigo-app://web/%2e/index.html",
            "sigo-app://web/assets/..%2findex.html",
            "sigo-app://web/assets/%2e%2e%2fsecret.txt",
            "sigo-app://web/assets\\..\\secret.txt",
            "sigo-app://web/assets%5c..%5csecret.txt",
            "sigo-app://web/%2fetc%2fpasswd",
            "sigo-app://web/assets/app.js%00.png",
            "sigo-app://web/assets/app.js\0",
        ] {
            assert_eq!(
                resolve_asset_path(&root, bad),
                Err(AssetError::InvalidPath),
                "url={bad}"
            );
        }

        #[cfg(unix)]
        {
            assert_eq!(
                resolve_asset_path(&root, "sigo-app://web/assets/escape-file.txt"),
                Err(AssetError::InvalidPath)
            );
            assert_eq!(
                resolve_asset_path(&root, "sigo-app://web/assets/escape-dir/secret.txt"),
                Err(AssetError::InvalidPath)
            );
            assert_eq!(
                resolve_asset_path(&root, "sigo-app://web/assets/dangling.txt"),
                Err(AssetError::InvalidPath)
            );
        }

        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&outside_dir);
    }

    #[test]
    fn csp_enforces_directives_service_connect_src_and_blocks_injection() {
        let csp = build_csp(Some("https://api.sigo.sh/v1/ignored"));
        assert!(csp.contains("default-src 'self';"));
        assert!(csp.contains("script-src 'self' 'wasm-unsafe-eval';"));
        assert!(!csp.contains("script-src 'self' 'unsafe-inline'"));
        assert!(csp.contains("style-src 'self' 'unsafe-inline';"));
        assert!(csp.contains("connect-src 'self' https://api.sigo.sh wss://api.sigo.sh;"));
        assert!(csp.contains("img-src 'self' https: data: blob:;"));
        assert!(csp.contains("media-src 'self' blob:;"));
        assert!(csp.contains("font-src 'self' data:;"));
        assert!(csp.contains("frame-src 'self' blob: data:;"));
        assert!(csp.contains("object-src 'none';"));
        assert!(csp.contains("base-uri 'self';"));

        let local = build_csp(Some("http://127.0.0.1:18787"));
        assert!(local.contains("connect-src 'self' http://127.0.0.1:18787 ws://127.0.0.1:18787;"));

        // Injection attempt falls back to 'self' only.
        let injected = build_csp(Some("https://api.sigo.sh; script-src *"));
        assert!(injected.contains("connect-src 'self';"));
        assert!(!injected.contains("script-src *"));

        let none = build_csp(None);
        assert!(none.contains("connect-src 'self';"));
    }

    #[test]
    fn bundled_navigation_policy_confines_main_frame_to_sigo_app_web() {
        let bundled = WebOriginMode::BundledScheme {
            root: PathBuf::from("/tmp/web-dist"),
        };
        assert_eq!(
            classify_navigation(
                "sigo-app://web/workspaces/ws-1",
                true,
                false,
                true,
                &bundled
            ),
            NavigationDecision::Allow
        );
        assert_eq!(
            classify_navigation("https://example.com/docs", true, false, true, &bundled),
            NavigationDecision::CancelAndOpenExternal
        );
        assert_eq!(
            classify_navigation("http://example.com/", true, true, true, &bundled),
            NavigationDecision::CancelAndOpenExternal
        );
        assert_eq!(
            classify_navigation("sigo-app://other/index.html", true, false, true, &bundled),
            NavigationDecision::Cancel
        );
        assert_eq!(
            classify_navigation("file:///etc/passwd", true, false, true, &bundled),
            NavigationDecision::Cancel
        );
        assert_eq!(
            classify_navigation("javascript:alert(1)", true, false, true, &bundled),
            NavigationDecision::Cancel
        );
        assert_eq!(
            classify_navigation("blob:sigo-app://web/1234", false, false, true, &bundled),
            NavigationDecision::Allow
        );
    }

    #[test]
    fn only_the_web_surface_itself_saves_files() {
        let bundled = WebOriginMode::BundledScheme {
            root: PathBuf::from("/web-dist"),
        };
        assert!(is_app_download("blob:sigo-app://web/1234", true, &bundled));
        assert!(!is_app_download(
            "blob:sigo-app://web/1234",
            false,
            &bundled
        ));
        for url in [
            "blob:null/1234",
            "blob:https://evil.example/1234",
            "https://evil.example/run.dmg",
            "sigo-app://web/index.html",
            "data:text/html,hi",
            "file:///etc/passwd",
        ] {
            assert!(!is_app_download(url, true, &bundled), "{url}");
        }
    }
}
