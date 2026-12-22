//! SSRF and HTTPS transport guard for custom model endpoints + test-only loopback overrides
//! matching `contexts/model-access/src/domain/endpoint-guard.ts` and `bot-runtime-storage.ts`.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

use url::Url;

use super::catalog::is_listed_provider;
use super::readiness::NormalizedModelError;

pub(crate) fn is_private_ipv4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    if a == 0 {
        return true; // 0.0.0.0/8
    }
    if a == 10 {
        return true; // 10.0.0.0/8 RFC1918
    }
    if a == 100 && (64..=127).contains(&b) {
        return true; // 100.64.0.0/10 CGNAT
    }
    if a == 127 {
        return true; // 127.0.0.0/8 loopback
    }
    if a == 169 && b == 254 {
        return true; // 169.254.0.0/16 link-local / cloud metadata
    }
    if a == 172 && (16..=31).contains(&b) {
        return true; // 172.16.0.0/12 RFC1918
    }
    if a == 192 && b == 0 && (c == 0 || c == 2) {
        return true; // 192.0.0.0/24, 192.0.2.0/24
    }
    if a == 192 && b == 168 {
        return true; // 192.168.0.0/16 RFC1918
    }
    if a == 198 && (b == 18 || b == 19) {
        return true; // 198.18.0.0/15 benchmark
    }
    if a == 198 && b == 51 && c == 100 {
        return true; // TEST-NET-2
    }
    if a == 203 && b == 0 && c == 113 {
        return true; // TEST-NET-3
    }
    a >= 224 // Multicast & reserved
}

pub(crate) fn is_private_or_reserved_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_private_ipv4(v4),
        IpAddr::V6(v6) => is_private_ipv6(v6),
    }
}

fn is_private_ipv6(v6: Ipv6Addr) -> bool {
    if v6.is_unspecified() || v6.is_loopback() {
        return true;
    }
    if let Some(mapped) = v6.to_ipv4_mapped() {
        return is_private_ipv4(mapped);
    }
    let segs = v6.segments();
    let first = segs[0];
    // fc00::/7 Unique local, fe80::/10 link-local, ff00::/8 multicast, 2001:db8::/32 docs.
    if (first & 0xfe00) == 0xfc00 {
        return true;
    }
    if (first & 0xffc0) == 0xfe80 {
        return true;
    }
    if (first & 0xff00) == 0xff00 {
        return true;
    }
    if first == 0x2001 && segs[1] == 0x0db8 {
        return true;
    }
    false
}

fn is_loopback_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.octets()[0] == 127,
        IpAddr::V6(v6) => {
            v6.is_loopback() || v6.to_ipv4_mapped().is_some_and(|v4| v4.octets()[0] == 127)
        }
    }
}

fn endpoint_error(code: &str, message: impl Into<String>) -> NormalizedModelError {
    NormalizedModelError {
        kind: "endpoint_rejected".to_owned(),
        code: code.to_owned(),
        message: message.into(),
        retryable: false,
        billing_mode: Some("custom_https".to_owned()),
        resets_at: None,
        http_status: None,
    }
}

#[expect(
    clippy::case_sensitive_file_extension_comparisons,
    reason = "DNS suffixes of an ASCII-lowercased hostname, not file extensions"
)]
fn is_blocked_hostname(hostname: &str, allow_loopback: bool) -> bool {
    let lower = hostname.trim_end_matches('.').to_ascii_lowercase();
    if lower == "localhost" || lower.ends_with(".localhost") {
        return !allow_loopback;
    }
    if lower.ends_with(".local") || lower.ends_with(".internal") || lower.ends_with(".home.arpa") {
        return true;
    }
    lower == "metadata.google.internal" || lower == "metadata"
}

