//! Versioned HTTPS handoff for interactive Desktop Account sessions.

use reqwest::StatusCode;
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
struct UnsupportedVersion {
    code: String,
    version: u64,
}

async fn start_response(response: reqwest::Response) -> ServiceResult<reqwest::Response> {
    let status = response.status();
    let code = match status {
        StatusCode::NOT_FOUND | StatusCode::NOT_IMPLEMENTED => "service_update_required",
        StatusCode::UPGRADE_REQUIRED => {
            let version: UnsupportedVersion = response
                .json()
                .await
                .map_err(|_| ServiceError::InvalidResponse("invalid sign-in version".into()))?;
            if version.code != "unsupported_version" || version.version == u64::from(VERSION) {
                return Err(ServiceError::InvalidResponse(
                    "invalid sign-in version".into(),
                ));
            }
            if version.version > u64::from(VERSION) {
                "desktop_update_required"
            } else {
                "service_update_required"
            }
        }
        _ => return Ok(response.error_for_status()?),
    };
    Err(ServiceError::Status {
        status: status.as_u16(),
        code: Some(code.into()),
        message: None,
    })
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
            .await?;
        let request: DesktopSignInRequest = start_response(response).await?.json().await?;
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

#[cfg(test)]
mod tests {
    use crate::ServiceOrigin;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;

    #[tokio::test]
    async fn desktop_sign_in_reports_which_side_requires_an_update() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let reference = "a".repeat(43);
        let browser_url = format!("http://{address}{PATH}/{reference}/browser");
        let updated = serde_json::json!({
            "version": 1,
            "requestId": reference,
            "browserUrl": browser_url,
            "expiresAt": i64::MAX
        })
        .to_string();
        let server = tokio::spawn(async move {
            for (status, body) in [
                ("404 Not Found", ""),
                ("501 Not Implemented", ""),
                (
                    "426 Upgrade Required",
                    r#"{"code":"unsupported_version","version":2}"#,
                ),
                ("201 Created", updated.as_str()),
            ] {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut request = [0u8; 2048];
                let read = socket.read(&mut request).await.unwrap();
                assert!(request[..read].starts_with(b"POST /v1/desktop/sign-in-requests "));
                socket
                    .write_all(
                        format!(
                            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                            body.len()
                        )
                        .as_bytes(),
                    )
                    .await
                    .unwrap();
            }
        });
        let origin = ServiceOrigin::parse(&format!("http://{address}")).unwrap();
        let client = ServiceClient::new(origin).unwrap();

        for expected in [
            "service_update_required",
            "service_update_required",
            "desktop_update_required",
        ] {
            match client.start_desktop_sign_in(&"a".repeat(43), None).await {
                Err(ServiceError::Status { code, .. }) => {
                    assert_eq!(code.as_deref(), Some(expected))
                }
                _ => panic!("Expected a version mismatch during Desktop sign-in"),
            }
        }
        let request = client
            .start_desktop_sign_in(&"a".repeat(43), None)
            .await
            .unwrap();
        assert_eq!(request.browser_url, browser_url);
        server.await.unwrap();
    }
}
