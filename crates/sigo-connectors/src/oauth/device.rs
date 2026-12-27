//! The device flow (RFC 8628), for services that know Sigo by a public client id.

use serde::{Deserialize, Serialize};
use sigo_types::secret::SecretString;

use super::token::{IssuedTokens, read_tokens, seconds_to_ms, send_grant};
use super::{ClientAuth, OAuthClient, OAuthError, OAuthSession, write_for_vault};
use crate::catalog::DeviceSignIn;
use crate::http::{ConnectorHttpClient, ConnectorHttpError, assert_allowed_connector_url};

const GRANT_TYPE: &str = "urn:ietf:params:oauth:grant-type:device_code";

/// What a client waits between two polls when the service does not say, and what `slow_down` adds.
const DEFAULT_INTERVAL_MS: i64 = 5000;

const MAX_USER_CODE_CHARS: usize = 64;

/// A sign-in whose code the owner has not entered yet.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct DeviceAuthorization {
    pub session: OAuthSession,
    #[serde(serialize_with = "write_for_vault")]
    device_code: SecretString,
    /// The shortest time between two polls that the service allows now.
    pub interval_ms: i64,
}

/// What the owner needs to enter a code.
#[derive(Debug, Clone)]
pub(crate) struct DeviceCode {
    pub authorization: DeviceAuthorization,
    pub user_code: String,
    pub verification_url: String,
    pub lasts_ms: i64,
}

#[derive(Deserialize)]
struct DeviceCodeReply {
    device_code: SecretString,
    user_code: String,
    verification_uri: String,
    expires_in: f64,
    interval: Option<f64>,
}

pub(crate) enum DeviceAnswer {
    /// Nobody has entered the code yet. `interval_ms` of the authorization says when to ask again.
    Waiting,
    Allowed(IssuedTokens),
}

pub(crate) async fn request_device_code(
    http: &ConnectorHttpClient,
    service: &DeviceSignIn,
) -> Result<DeviceCode, OAuthError> {
    let reply = http
        .post_form(
            &service.code_url,
            &[("client_id", service.client_id.as_str())],
            None,
        )
        .await?;
    if reply.is_refused() {
        return Err(OAuthError::from_reply(&reply));
    }
    let reply: DeviceCodeReply = serde_json::from_value(reply.body)
        .ok()
        .filter(|reply: &DeviceCodeReply| {
            !reply.device_code.expose_secret().is_empty()
                && (1..=MAX_USER_CODE_CHARS).contains(&reply.user_code.chars().count())
                && !reply.user_code.contains(char::is_control)
        })
        .ok_or_else(|| {
            ConnectorHttpError::Upstream("The service answered without a code.".to_owned())
        })?;
    Ok(DeviceCode {
        authorization: DeviceAuthorization {
            session: OAuthSession {
                token_endpoint: service.token_url.clone().into_owned(),
                revocation_endpoint: None,
                resource: None,
                client: OAuthClient {
                    client_id: service.client_id.clone(),
                    auth: ClientAuth::None,
                },
            },
            device_code: reply.device_code,
            interval_ms: reply.interval.map_or(DEFAULT_INTERVAL_MS, seconds_to_ms),
        },
        user_code: reply.user_code,
        verification_url: assert_allowed_connector_url(&reply.verification_uri)?.into(),
        lasts_ms: seconds_to_ms(reply.expires_in),
    })
}

impl DeviceAuthorization {
    /// Asks once whether the owner has entered the code. `Refused` ends the sign-in.
    pub(crate) async fn ask(
        &mut self,
        http: &ConnectorHttpClient,
    ) -> Result<DeviceAnswer, OAuthError> {
        let grant = [
            ("grant_type", GRANT_TYPE),
            ("device_code", self.device_code.expose_secret()),
        ];
        let reply = send_grant(http, &self.session, &grant).await?;
        // GitHub also names the interval to keep from now on.
        let named = reply
            .body
            .get("interval")
            .and_then(serde_json::Value::as_f64);
        match read_tokens(reply) {
            Ok(tokens) => Ok(DeviceAnswer::Allowed(tokens)),
            Err(OAuthError::Refused(code)) if code == "authorization_pending" => {
                Ok(DeviceAnswer::Waiting)
            }
            Err(OAuthError::Refused(code)) if code == "slow_down" => {
                let slower = self.interval_ms.saturating_add(DEFAULT_INTERVAL_MS);
                self.interval_ms = named.map_or(slower, |named| seconds_to_ms(named).max(slower));
                Ok(DeviceAnswer::Waiting)
            }
            Err(error) => Err(error),
        }
    }
}
