//! Isolated loopback HTTP handling and strict upstream response filtering.

use std::{collections::BTreeMap, time::Duration};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use super::{PreviewOutcome, PreviewProxy, ValidatedLoopbackTarget};

/// Security CSP applied to all proxied preview documents so preview code cannot escape into Sigo's origin.
pub(super) const LIVE_PREVIEW_CSP: &str =
    "sandbox allow-scripts allow-forms allow-popups allow-downloads; frame-ancestors 'none'";

pub(super) const ERROR_CSP: &str = "default-src 'none'; frame-ancestors 'none'";
const PROXY_TIMEOUT: Duration = Duration::from_secs(15);
const HTTP_READ_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_HTTP_HEADER_BYTES: usize = 16 * 1024;
const MAX_UPSTREAM_HEADER_BYTES: usize = 64 * 1024;
const MAX_DIRECT_PREVIEW_BODY_BYTES: usize = 32 * 1024 * 1024;
const STRIPPED_UPSTREAM_HEADERS: &[&str] = &[
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "set-cookie",
    "content-length",
    "content-encoding",
    // Never let upstream preview servers overwrite Sigo's security headers.
    "cache-control",
    "referrer-policy",
    "x-content-type-options",
    "content-security-policy",
    "content-security-policy-report-only",
    "x-frame-options",
    "x-sigo-live-preview",
    "access-control-allow-origin",
    "access-control-allow-credentials",
    "access-control-allow-headers",
    "access-control-allow-methods",
];

pub(super) async fn handle_isolated_connection(
    mut stream: TcpStream,
    port: u16,
    broker: PreviewProxy,
) -> std::io::Result<()> {
    let Some(req) = read_http_head(&mut stream).await? else {
        return Ok(());
    };
    let expected_ip = format!("127.0.0.1:{port}");
    let expected_lh = format!("localhost:{port}");
    let host_ok = req
        .header("host")
        .is_some_and(|h| h == expected_ip || h == expected_lh);
    if !host_ok {
        let outcome = json_error_outcome(403, "wrong_host", &[]);
        return write_outcome(&mut stream, &outcome).await;
    }

    let outcome = broker
        .process_request(
            &req.method,
            &req.target,
            req.header("cookie"),
            req.header("accept"),
            MAX_DIRECT_PREVIEW_BODY_BYTES,
        )
        .await;
    write_outcome(&mut stream, &outcome).await
}

struct ParsedHttpHead {
    method: String,
    target: String,
    headers: Vec<(String, String)>,
}

impl ParsedHttpHead {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }
}

async fn read_http_head(stream: &mut TcpStream) -> std::io::Result<Option<ParsedHttpHead>> {
    let mut buf = Vec::with_capacity(2048);
    let mut tmp = [0u8; 2048];
    let header_end = loop {
        if let Some(pos) = find_header_end(&buf) {
            break pos;
        }
        if buf.len() >= MAX_HTTP_HEADER_BYTES {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "HTTP headers exceed limit",
            ));
        }
        let n = tokio::time::timeout(HTTP_READ_TIMEOUT, stream.read(&mut tmp))
            .await
            .map_err(|_| {
                std::io::Error::new(std::io::ErrorKind::TimedOut, "HTTP read timeout")
            })??;
        if n == 0 {
            if buf.is_empty() {
                return Ok(None);
            }
            return Err(std::io::Error::new(
                std::io::ErrorKind::UnexpectedEof,
                "Truncated HTTP request",
            ));
        }
        // `read` never reports more bytes than the buffer holds.
        buf.extend_from_slice(tmp.get(..n).unwrap_or_default());
    };

    let head_str = std::str::from_utf8(buf.get(..header_end).unwrap_or_default())
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidData, "Non-UTF8 headers"))?;
    let mut lines = head_str.split("\r\n");
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts
        .next()
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidData, "Missing method"))?
        .to_owned();
    let target = parts
        .next()
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidData, "Missing target"))?
        .to_owned();
    let mut headers = Vec::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.push((k.trim().to_owned(), v.trim().to_owned()));
        }
    }
    Ok(Some(ParsedHttpHead {
        method,
        target,
        headers,
    }))
}

// ---- Pure `tokio::net::TcpStream` HTTP/1.1 Loopback Reverse Proxy ----

pub(super) async fn proxy_loopback_http(
    method: &str,
    target: &ValidatedLoopbackTarget,
    upstream_target: &str,
    accept: Option<&str>,
    max_body_bytes: usize,
) -> PreviewOutcome {
    let result = tokio::time::timeout(
        PROXY_TIMEOUT,
        proxy_loopback_http_inner(method, target, upstream_target, accept, max_body_bytes),
    )
    .await;

    match result {
        Ok(Ok(outcome)) => outcome,
        Ok(Err(ProxyError::PayloadTooLarge)) => {
            json_error_outcome(502, "preview_payload_too_large", &[])
        }
        Ok(Err(ProxyError::Unreachable)) | Err(_) => {
            json_error_outcome(502, "preview_upstream_unreachable", &[])
        }
    }
}

