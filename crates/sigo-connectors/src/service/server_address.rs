//! What the owner entered as the address of a server. Sigo connects to remote servers only
//! (ADR-0107), so a command, request headers and a configuration for another app are told apart from
//! a mistyped address.

use sigo_rpc::{StatusCode, Trailer};
use sigo_types::error::codes;
use url::Url;

use super::invalid_request;
use crate::http::{ConnectorHttpError, assert_allowed_connector_url};

const MAX_ADDRESS_CHARS: usize = 1024;

const COMMAND: &str = "This is a command. Sigo connects only to a server with an address that starts with https://. Ask the people who run it for that address.";
const HEADERS: &str = "Sigo does not send request headers of your own. Enter the address alone, and if the server gave you a token, choose Paste a token.";
const CONFIGURATION: &str =
    "This is a configuration for another app. Enter only the address of the server from it.";

/// Programs that start a local server, as its instructions name them.
const LAUNCHERS: &[&str] = &[
    "npx", "npm", "pnpm", "yarn", "bunx", "bun", "node", "deno", "uvx", "uv", "pipx", "python",
    "python3", "docker", "podman", "go", "cargo", "sh", "bash",
];

pub(super) fn parse_server_address(entered: &str) -> Result<Url, Trailer> {
    let entered = entered.trim();
    if entered.is_empty() {
        return Err(invalid_request("Enter the address of the server."));
    }
    if entered.starts_with(['{', '[', '"']) {
        return Err(unsupported(if entered.contains("\"headers\"") {
            HEADERS
        } else if entered.contains("\"command\"") {
            COMMAND
        } else {
            CONFIGURATION
        }));
    }
    let mut words = entered.split_whitespace();
    let first = words.next().unwrap_or_default();
    let has_scheme = first.contains("://");
    if words.next().is_some() {
        return Err(unsupported(if has_scheme { HEADERS } else { COMMAND }));
    }
    if first.starts_with("stdio:")
        || (!has_scheme && (first.starts_with(['/', '.', '~']) || LAUNCHERS.contains(&first)))
    {
        return Err(unsupported(COMMAND));
    }

    let mut url = if has_scheme {
        assert_allowed_connector_url(first)
    } else {
        assert_allowed_connector_url(&format!("https://{first}"))
    }
    .map_err(|error| {
        invalid_request(match error {
            ConnectorHttpError::InvalidUrl(reason) => {
                format!("{reason} Enter an address that starts with https://.")
            }
            other => other.to_string(),
        })
    })?;
    url.set_fragment(None);
    if url.as_str().len() > MAX_ADDRESS_CHARS {
        return Err(invalid_request(format!(
            "This address is longer than {MAX_ADDRESS_CHARS} characters. Enter a shorter one."
        )));
    }
    Ok(url)
}

fn unsupported(message: &str) -> Trailer {
    Trailer::error(StatusCode::InvalidArgument, codes::UNSUPPORTED, message)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_is_taken_with_or_without_its_scheme() {
        for (entered, address) in [
            (" https://Wiki.example/mcp ", "https://wiki.example/mcp"),
            ("wiki.example/mcp#tools", "https://wiki.example/mcp"),
            ("wiki.example:8443", "https://wiki.example:8443/"),
            ("http://127.0.0.1:9000/mcp", "http://127.0.0.1:9000/mcp"),
        ] {
            assert_eq!(parse_server_address(entered).unwrap().as_str(), address);
        }
    }

    #[test]
    fn what_sigo_does_not_support_is_named_with_the_reason() {
        for (entered, message) in [
            ("npx -y @acme/wiki-mcp", COMMAND),
            ("uvx", COMMAND),
            ("/usr/local/bin/wiki-mcp", COMMAND),
            ("stdio://wiki-mcp", COMMAND),
            (r#"{"wiki": {"command": "npx"}}"#, COMMAND),
            (
                r#"{"url": "https://wiki.example/mcp", "headers": {}}"#,
                HEADERS,
            ),
            ("https://wiki.example/mcp -H 'X-Key: 1'", HEADERS),
            (r#"{"url": "https://wiki.example/mcp"}"#, CONFIGURATION),
        ] {
            let refused = parse_server_address(entered).unwrap_err();
            assert_eq!(refused.domain_code, codes::UNSUPPORTED, "{entered}");
            assert_eq!(refused.message, message, "{entered}");
        }
        for entered in [
            "",
            "http://wiki.example/mcp",
            "ftp://wiki.example",
            "https://me:secret@wiki.example/mcp",
            "https://",
            &format!("https://wiki.example/{}", "x".repeat(1024)),
        ] {
            let refused = parse_server_address(entered).unwrap_err();
            assert_eq!(refused.domain_code, codes::INVALID_REQUEST, "{entered}");
            assert!(refused.message.contains("Enter"), "{}", refused.message);
        }
    }
}
