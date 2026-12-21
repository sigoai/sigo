//! Versioned HTTPS handoff for interactive Desktop Account sessions.

use serde::{Deserialize, Serialize};
use sigo_types::secret::SecretString;

use crate::account::AccountUser;
use crate::{ServiceClient, ServiceError, ServiceResult};

const PATH: &str = "/v1/desktop/sign-in-requests";
const VERSION: u8 = 1;

#[derive(Serialize)]
struct Start<'a> {
    version: u8,
    challenge: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    computer: Option<&'a str>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSignInRequest {
    version: u8,
    pub request_id: String,
    pub expires_at: i64,
    pub browser_url: String,
}

#[derive(Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum DesktopSignInResult {
    Waiting,
    Approved,
    Claimed {
        bearer: SecretString,
        account: AccountUser,
    },
    Complete,
    Canceled,
    Expired,
}

#[derive(Clone, Copy)]
pub enum DesktopSignInAction {
    Claim,
    Confirm,
    Cancel,
}

fn valid_reference(reference: &str) -> bool {
    reference.len() == 43
        && reference
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

impl ServiceClient {
    pub async fn start_desktop_sign_in(
        &self,
        challenge: &str,
        computer: Option<&str>,
    ) -> ServiceResult<DesktopSignInRequest> {
        let response = self
            .http()
            .post(self.endpoint(PATH)?)
            .json(&Start {
                version: VERSION,
                challenge,
                computer,
            })
            .send()
            .await?
            .error_for_status()?;
        let request: DesktopSignInRequest = response.json().await?;
        if request.version != VERSION
            || !valid_reference(&request.request_id)
            || request.browser_url
                != self
                    .endpoint(&format!("{PATH}/{}/browser", request.request_id))?
                    .as_str()
        {
            return Err(ServiceError::InvalidResponse(
                "invalid Desktop sign-in request".into(),
            ));
        }
        Ok(request)
    }

    pub async fn desktop_sign_in(
        &self,
        request_id: &str,
        verifier: &SecretString,
        action: DesktopSignInAction,
    ) -> ServiceResult<DesktopSignInResult> {
        if !valid_reference(request_id) {
            return Err(ServiceError::Protocol(
                "invalid Desktop sign-in reference".into(),
            ));
        }
        let action = match action {
            DesktopSignInAction::Claim => "claim",
            DesktopSignInAction::Confirm => "confirm",
            DesktopSignInAction::Cancel => "cancel",
        };
        let response = self
            .http()
            .post(self.endpoint(&format!("{PATH}/{request_id}/{action}"))?)
            .json(&serde_json::json!({ "verifier": verifier.expose_secret() }))
            .send()
            .await
            .map_err(|error| error.without_url())?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Err(ServiceError::NotFound);
        }
        let result: DesktopSignInResult = response
            .error_for_status()
            .map_err(|error| error.without_url())?
            .json()
            .await
            .map_err(|error| error.without_url())?;
        if let DesktopSignInResult::Claimed {
            ref bearer,
            ref account,
        } = result
            && (!valid_reference(bearer.expose_secret()) || account.id.is_empty())
        {
            return Err(ServiceError::InvalidResponse(
                "invalid pending Desktop session".into(),
            ));
        }
        Ok(result)
    }
}
