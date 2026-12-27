//! Dynamic client registration (RFC 7591), for authorization servers that do not read the client
//! metadata document of the account service.

use serde::Deserialize;
use serde_json::json;
use sigo_types::id::OAuthClientId;
use sigo_types::secret::SecretString;

use super::{AuthorizationServer, ClientAuth, OAuthClient, OAuthError};
use crate::http::{ConnectorHttpClient, ConnectorHttpError};

/// What an authorization server answered to a registration.
#[derive(Debug, Clone)]
pub(crate) struct Registration {
    pub client: OAuthClient,
    /// When the client secret ends, in milliseconds. `None` for one that does not.
    pub expires_at: Option<i64>,
}

#[derive(Deserialize)]
struct Registered {
    client_id: OAuthClientId,
    client_secret: Option<SecretString>,
    /// Seconds since 1970, 0 for never.
    #[serde(default)]
    client_secret_expires_at: i64,
    token_endpoint_auth_method: Option<String>,
}

pub(crate) async fn register(
    http: &ConnectorHttpClient,
    server: &AuthorizationServer,
    redirect_uri: &str,
) -> Result<Registration, OAuthError> {
    let endpoint = server
        .registration_endpoint
        .as_deref()
        .ok_or(OAuthError::Unsupported(
            "it takes only clients that were registered by hand",
        ))?;
    // A server that lists no method takes `client_secret_basic` (RFC 8414).
    let method = ["none", "client_secret_basic", "client_secret_post"]
        .into_iter()
        .find(|method| {
            server
                .token_endpoint_auth_methods_supported
                .iter()
                .any(|supported| supported == method)
        })
        .unwrap_or("client_secret_basic");
    let reply = http
        .post_json(
            endpoint,
            &json!({
                "client_name": "Sigo",
                "client_uri": "https://sigo.sh",
                "redirect_uris": [redirect_uri],
                "grant_types": ["authorization_code", "refresh_token"],
                "response_types": ["code"],
                "token_endpoint_auth_method": method,
            }),
        )
        .await?;
    if !(200..300).contains(&reply.status) {
        return Err(OAuthError::from_reply(&reply));
    }
    let registered: Registered = serde_json::from_value(reply.body).map_err(|_| {
        // The cause may quote the client secret, so it is left out.
        ConnectorHttpError::Upstream(
            "The service answered the registration with something else.".to_owned(),
        )
    })?;
    let auth = match (
        registered.client_secret,
        registered
            .token_endpoint_auth_method
            .as_deref()
            .unwrap_or(method),
    ) {
        (None, _) | (_, "none") => ClientAuth::None,
        (Some(secret), "client_secret_post") => ClientAuth::ClientSecretPost(secret),
        (Some(secret), _) => ClientAuth::ClientSecretBasic(secret),
    };
    Ok(Registration {
        expires_at: (registered.client_secret_expires_at > 0 && !matches!(auth, ClientAuth::None))
            .then(|| registered.client_secret_expires_at.saturating_mul(1000)),
        client: OAuthClient {
            client_id: registered.client_id,
            auth,
        },
    })
}
