//! Sigo as an OAuth client of remote MCP servers (ADR-0110): the Host daemon finds how a server
//! signs in, names itself to the authorization server, and exchanges codes for tokens.
//!
//! Nothing here knows the catalog or the store. [`discover`] takes the address of any server, and an
//! [`OAuthSession`], saved with the tokens it brought, holds all that a later request for the same
//! sign-in needs.

use serde::{Deserialize, Serialize, Serializer};
use sigo_types::id::OAuthClientId;
use sigo_types::secret::SecretString;
use thiserror::Error;

use crate::http::{ConnectorHttpError, JsonReply};

mod authorize;
mod client;
mod device;
mod discovery;
mod token;

pub(crate) use authorize::{Authorization, generate_secret};
pub(crate) use client::{Registration, register};
pub(crate) use device::{DeviceAnswer, DeviceAuthorization, DeviceCode, request_device_code};
pub(crate) use discovery::{AuthorizationServer, SignInOffer, discover, discover_unasked};
pub(crate) use token::{IssuedTokens, exchange_code, refresh, revoke};

#[derive(Debug, Error)]
pub enum OAuthError {
    #[error("The service does not ask for a sign-in.")]
    NotNeeded,
    /// Nothing that Sigo can sign in with, for the reason given.
    #[error("The service cannot sign Sigo in: {0}.")]
    Unsupported(&'static str),
    /// The authorization server said no, with this `error` of RFC 6749 or RFC 7591.
    #[error("The service refused the sign-in ({0}).")]
    Refused(String),
    /// Nothing is known about the sign-in: the request failed or the answer made no sense.
    #[error(transparent)]
    Http(#[from] ConnectorHttpError),
}

impl OAuthError {
    /// The error in a reply that [`JsonReply::is_refused`].
    fn from_reply(reply: &JsonReply) -> Self {
        let code = reply.body.get("error").and_then(serde_json::Value::as_str);
        match code.map(error_code) {
            Some(code) if reply.status < 500 => Self::Refused(code),
            _ => Self::Http(ConnectorHttpError::Upstream(format!(
                "The service answered the sign-in with HTTP {}.",
                reply.status
            ))),
        }
    }

    /// The authorization server does not know the client any more.
    pub(crate) fn is_unknown_client(&self) -> bool {
        matches!(self, Self::Refused(code) if code == "invalid_client" || code == "unauthorized_client")
    }

    /// The authorization server says that the sign-in is over: `invalid_grant`, which GitHub calls
    /// `bad_refresh_token`.
    pub(crate) fn is_sign_in_gone(&self) -> bool {
        matches!(self, Self::Refused(code) if code == "invalid_grant" || code == "bad_refresh_token")
    }
}

/// An OAuth `error` as it may be shown: a service can write anything there.
pub(crate) fn error_code(raw: &str) -> String {
    let known = !raw.is_empty()
        && raw.len() <= 64
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'));
    if known { raw } else { "unknown_error" }.to_owned()
}

/// Sigo as one authorization server knows it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct OAuthClient {
    pub client_id: OAuthClientId,
    pub auth: ClientAuth,
}

impl OAuthClient {
    /// The client that the metadata document at `address` describes.
    pub(crate) fn named_by(address: OAuthClientId) -> Self {
        Self {
            client_id: address,
            auth: ClientAuth::None,
        }
    }
}

/// How the client proves itself at the token endpoint.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "method", content = "secret", rename_all = "snake_case")]
pub(crate) enum ClientAuth {
    None,
    ClientSecretBasic(#[serde(serialize_with = "write_for_vault")] SecretString),
    ClientSecretPost(#[serde(serialize_with = "write_for_vault")] SecretString),
}

/// What a sign-in needs after its page is closed. It is encrypted with the tokens it belongs to, so
/// it outlives the registration and the account link that it was made with.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OAuthSession {
    pub token_endpoint: String,
    pub revocation_endpoint: Option<String>,
    /// The server that the tokens are for (RFC 8707). Absent where the service does not ask for it.
    pub resource: Option<String>,
    pub client: OAuthClient,
}

/// Writes a secret in plain text. Only for values that the vault encrypts next.
pub(crate) fn write_for_vault<S: Serializer>(
    secret: &SecretString,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    serializer.serialize_str(secret.expose_secret())
}
