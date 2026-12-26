//! The token endpoint.

use serde::Deserialize;
use sigo_types::secret::SecretString;

use super::{Authorization, ClientAuth, OAuthError, OAuthSession};
use crate::http::{ConnectorHttpClient, ConnectorHttpError, JsonReply};

#[derive(Debug, Clone)]
pub(crate) struct IssuedTokens {
    pub access_token: SecretString,
    pub refresh_token: Option<SecretString>,
    pub token_type: Option<String>,
    /// Milliseconds the access token lasts, when the server says.
    pub expires_in_ms: Option<i64>,
    /// `None` when the server granted what was asked for.
    pub scopes: Option<Vec<String>>,
}

#[derive(Deserialize)]
struct TokenReply {
    access_token: SecretString,
    refresh_token: Option<SecretString>,
    token_type: Option<String>,
    scope: Option<String>,
    expires_in: Option<f64>,
}

pub(crate) async fn exchange_code(
    http: &ConnectorHttpClient,
    authorization: &Authorization,
    code: &str,
) -> Result<IssuedTokens, OAuthError> {
    request_tokens(
        http,
        &authorization.session,
        &[
            ("grant_type", "authorization_code"),
            ("code", code),
            ("code_verifier", authorization.code_verifier.expose_secret()),
            ("redirect_uri", &authorization.redirect_uri),
        ],
    )
    .await
}

/// Exchanges a refresh token for new tokens. The old ones may stop working at once.
pub(crate) async fn refresh(
    http: &ConnectorHttpClient,
    session: &OAuthSession,
    refresh_token: &SecretString,
) -> Result<IssuedTokens, OAuthError> {
    request_tokens(
        http,
        session,
        &[
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token.expose_secret()),
        ],
    )
    .await
}

/// Asks the authorization server at `endpoint` to end a token (RFC 7009). `kind` is `refresh_token`
/// or `access_token`.
pub(crate) async fn revoke(
    http: &ConnectorHttpClient,
    session: &OAuthSession,
    endpoint: &str,
    kind: &str,
    token: &SecretString,
) -> Result<(), OAuthError> {
    let form = [("token", token.expose_secret()), ("token_type_hint", kind)];
    let reply = post_as_client(http, session, endpoint, &form).await?;
    if (200..300).contains(&reply.status) {
        Ok(())
    } else {
        Err(OAuthError::from_reply(&reply))
    }
}

/// Sends one grant for `session`. Every grant names the client and the resource alike.
async fn request_tokens(
    http: &ConnectorHttpClient,
    session: &OAuthSession,
    grant: &[(&str, &str)],
) -> Result<IssuedTokens, OAuthError> {
    read_tokens(send_grant(http, session, grant).await?)
}

pub(super) async fn send_grant(
    http: &ConnectorHttpClient,
    session: &OAuthSession,
    grant: &[(&str, &str)],
) -> Result<JsonReply, ConnectorHttpError> {
    let mut form = grant.to_vec();
    if let Some(resource) = &session.resource {
        form.push(("resource", resource));
    }
    post_as_client(http, session, &session.token_endpoint, &form).await
}

pub(super) fn read_tokens(reply: JsonReply) -> Result<IssuedTokens, OAuthError> {
    if reply.is_refused() {
        return Err(OAuthError::from_reply(&reply));
    }
    let reply: TokenReply = serde_json::from_value(reply.body)
        .ok()
        .filter(|reply: &TokenReply| !reply.access_token.expose_secret().is_empty())
        .ok_or_else(|| {
            ConnectorHttpError::Upstream("The service answered without a token.".to_owned())
        })?;
    Ok(IssuedTokens {
        access_token: reply.access_token,
        refresh_token: reply
            .refresh_token
            .filter(|token| !token.expose_secret().is_empty()),
        token_type: reply.token_type.filter(|kind| !kind.is_empty()),
        expires_in_ms: reply.expires_in.map(seconds_to_ms),
        // Some services separate scopes with commas.
        scopes: reply.scope.map(|scope| {
            scope
                .split(|c: char| c.is_whitespace() || c == ',')
                .filter(|scope| !scope.is_empty())
                .map(ToOwned::to_owned)
                .collect()
        }),
    })
}

/// Posts a form to `endpoint` with the proof that Sigo is the client of `session`.
async fn post_as_client(
    http: &ConnectorHttpClient,
    session: &OAuthSession,
    endpoint: &str,
    fields: &[(&str, &str)],
) -> Result<JsonReply, ConnectorHttpError> {
    let client_id = session.client.client_id.as_str();
    let mut form = fields.to_vec();
    let mut basic = None;
    match &session.client.auth {
        ClientAuth::None => form.push(("client_id", client_id)),
        ClientAuth::ClientSecretPost(secret) => {
            form.push(("client_id", client_id));
            form.push(("client_secret", secret.expose_secret()));
        }
        ClientAuth::ClientSecretBasic(secret) => basic = Some((client_id, secret.expose_secret())),
    }
    http.post_form(endpoint, &form, basic).await
}

/// A JSON number of seconds, which some services send with a fraction, as whole milliseconds.
#[expect(
    clippy::cast_possible_truncation,
    reason = "a float cast saturates, and no token lasts that long"
)]
pub(super) fn seconds_to_ms(seconds: f64) -> i64 {
    (seconds.max(0.0) * 1000.0).round() as i64
}
