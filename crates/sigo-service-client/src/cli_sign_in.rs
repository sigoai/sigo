//! Versioned HTTPS handoff for the interactive CLI Account session.

use reqwest::{StatusCode, Url};
use serde::Deserialize;
use sigo_types::secret::SecretString;

use crate::account::AccountUser;
use crate::{ServiceClient, ServiceError};

const PATH: &str = "/v1/cli/sign-in-requests";
const VERSION: u32 = 1;

#[derive(Debug, thiserror::Error)]
pub enum CliSignInError {
    #[error("the Service must be updated to support CLI sign-in")]
    ServiceUpdateRequired,
    #[error("the CLI must be updated to support the Service's CLI sign-in")]
    CliUpdateRequired,
    #[error("the CLI sign-in request is no longer available")]
    RequestUnavailable,
    #[error("the Service has no sign-in providers configured")]
    ProvidersUnavailable,
    #[error("too many sign-in requests")]
    RateLimited,
    #[error(transparent)]
    Service(#[from] ServiceError),
}

impl From<reqwest::Error> for CliSignInError {
    fn from(error: reqwest::Error) -> Self {
        Self::Service(ServiceError::Http(error.without_url()))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Started {
    version: u32,
    request_id: String,
    browser_url: String,
}

#[derive(Deserialize)]
struct UnsupportedVersion {
    code: String,
    version: u32,
}

pub struct CliSignInRequest {
    id: String,
    pub browser_url: Url,
}

#[derive(Deserialize)]
pub struct CliSignInSession {
    pub bearer: SecretString,
    pub account: AccountUser,
}

#[derive(Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum CliSignInResult {
    Waiting,
    Denied,
    Claimed(CliSignInSession),
}

fn valid_reference(value: &str) -> bool {
    value.len() == 43
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

impl ServiceClient {
    pub async fn start_cli_sign_in(
        &self,
        challenge: &str,
    ) -> Result<CliSignInRequest, CliSignInError> {
        let response = self
            .http()
            .post(self.endpoint(PATH)?)
            .json(&serde_json::json!({ "version": VERSION, "challenge": challenge }))
            .send()
            .await?;
        match response.status() {
            StatusCode::NOT_FOUND
            | StatusCode::METHOD_NOT_ALLOWED
            | StatusCode::NOT_IMPLEMENTED => {
                return Err(CliSignInError::ServiceUpdateRequired);
            }
            StatusCode::UPGRADE_REQUIRED => {
                let supported: UnsupportedVersion = response.json().await?;
                if supported.code == "unsupported_version" && supported.version != VERSION {
                    return Err(if supported.version > VERSION {
                        CliSignInError::CliUpdateRequired
                    } else {
                        CliSignInError::ServiceUpdateRequired
                    });
                }
                return Err(
                    ServiceError::InvalidResponse("invalid CLI sign-in version".into()).into(),
                );
            }
            StatusCode::SERVICE_UNAVAILABLE => {
                #[derive(Deserialize)]
                struct Unavailable {
                    code: String,
                }
                let error: Unavailable = response.json().await?;
                if error.code == "providers_unavailable" {
                    return Err(CliSignInError::ProvidersUnavailable);
                }
                return Err(ServiceError::Status {
                    status: 503,
                    code: None,
                    message: None,
                }
                .into());
            }
            StatusCode::TOO_MANY_REQUESTS => return Err(CliSignInError::RateLimited),
            _ => {}
        }
        let started: Started = response.error_for_status()?.json().await?;
        let mut expected = self.endpoint(&format!("{PATH}/browser"))?;
        expected
            .query_pairs_mut()
            .append_pair("state", &started.request_id);
        if started.version != VERSION
            || !valid_reference(&started.request_id)
            || started.browser_url != expected.as_str()
        {
            return Err(ServiceError::InvalidResponse("invalid CLI sign-in request".into()).into());
        }
        Ok(CliSignInRequest {
            id: started.request_id,
            browser_url: expected,
        })
    }

    pub async fn claim_cli_sign_in(
        &self,
        request: &CliSignInRequest,
        verifier: &SecretString,
    ) -> Result<CliSignInResult, CliSignInError> {
        let response = self
            .http()
            .post(self.endpoint(&format!("{PATH}/{}/claim", request.id))?)
            .json(&serde_json::json!({ "verifier": verifier.expose_secret() }))
            .send()
            .await?;
        if response.status() == StatusCode::NOT_FOUND {
            return Err(CliSignInError::RequestUnavailable);
        }
        let result: CliSignInResult = response.error_for_status()?.json().await?;
        if let CliSignInResult::Claimed(ref session) = result
            && (!valid_reference(session.bearer.expose_secret()) || session.account.id.is_empty())
        {
            return Err(ServiceError::InvalidResponse("invalid CLI Account session".into()).into());
        }
        Ok(result)
    }
}
