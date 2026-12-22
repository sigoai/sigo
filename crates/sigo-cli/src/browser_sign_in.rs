//! Interactive browser PKCE sign-in using an ephemeral loopback HTTP listener (RFC 8252).

use sigo_types::secret::SecretString;
use std::time::Duration;
use zeroize::Zeroizing;

use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use sha2::{Digest, Sha256};
use sigo_service_client::account::{
    BrowserTokenExchange, CLI_CALLBACK_PATH, CLI_SIGN_IN_PATH, decode_pkce_authorization_code,
};
use sigo_service_client::{ServiceClient, ServiceOrigin};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use url::form_urlencoded;

use crate::child_env::launch_browser;
use crate::codes::ErrorCode;
use crate::output::{CliError, OutputWriter};

const CALLBACK_TIMEOUT: Duration = Duration::from_secs(300);
const MAX_REQUEST_BYTES: usize = 8192;
const MAX_CALLBACK_BODY_BYTES: usize = 2048;

const CALLBACK_PAGE_HEAD: &str = r#"<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Sigo CLI sign-in</title>
<p id="status">Returning to Sigo CLI...</p>
"#;

/// The exact text between the script tags. The page's CSP allows only its hash.
const CALLBACK_SCRIPT: &str = r#"
const body = location.hash.slice(1);
history.replaceState(null, "", location.pathname);
const status = document.getElementById("status");
fetch(location.pathname, { method: "POST", body: new URLSearchParams(body) }).then(
  response => { status.textContent = response.ok
    ? "Return to your terminal to finish signing in."
    : "This sign-in callback is invalid. Try again from your terminal."; },
  () => { status.textContent = "Sigo CLI is no longer waiting. Try again from your terminal."; }
);
"#;

fn callback_page() -> String {
    format!("{CALLBACK_PAGE_HEAD}<script>{CALLBACK_SCRIPT}</script></html>")
}

fn callback_script_csp_hash() -> String {
    STANDARD.encode(Sha256::digest(CALLBACK_SCRIPT.as_bytes()))
}

fn random_b64u_32() -> Result<SecretString, CliError> {
    let rng = SystemRandom::new();
    let mut bytes = Zeroizing::new([0u8; 32]);
    rng.fill(bytes.as_mut_slice()).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not start browser sign-in.",
            "sigo login",
        )
    })?;
    Ok(SecretString::new(URL_SAFE_NO_PAD.encode(bytes.as_slice())))
}

#[derive(Debug, Clone)]
enum CallbackOutcome {
    Code(SecretString),
    Denied,
}

pub async fn browser_sign_in(
    service: &ServiceOrigin,
    no_browser: bool,
    output: &mut OutputWriter<'_>,
) -> Result<BrowserTokenExchange, CliError> {
    let verifier = random_b64u_32()?;
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.expose_secret().as_bytes()));

    let listener = TcpListener::bind("127.0.0.1:0").await.map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not start browser sign-in.",
            "sigo login",
        )
    })?;
    let port = listener
        .local_addr()
        .map_err(|_| {
            CliError::new(
                ErrorCode::Failed,
                "Could not start browser sign-in.",
                "sigo login",
            )
        })?
        .port();

    let loopback_host = format!("127.0.0.1:{port}");
    let loopback_origin = format!("http://{loopback_host}");
    let state = format!("cli-{port}-{}", random_b64u_32()?.expose_secret());

    let mut sign_in_url = service.join(CLI_SIGN_IN_PATH).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not start browser sign-in.",
            "sigo login",
        )
    })?;
    sign_in_url
        .query_pairs_mut()
        .append_pair("state", &state)
        .append_pair("code_challenge", &challenge);

    let launched = if no_browser {
        false
    } else {
        launch_browser(sign_in_url.as_str()).await
    };
    if !launched {
        output.progress(&format!(
            "Open this URL in a browser that can reach {loopback_origin}:\n{}",
            sign_in_url.as_str()
        ));
    } else {
        output.progress("Finish signing in in your browser.");
    }

    let script_hash = callback_script_csp_hash();
    let outcome = wait_for_callback(
        listener,
        &loopback_host,
        &loopback_origin,
        &state,
        &script_hash,
    )
    .await;

    let code = match outcome {
        CallbackOutcome::Code(code) => code,
        CallbackOutcome::Denied => {
            return Err(CliError::new(
                ErrorCode::Failed,
                "Browser sign-in was denied or timed out.",
                "sigo login",
            ));
        }
    };

    let client = ServiceClient::new(service.clone()).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Could not complete browser sign-in.",
            "sigo login",
        )
    })?;
    client
        .exchange_browser_code(code.expose_secret(), &state, verifier.expose_secret())
        .await
        .map_err(|_| {
            CliError::new(
                ErrorCode::Failed,
                "Could not complete browser sign-in.",
                "sigo login",
            )
        })
}

async fn wait_for_callback(
    listener: TcpListener,
    expected_host: &str,
    expected_origin: &str,
    expected_state: &str,
    script_hash: &str,
) -> CallbackOutcome {
    let deadline = tokio::time::Instant::now() + CALLBACK_TIMEOUT;
    loop {
        let now = tokio::time::Instant::now();
        if now >= deadline {
            return CallbackOutcome::Denied;
        }
        let remaining = deadline - now;
        let accept = tokio::time::timeout(remaining, listener.accept()).await;
        let Ok(Ok((mut stream, _))) = accept else {
            return CallbackOutcome::Denied;
        };
        if let Some(outcome) = handle_connection(
            &mut stream,
            expected_host,
            expected_origin,
            expected_state,
            script_hash,
        )
        .await
        {
            return outcome;
        }
    }
}