/// Validates a custom endpoint URL against HTTPS-only and SSRF rules (literal + post-DNS).
pub(crate) async fn validate_custom_endpoint_url(
    raw_url: &str,
    allow_loopback_for_tests: bool,
) -> Result<String, NormalizedModelError> {
    let parsed = Url::parse(raw_url.trim()).map_err(|_| {
        endpoint_error(
            "invalid_endpoint_url",
            "Custom endpoint must be a valid HTTPS URL.",
        )
    })?;

    if parsed.scheme() != "https" {
        return Err(endpoint_error(
            "https_required",
            "Custom endpoints must use HTTPS; plain HTTP URLs are rejected.",
        ));
    }

    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(endpoint_error(
            "endpoint_userinfo_forbidden",
            "Custom endpoint URLs must not include embedded credentials.",
        ));
    }

    let Some(host_str) = parsed.host_str() else {
        return Err(endpoint_error(
            "invalid_endpoint_host",
            "Custom endpoint URL is missing a hostname.",
        ));
    };
    let hostname = host_str.trim_start_matches('[').trim_end_matches(']');
    if hostname.is_empty() {
        return Err(endpoint_error(
            "invalid_endpoint_host",
            "Custom endpoint URL is missing a hostname.",
        ));
    }

    if is_blocked_hostname(hostname, allow_loopback_for_tests) {
        return Err(endpoint_error(
            "private_endpoint_rejected",
            format!("Custom endpoint host \"{hostname}\" is not permitted."),
        ));
    }

    let normalized_url = parsed.as_str().trim_end_matches('/').to_owned();

    if let Ok(ip) = hostname.parse::<IpAddr>() {
        let blocked = if allow_loopback_for_tests {
            is_private_or_reserved_ip(ip) && !is_loopback_ip(ip)
        } else {
            is_private_or_reserved_ip(ip)
        };
        if blocked {
            return Err(endpoint_error(
                "private_ip_rejected",
                format!("Custom endpoint IP \"{hostname}\" is in a private or reserved range."),
            ));
        }
        return Ok(normalized_url);
    }

    let port = parsed.port_or_known_default().unwrap_or(443);
    let addrs = tokio::net::lookup_host((hostname, port))
        .await
        .map_err(|_| {
            endpoint_error(
                "endpoint_dns_failed",
                format!("Could not resolve custom endpoint host \"{hostname}\"."),
            )
        })?;
    let ips: Vec<IpAddr> = addrs.map(|sa| sa.ip()).collect();
    if ips.is_empty() {
        return Err(endpoint_error(
            "endpoint_dns_empty",
            format!("Custom endpoint host \"{hostname}\" did not resolve to any IP address."),
        ));
    }
    for ip in ips {
        let blocked = if allow_loopback_for_tests {
            is_private_or_reserved_ip(ip) && !is_loopback_ip(ip)
        } else {
            is_private_or_reserved_ip(ip)
        };
        if blocked {
            return Err(endpoint_error(
                "private_ip_rejected",
                format!(
                    "Custom endpoint host \"{hostname}\" resolved to a private or reserved IP address."
                ),
            ));
        }
    }

    Ok(normalized_url)
}

fn is_loopback_override_url(raw_url: &str) -> bool {
    let Ok(parsed) = Url::parse(raw_url) else {
        return false;
    };
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let lower = host.to_ascii_lowercase();
    matches!(lower.as_str(), "127.0.0.1" | "localhost" | "::1" | "[::1]")
}

fn is_test_override_allowed() -> bool {
    if std::env::var("SIGO_DAEMON_MANAGED").ok().as_deref() == Some("1")
        || std::env::var("SIGO_PACKAGED").ok().as_deref() == Some("1")
    {
        return false;
    }
    std::env::var("SIGO_TEST_MODE").ok().as_deref() == Some("1")
        || std::env::var("NODE_ENV").ok().as_deref() == Some("test")
}

/// Reads loopback-only provider base URL overrides (`SIGO_MODEL_PROVIDER_BASE_URLS`) in test mode.
pub(crate) fn read_provider_base_url_overrides() -> HashMap<String, String> {
    if !is_test_override_allowed() {
        return HashMap::new();
    }
    let Ok(raw) = std::env::var("SIGO_MODEL_PROVIDER_BASE_URLS") else {
        return HashMap::new();
    };
    let Ok(parsed) = serde_json::from_str::<HashMap<String, String>>(&raw) else {
        return HashMap::new();
    };
    for (provider, url) in &parsed {
        if !is_listed_provider(provider) || !is_loopback_override_url(url) {
            return HashMap::new();
        }
    }
    parsed
}

/// Returns true only when test mode explicitly permits loopback HTTPS custom endpoints.
pub(crate) fn allow_loopback_custom_endpoints() -> bool {
    is_test_override_allowed()
        && std::env::var("SIGO_CUSTOM_ENDPOINT_ALLOW_LOOPBACK")
            .ok()
            .as_deref()
            == Some("1")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn custom_endpoint_guard_rejects_plain_http_userinfo_and_private_ips() {
        let http_err = validate_custom_endpoint_url("http://api.example.com/v1", false)
            .await
            .unwrap_err();
        assert_eq!(http_err.code, "https_required");

        let userinfo_err =
            validate_custom_endpoint_url("https://user:pass@api.example.com/v1", false)
                .await
                .unwrap_err();
        assert_eq!(userinfo_err.code, "endpoint_userinfo_forbidden");

        let loopback_err = validate_custom_endpoint_url("https://127.0.0.1:8443/v1", false)
            .await
            .unwrap_err();
        assert_eq!(loopback_err.code, "private_ip_rejected");

        let metadata_err = validate_custom_endpoint_url("https://169.254.169.254/latest", false)
            .await
            .unwrap_err();
        assert_eq!(metadata_err.code, "private_ip_rejected");

        let rfc1918_err = validate_custom_endpoint_url("https://10.0.0.5/v1", true)
            .await
            .unwrap_err();
        assert_eq!(rfc1918_err.code, "private_ip_rejected");

        let ok_loopback = validate_custom_endpoint_url("https://127.0.0.1:8443/v1/", true)
            .await
            .unwrap();
        assert_eq!(ok_loopback, "https://127.0.0.1:8443/v1");
    }
}
