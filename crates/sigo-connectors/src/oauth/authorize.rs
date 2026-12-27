//! The authorization request, and what it takes to finish it: PKCE (RFC 7636) and the check of the
//! authorization server that answered (RFC 9207).

use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sigo_types::secret::SecretString;
use url::Url;
use zeroize::Zeroizing;

use super::discovery::same_address;
use super::{OAuthClient, OAuthError, OAuthSession, SignInOffer, write_for_vault};
use crate::http::assert_allowed_connector_url;
use crate::vault::VaultError;

/// A sign-in whose page is open in the owner's browser.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct Authorization {
    pub session: OAuthSession,
    pub redirect_uri: String,
    #[serde(serialize_with = "write_for_vault")]
    pub code_verifier: SecretString,
    /// Asked for. A server that grants something else says so with the tokens.
    pub scopes: Vec<String>,
    pub issuer: String,
    /// The server promised to name itself when it sends the browser back.
    names_issuer: bool,
}

impl Authorization {
    /// Prepares a sign-in, and the address of the page where the owner allows it.
    pub(crate) fn begin(
        offer: SignInOffer,
        client: OAuthClient,
        redirect_uri: String,
        state: &str,
    ) -> Result<(Self, String), OAuthError> {
        let code_verifier = SecretString::new(
            generate_secret()
                .map_err(|_| OAuthError::Unsupported("this computer has no random numbers"))?,
        );
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(code_verifier.expose_secret()));
        let SignInOffer {
            resource,
            scopes,
            server,
        } = offer;

        let mut page: Url = assert_allowed_connector_url(&server.authorization_endpoint)?;
        page.query_pairs_mut()
            .append_pair("response_type", "code")
            .append_pair("client_id", client.client_id.as_str())
            .append_pair("redirect_uri", &redirect_uri)
            .append_pair("state", state)
            .append_pair("code_challenge", &challenge)
            .append_pair("code_challenge_method", "S256")
            .append_pair("resource", &resource);
        if !scopes.is_empty() {
            page.query_pairs_mut()
                .append_pair("scope", &scopes.join(" "));
        }
        let authorization = Self {
            session: OAuthSession {
                token_endpoint: server.token_endpoint,
                revocation_endpoint: server.revocation_endpoint,
                resource: Some(resource),
                client,
            },
            redirect_uri,
            code_verifier,
            scopes,
            issuer: server.issuer,
            names_issuer: server.authorization_response_iss_parameter_supported,
        };
        Ok((authorization, page.into()))
    }

    /// Whether the answer in the browser came from the server that was asked. A code of another one
    /// must not be sent to this one.
    pub(crate) fn answered_by(&self, issuer: Option<&str>) -> bool {
        match issuer {
            Some(issuer) => same_address(issuer, &self.issuer),
            None => !self.names_issuer,
        }
    }
}

/// 32 random bytes as base64url, for a PKCE verifier or a `state`.
pub(crate) fn generate_secret() -> Result<String, VaultError> {
    let mut bytes = Zeroizing::new([0u8; 32]);
    SystemRandom::new()
        .fill(bytes.as_mut_slice())
        .map_err(|_| VaultError::Crypto)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes.as_slice()))
}