async fn handle_connection(
    stream: &mut TcpStream,
    expected_host: &str,
    expected_origin: &str,
    expected_state: &str,
    script_hash: &str,
) -> Option<CallbackOutcome> {
    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 1024];
    let header_end = loop {
        let n = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut chunk))
            .await
            .ok()?
            .ok()?;
        if n == 0 {
            return None;
        }
        // `read` never reports more bytes than the buffer holds.
        buf.extend_from_slice(chunk.get(..n).unwrap_or_default());
        if let Some(pos) = find_header_end(&buf) {
            break pos;
        }
        if buf.len() > MAX_REQUEST_BYTES {
            let _ = write_response(stream, 400, "Bad Request", &[], &[]).await;
            return None;
        }
    };

    let header_text = std::str::from_utf8(buf.get(..header_end)?).ok()?;
    let mut lines = header_text.split("\r\n");
    let request_line = lines.next()?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next()?;
    let target = parts.next()?;

    let mut host: Option<&str> = None;
    let mut origin: Option<&str> = None;
    let mut content_length: usize = 0;

    for line in lines {
        if let Some((name, val)) = line.split_once(':') {
            let val = val.trim();
            if name.eq_ignore_ascii_case("host") {
                host = Some(val);
            } else if name.eq_ignore_ascii_case("origin") {
                origin = Some(val);
            } else if name.eq_ignore_ascii_case("content-length") {
                content_length = val.parse().unwrap_or(MAX_CALLBACK_BODY_BYTES + 1);
            }
        }
    }

    if host != Some(expected_host) || target != CLI_CALLBACK_PATH {
        let _ = write_response(stream, 404, "Not Found", &[], &[]).await;
        return None;
    }

    if method == "GET" {
        let csp = format!(
            "default-src 'none'; script-src 'sha256-{script_hash}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"
        );
        let _ = write_response(
            stream,
            200,
            "OK",
            &[
                ("Content-Type", "text/html; charset=utf-8"),
                ("Content-Security-Policy", &csp),
            ],
            callback_page().as_bytes(),
        )
        .await;
        return None;
    }

    if method != "POST" || origin != Some(expected_origin) {
        let _ = write_response(stream, 403, "Forbidden", &[], &[]).await;
        return None;
    }

    if content_length > MAX_CALLBACK_BODY_BYTES {
        let _ = write_response(stream, 400, "Bad Request", &[], &[]).await;
        return None;
    }

    let body_start = header_end + 4;
    let mut body = buf.get(body_start..).unwrap_or_default().to_vec();
    while body.len() < content_length {
        let n = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut chunk))
            .await
            .ok()?
            .ok()?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(chunk.get(..n).unwrap_or_default());
        if body.len() > MAX_CALLBACK_BODY_BYTES {
            let _ = write_response(stream, 400, "Bad Request", &[], &[]).await;
            return None;
        }
    }
    body.truncate(content_length);

    let outcome = parse_callback_body(&body, expected_state);
    match outcome {
        Some(res) => {
            let _ = write_response(stream, 204, "No Content", &[], &[]).await;
            Some(res)
        }
        None => {
            let _ = write_response(stream, 400, "Bad Request", &[], &[]).await;
            None
        }
    }
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn parse_callback_body(body: &[u8], expected_state: &str) -> Option<CallbackOutcome> {
    let mut error_param: Option<String> = None;
    let mut code_param: Option<String> = None;
    for (k, v) in form_urlencoded::parse(body) {
        if k == "error" && error_param.is_none() {
            error_param = Some(v.into_owned());
        } else if k == "code" && code_param.is_none() {
            code_param = Some(v.into_owned());
        }
    }
    if error_param.as_deref() == Some(expected_state) && code_param.is_none() {
        return Some(CallbackOutcome::Denied);
    }
    let decoded = decode_pkce_authorization_code(code_param.as_deref()?)?;
    if decoded.state == expected_state {
        Some(CallbackOutcome::Code(decoded.identifier))
    } else {
        None
    }
}

async fn write_response(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    extra_headers: &[(&str, &str)],
    body: &[u8],
) -> std::io::Result<()> {
    let mut head = format!(
        "HTTP/1.1 {status} {reason}\r\n\
         Cache-Control: no-store\r\n\
         Referrer-Policy: no-referrer\r\n\
         X-Content-Type-Options: nosniff\r\n\
         Connection: close\r\n\
         Content-Length: {}\r\n",
        body.len()
    );
    for (name, value) in extra_headers {
        head.push_str(name);
        head.push_str(": ");
        head.push_str(value);
        head.push_str("\r\n");
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes()).await?;
    if !body.is_empty() {
        stream.write_all(body).await?;
    }
    stream.flush().await?;
    stream.shutdown().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_denied_and_valid_callback_bodies() {
        let state = "cli-12345-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG";
        assert!(matches!(
            parse_callback_body(format!("error={state}").as_bytes(), state),
            Some(CallbackOutcome::Denied)
        ));
        let payload = URL_SAFE_NO_PAD.encode(format!(
            r#"{{"identifier":"AbCdEf0123456789abcd","state":"{state}"}}"#
        ));
        let Some(CallbackOutcome::Code(code)) =
            parse_callback_body(format!("code={payload}").as_bytes(), state)
        else {
            panic!("expected an authorization code");
        };
        assert_eq!(code.expose_secret(), "AbCdEf0123456789abcd");
        assert!(
            parse_callback_body(format!("code={payload}").as_bytes(), "cli-999-wrong").is_none()
        );
    }
}
