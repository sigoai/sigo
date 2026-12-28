//! Finds how a remote MCP server signs in: its protected resource metadata (RFC 9728) names an
//! authorization server, whose metadata (RFC 8414) names the endpoints.

use serde::Deserialize;
use serde::de::DeserializeOwned;
use url::Url;

use super::OAuthError;
use crate::http::{
    BearerChallenge, ConnectorHttpClient, ConnectorHttpError, assert_allowed_connector_url,
};

/// How to sign in to one server.
#[derive(Debug, Clone)]
pub(crate) struct SignInOffer {
    /// The server as its metadata names it.
    pub resource: String,
    pub scopes: Vec<String>,
    pub server: AuthorizationServer,
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct AuthorizationServer {
    pub issuer: String,
    pub authorization_endpoint: String,
    pub token_endpoint: String,
    pub registration_endpoint: Option<String>,
    pub revocation_endpoint: Option<String>,
    #[serde(default)]
    pub scopes_supported: Vec<String>,
    #[serde(default)]
    pub token_endpoint_auth_methods_supported: Vec<String>,
    #[serde(default)]
    pub code_challenge_methods_supported: Vec<String>,
    #[serde(default)]
    pub client_id_metadata_document_supported: bool,
    #[serde(default)]
    pub authorization_response_iss_parameter_supported: bool,
}

#[derive(Deserialize)]
struct ProtectedResource {
    resource: String,
    #[serde(default)]
    authorization_servers: Vec<String>,
    #[serde(default)]
    scopes_supported: Vec<String>,
}

pub(crate) async fn discover(
    http: &ConnectorHttpClient,
    server_url: &str,
) -> Result<SignInOffer, OAuthError> {
    let server_url = assert_allowed_connector_url(server_url)?;
    let challenge = http
        .sign_in_challenge(&server_url)
        .await?
        .ok_or(OAuthError::NotNeeded)?;
    read_offer(http, server_url, challenge).await
}

/// The offer of a server that did not ask for a sign-in, from the addresses that RFC 9728 gives it.
pub(crate) async fn discover_unasked(
    http: &ConnectorHttpClient,
    server_url: &str,
) -> Result<SignInOffer, OAuthError> {
    let server_url = assert_allowed_connector_url(server_url)?;
    read_offer(http, server_url, BearerChallenge::default()).await
}

async fn read_offer(
    http: &ConnectorHttpClient,
    server_url: Url,
    challenge: BearerChallenge,
) -> Result<SignInOffer, OAuthError> {
    let described_at = match challenge.resource_metadata {
        Some(address) => vec![follow(&server_url, &address)?],
        None => vec![
            well_known(&server_url, "oauth-protected-resource", true),
            well_known(&server_url, "oauth-protected-resource", false),
        ],
    };
    let resource = first_document::<ProtectedResource>(http, &described_at)
        .await?
        .filter(|resource| covers(&resource.resource, &server_url))
        .ok_or(OAuthError::Unsupported("it does not say where to sign in"))?;
    let issuer = resource
        .authorization_servers
        .first()
        .ok_or(OAuthError::Unsupported("it does not say where to sign in"))?;
    let issuer = follow(&server_url, issuer)?;

    let server = first_document::<AuthorizationServer>(
        http,
        &[
            well_known(&issuer, "oauth-authorization-server", true),
            well_known(&issuer, "openid-configuration", true),
            appended_well_known(&issuer),
        ],
    )
    .await?
    .filter(|server| same_address(&server.issuer, issuer.as_str()))
    .ok_or(OAuthError::Unsupported(
        "its sign-in page has no description",
    ))?;
    if !server
        .code_challenge_methods_supported
        .iter()
        .any(|method| method == "S256")
    {
        return Err(OAuthError::Unsupported("its sign-in does not check PKCE"));
    }
    for endpoint in [&server.authorization_endpoint, &server.token_endpoint]
        .into_iter()
        .chain(&server.registration_endpoint)
        .chain(&server.revocation_endpoint)
    {
        follow(&server_url, endpoint)?;
    }

    // The scopes of the challenge are those this server needs; the metadata lists all it knows.
    let mut scopes = match challenge.scope {
        Some(scope) => scope.split_whitespace().map(ToOwned::to_owned).collect(),
        None => resource.scopes_supported,
    };
    // Without it, some servers issue no refresh token and the sign-in ends within the day.
    let offline = "offline_access";
    if server.scopes_supported.iter().any(|scope| scope == offline)
        && !scopes.iter().any(|scope| scope == offline)
    {
        scopes.push(offline.to_owned());
    }
    Ok(SignInOffer {
        resource: resource.resource,
        scopes,
        server,
    })
}

/// An address that a server told us to use. One on this computer is taken only from a server on this
/// computer, so a remote one cannot make the Host daemon call its neighbors.
fn follow(server_url: &Url, address: &str) -> Result<Url, ConnectorHttpError> {
    let url = assert_allowed_connector_url(address)?;
    if url.scheme() != "https" && server_url.scheme() == "https" {
        return Err(ConnectorHttpError::InvalidUrl(
            "The service names a sign-in address on this computer.".to_owned(),
        ));
    }
    Ok(url)
}

/// `/.well-known/<name>`, followed by the path of `base` when `with_path`.
fn well_known(base: &Url, name: &str, with_path: bool) -> Url {
    let path = if with_path {
        base.path().trim_end_matches('/')
    } else {
        ""
    };
    let mut url = base.clone();
    url.set_path(&format!("/.well-known/{name}{path}"));
    url.set_query(None);
    url
}

/// The place that OpenID Connect Discovery gives an issuer with a path.
fn appended_well_known(issuer: &Url) -> Url {
    let mut url = issuer.clone();
    url.set_path(&format!(
        "{}/.well-known/openid-configuration",
        issuer.path().trim_end_matches('/')
    ));
    url
}

async fn first_document<T: DeserializeOwned>(
    http: &ConnectorHttpClient,
    addresses: &[Url],
) -> Result<Option<T>, OAuthError> {
    for (index, address) in addresses.iter().enumerate() {
        // An issuer or a server without a path gives the same address twice.
        if addresses.iter().take(index).any(|seen| seen == address) {
            continue;
        }
        if let Some(document) = read_document(http, address).await? {
            return Ok(Some(document));
        }
    }
    Ok(None)
}

/// The document at `address`, or `None` where there is none that can be read.
async fn read_document<T: DeserializeOwned>(
    http: &ConnectorHttpClient,
    address: &Url,
) -> Result<Option<T>, OAuthError> {
    let reply = http.get_json(address).await?;
    if reply.status >= 500 {
        return Err(OAuthError::from_reply(&reply));
    }
    Ok(serde_json::from_value(reply.body)
        .ok()
        .filter(|_| reply.status < 300))
}

/// Whether metadata for `resource` speaks for `server_url`: the same origin, and its path or a
/// parent of it.
fn covers(resource: &str, server_url: &Url) -> bool {
    let Ok(resource) = Url::parse(resource) else {
        return false;
    };
    let parent = resource.path().trim_end_matches('/');
    resource.origin() == server_url.origin()
        && server_url
            .path()
            .strip_prefix(parent)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

/// Compares two issuers. A bare origin is written with a slash at its end and without one.
pub(super) fn same_address(left: &str, right: &str) -> bool {
    left.trim_end_matches('/') == right.trim_end_matches('/')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(raw: &str) -> Url {
        Url::parse(raw).unwrap()
    }

    #[test]
    fn a_remote_server_cannot_send_the_host_daemon_to_this_computer() {
        let remote = url("https://mcp.example/mcp");
        assert!(follow(&remote, "https://login.example/token").is_ok());
        assert!(follow(&remote, "http://127.0.0.1:8080/token").is_err());
        assert!(follow(&remote, "javascript:alert(1)").is_err());
        let local = url("http://127.0.0.1:9000/mcp");
        assert!(follow(&local, "http://127.0.0.1:8080/token").is_ok());
    }

    #[test]
    fn metadata_speaks_only_for_its_own_server_and_what_is_below_it() {
        let server = url("https://mcp.example/team/mcp");
        for resource in [
            "https://mcp.example/team/mcp",
            "https://mcp.example/team/",
            "https://mcp.example",
        ] {
            assert!(covers(resource, &server), "{resource}");
        }
        for resource in [
            "https://mcp.example/team/m",
            "https://other.example/team/mcp",
            "http://mcp.example/team/mcp",
            "mcp",
        ] {
            assert!(!covers(resource, &server), "{resource}");
        }
    }

    #[test]
    fn an_issuer_with_a_path_keeps_it_behind_the_well_known_name() {
        let issuer = url("https://login.example/tenant/");
        assert_eq!(
            well_known(&issuer, "oauth-authorization-server", true).as_str(),
            "https://login.example/.well-known/oauth-authorization-server/tenant"
        );
        assert_eq!(
            appended_well_known(&issuer).as_str(),
            "https://login.example/tenant/.well-known/openid-configuration"
        );
    }
}