enum ProxyError {
    Unreachable,
    PayloadTooLarge,
}

async fn proxy_loopback_http_inner(
    method: &str,
    target: &ValidatedLoopbackTarget,
    upstream_target: &str,
    accept: Option<&str>,
    max_body_bytes: usize,
) -> Result<PreviewOutcome, ProxyError> {
    let mut stream = TcpStream::connect(target.connect_addr)
        .await
        .map_err(|_| ProxyError::Unreachable)?;

    let mut req_buf = format!(
        "{method} {upstream_target} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n",
        target.host_header
    );
    if let Some(acc) = accept {
        let sanitized: String = acc.chars().filter(|&c| c != '\r' && c != '\n').collect();
        if !sanitized.is_empty() && sanitized.len() <= 1024 {
            req_buf.push_str("Accept: ");
            req_buf.push_str(&sanitized);
            req_buf.push_str("\r\n");
        }
    }
    req_buf.push_str("\r\n");

    stream
        .write_all(req_buf.as_bytes())
        .await
        .map_err(|_| ProxyError::Unreachable)?;

    // Read response header block.
    let mut raw = Vec::with_capacity(4096);
    let mut tmp = vec![0u8; 4096];
    let header_end = loop {
        if let Some(pos) = find_header_end(&raw) {
            break pos;
        }
        if raw.len() >= MAX_UPSTREAM_HEADER_BYTES {
            return Err(ProxyError::Unreachable);
        }
        let n = stream
            .read(&mut tmp)
            .await
            .map_err(|_| ProxyError::Unreachable)?;
        if n == 0 {
            return Err(ProxyError::Unreachable);
        }
        raw.extend_from_slice(tmp.get(..n).unwrap_or_default());
    };

    let head = raw.get(..header_end).ok_or(ProxyError::Unreachable)?;
    let head_str = std::str::from_utf8(head).map_err(|_| ProxyError::Unreachable)?;
    let mut lines = head_str.split("\r\n");
    let status_line = lines.next().ok_or(ProxyError::Unreachable)?;
    let status: u16 = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .filter(|&c| (100..=599).contains(&c))
        .ok_or(ProxyError::Unreachable)?;

    let mut headers = BTreeMap::new();
    let mut is_chunked = false;
    let mut content_length: Option<usize> = None;

    for line in lines {
        let Some((name, val)) = line.split_once(':') else {
            continue;
        };
        let key = name.trim();
        let value = val.trim();
        let lower = key.to_ascii_lowercase();
        if lower == "transfer-encoding" && value.to_ascii_lowercase().contains("chunked") {
            is_chunked = true;
        }
        if lower == "content-length"
            && let Ok(parsed_len) = value.parse::<usize>()
        {
            content_length = Some(parsed_len);
        }
        if STRIPPED_UPSTREAM_HEADERS.contains(&lower.as_str()) {
            continue;
        }
        headers.insert(key.to_owned(), value.to_owned());
    }

    // Always enforce security headers AFTER copying upstream headers so upstream can never overwrite them.
    headers.insert("Cache-Control".to_owned(), "no-store".to_owned());
    headers.insert("Referrer-Policy".to_owned(), "no-referrer".to_owned());
    headers.insert("X-Content-Type-Options".to_owned(), "nosniff".to_owned());
    headers.insert(
        "Content-Security-Policy".to_owned(),
        LIVE_PREVIEW_CSP.to_owned(),
    );
    headers.insert("X-Sigo-Live-Preview".to_owned(), "authenticated".to_owned());

    if method == "HEAD" || matches!(status, 100..=199 | 204 | 304) {
        return Ok(PreviewOutcome {
            status,
            headers,
            body: Vec::new(),
        });
    }

    let leftover = raw.get(header_end + 4..).unwrap_or_default();
    let body = if is_chunked {
        read_chunked_body(&mut stream, leftover, max_body_bytes).await?
    } else if let Some(expected) = content_length {
        if expected > max_body_bytes {
            return Err(ProxyError::PayloadTooLarge);
        }
        read_exact_body(&mut stream, leftover, expected).await?
    } else {
        read_eof_body(&mut stream, leftover, max_body_bytes).await?
    };

    Ok(PreviewOutcome {
        status,
        headers,
        body,
    })
}

async fn read_exact_body(
    stream: &mut TcpStream,
    leftover: &[u8],
    expected: usize,
) -> Result<Vec<u8>, ProxyError> {
    let mut body = Vec::with_capacity(expected);
    let take = expected.min(leftover.len());
    body.extend_from_slice(leftover.get(..take).unwrap_or_default());
    let mut tmp = vec![0u8; 8192];
    while body.len() < expected {
        let to_read = (expected - body.len()).min(tmp.len());
        let n = stream
            .read(tmp.get_mut(..to_read).unwrap_or_default())
            .await
            .map_err(|_| ProxyError::Unreachable)?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(tmp.get(..n).unwrap_or_default());
    }
    Ok(body)
}

async fn read_eof_body(
    stream: &mut TcpStream,
    leftover: &[u8],
    max_body_bytes: usize,
) -> Result<Vec<u8>, ProxyError> {
    if leftover.len() > max_body_bytes {
        return Err(ProxyError::PayloadTooLarge);
    }
    let mut body = leftover.to_vec();
    let mut tmp = vec![0u8; 8192];
    loop {
        let n = stream
            .read(&mut tmp)
            .await
            .map_err(|_| ProxyError::Unreachable)?;
        if n == 0 {
            break;
        }
        if body.len().saturating_add(n) > max_body_bytes {
            return Err(ProxyError::PayloadTooLarge);
        }
        body.extend_from_slice(tmp.get(..n).unwrap_or_default());
    }
    Ok(body)
}

async fn read_chunked_body(
    stream: &mut TcpStream,
    leftover: &[u8],
    max_body_bytes: usize,
) -> Result<Vec<u8>, ProxyError> {
    let mut wire = leftover.to_vec();
    let mut out = Vec::new();
    let mut tmp = vec![0u8; 8192];
    let mut cursor = 0usize;

    loop {
        // Ensure we have the chunk size line ending in `\r\n`.
        let line_end = loop {
            if let Some(rel) = wire.get(cursor..).and_then(find_crlf) {
                break cursor + rel;
            }
            if wire.len() - cursor > 1024 {
                return Err(ProxyError::Unreachable);
            }
            let n = stream
                .read(&mut tmp)
                .await
                .map_err(|_| ProxyError::Unreachable)?;
            if n == 0 {
                return Err(ProxyError::Unreachable);
            }
            wire.extend_from_slice(tmp.get(..n).unwrap_or_default());
        };

        let size_line = wire.get(cursor..line_end).ok_or(ProxyError::Unreachable)?;
        let size_line = std::str::from_utf8(size_line).map_err(|_| ProxyError::Unreachable)?;
        let size_hex = size_line.split(';').next().unwrap_or("").trim();
        let chunk_size =
            usize::from_str_radix(size_hex, 16).map_err(|_| ProxyError::Unreachable)?;
        cursor = line_end + 2;

        if chunk_size == 0 {
            break;
        }
        if out.len().saturating_add(chunk_size) > max_body_bytes {
            return Err(ProxyError::PayloadTooLarge);
        }

        let needed = cursor + chunk_size + 2;
        while wire.len() < needed {
            let n = stream
                .read(&mut tmp)
                .await
                .map_err(|_| ProxyError::Unreachable)?;
            if n == 0 {
                return Err(ProxyError::Unreachable);
            }
            wire.extend_from_slice(tmp.get(..n).unwrap_or_default());
        }

        out.extend_from_slice(
            wire.get(cursor..cursor + chunk_size)
                .ok_or(ProxyError::Unreachable)?,
        );
        cursor = needed;
        if cursor > 64 * 1024 {
            wire.drain(..cursor);
            cursor = 0;
        }
    }

    Ok(out)
}

// ---- HTTP Formatting & Security Utilities ----

pub(super) fn json_error_outcome(
    status: u16,
    error: &str,
    extra_headers: &[(&str, &str)],
) -> PreviewOutcome {
    let mut headers = BTreeMap::new();
    for &(k, v) in extra_headers {
        headers.insert(k.to_owned(), v.to_owned());
    }
    headers.insert("Content-Type".to_owned(), "application/json".to_owned());
    headers.insert("Cache-Control".to_owned(), "no-store".to_owned());
    headers.insert("X-Content-Type-Options".to_owned(), "nosniff".to_owned());
    headers.insert("Referrer-Policy".to_owned(), "no-referrer".to_owned());
    headers.insert("Content-Security-Policy".to_owned(), ERROR_CSP.to_owned());
    let body = serde_json::json!({ "error": error })
        .to_string()
        .into_bytes();
    PreviewOutcome {
        status,
        headers,
        body,
    }
}

async fn write_outcome(stream: &mut TcpStream, outcome: &PreviewOutcome) -> std::io::Result<()> {
    let reason = status_reason(outcome.status);
    let mut head = format!(
        "HTTP/1.1 {} {reason}\r\nContent-Length: {}\r\nConnection: close\r\n",
        outcome.status,
        outcome.body.len()
    );
    for (k, v) in &outcome.headers {
        head.push_str(k);
        head.push_str(": ");
        head.push_str(v);
        head.push_str("\r\n");
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes()).await?;
    if !outcome.body.is_empty() {
        stream.write_all(&outcome.body).await?;
    }
    stream.flush().await
}

fn status_reason(status: u16) -> &'static str {
    match status {
        204 => "No Content",
        301 => "Moved Permanently",
        302 => "Found",
        304 => "Not Modified",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        500 => "Internal Server Error",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        // `200` and codes this broker never sends.
        _ => "OK",
    }
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn find_crlf(buf: &[u8]) -> Option<usize> {
    buf.windows(2).position(|w| w == b"\r\n")
}
