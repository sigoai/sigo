//! Account-owned Explainer publication.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde::{Deserialize, Serialize};
use sigo_types::id::{
    CliSessionId, CoreId, EnvironmentId, ExplainerId, ExplainerPublishId, TerminalId,
};

use crate::signing::EnvironmentSigner;
use crate::{ServiceClient, ServiceError, ServiceResult};

const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";

/// Largest answer that carries a thumbnail: 512 KiB of PNG in Base64, and the JSON around it.
const MAX_THUMBNAIL_RESPONSE_BYTES: usize = 700 * 1024;

pub const MAX_EXPLAINER_HTML_BYTES: usize = 16 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishExplainer<'a> {
    pub publish_id: &'a ExplainerPublishId,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<&'a ExplainerId>,
    pub title: &'a str,
    pub html: &'a str,
    pub source_note: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub origin: Option<&'a ExplainerOrigin>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_key: Option<&'a str>,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplainerOrigin {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub environment_id: Option<EnvironmentId>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub terminal: Option<ExplainerTerminal>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conversation: Option<ExplainerConversation>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repository: Option<ExplainerRepository>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplainerTerminal {
    pub core_id: CoreId,
    pub address: TerminalId,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct ExplainerConversation {
    pub agent: String,
    pub id: CliSessionId,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplainerRepository {
    pub root: String,
    pub commit: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub source_files: Vec<String>,
}

#[derive(Deserialize, Serialize)]
pub struct ExplainerPublication {
    pub id: ExplainerId,
    pub version: u32,
    /// `1` when the service holds a picture of the page, `0` when it holds none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumbnail: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<ExplainerPublishWarning>,
}

#[derive(Copy, Clone, Deserialize, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ExplainerPublishWarning {
    PhoneHorizontalOverflow,
}

#[derive(Deserialize)]
struct ThumbnailResponse {
    png: String,
}

#[derive(Deserialize)]
struct ErrorResponse {
    code: String,
}

impl ServiceClient {
    pub async fn native_explainer_command(
        &self,
        signer: &EnvironmentSigner,
        environment_id: &EnvironmentId,
        command: &serde_json::Value,
    ) -> ServiceResult<serde_json::Value> {
        let path = format!("/v1/explainers/native/{environment_id}");
        let body = serde_json::to_vec(command).map_err(ServiceError::InvalidJson)?;
        let response = self
            .signed_environment_request(signer, reqwest::Method::POST, &path, body)
            .await?;
        let status = response.status().as_u16();
        if status == 200 {
            return Ok(response.json().await?);
        }
        Err(ServiceError::Status {
            status,
            code: response
                .json::<ErrorResponse>()
                .await
                .ok()
                .map(|error| error.code),
            message: None,
        })
    }

    pub async fn publish_explainer(
        &self,
        bearer: &str,
        input: &PublishExplainer<'_>,
    ) -> ServiceResult<ExplainerPublication> {
        let response = self
            .http()
            .post(self.endpoint("/v1/explainers")?)
            .bearer_auth(bearer)
            .json(input)
            .send()
            .await?;
        match response.status().as_u16() {
            201 => {
                let receipt: ExplainerPublication = response.json().await?;
                if uuid::Uuid::parse_str(receipt.id.as_str()).is_err() || receipt.version == 0 {
                    return Err(ServiceError::InvalidResponse(
                        "Invalid Explainer receipt".into(),
                    ));
                }
                Ok(receipt)
            }
            401 => Err(ServiceError::Unauthorized),
            429 => Err(ServiceError::RateLimited),
            status => {
                let code = response
                    .json::<ErrorResponse>()
                    .await
                    .ok()
                    .map(|error| error.code);
                Err(ServiceError::Status {
                    status,
                    code,
                    message: None,
                })
            }
        }
    }

    /// Reads the desktop picture of one Explainer version as Base64 PNG.
    pub async fn explainer_thumbnail(
        &self,
        bearer: &str,
        explainer_id: uuid::Uuid,
        version: u32,
    ) -> ServiceResult<String> {
        let path = format!("/v1/explainers/{explainer_id}/versions/{version}/thumbnail");
        let mut response = self
            .http()
            .get(self.endpoint(&path)?)
            .query(&[("width", "desktop")])
            .bearer_auth(bearer)
            .send()
            .await?;
        match response.status().as_u16() {
            200 => {}
            401 => return Err(ServiceError::Unauthorized),
            429 => return Err(ServiceError::RateLimited),
            status => {
                return Err(ServiceError::Status {
                    status,
                    code: None,
                    message: None,
                });
            }
        }
        let invalid = || ServiceError::InvalidResponse("Invalid Explainer thumbnail".into());
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            if body.len() + chunk.len() > MAX_THUMBNAIL_RESPONSE_BYTES {
                return Err(invalid());
            }
            body.extend_from_slice(&chunk);
        }
        let picture: ThumbnailResponse = serde_json::from_slice(&body)
            .map_err(|err| ServiceError::invalid_payload("Invalid Explainer thumbnail", err))?;
        let png = BASE64
            .decode(&picture.png)
            .map_err(|err| ServiceError::invalid_payload("Invalid Explainer thumbnail", err))?;
        if !png.starts_with(PNG_SIGNATURE) {
            return Err(invalid());
        }
        Ok(picture.png)
    }
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
    use tokio::net::TcpListener;

    use super::*;
    use crate::ServiceOrigin;

    const ID: uuid::Uuid = uuid::Uuid::from_u128(0x0b9f_6c1e_3f0a_4a53_9d3c_6a4b_2f1d_7e10);

    /// Asks a service that answers `status` and `body`, and gives the request it received.
    async fn thumbnail(status: &str, body: String) -> (ServiceResult<String>, String) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let head = format!(
            "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        );
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = vec![0u8; 4096];
            let read = socket.read(&mut request).await.unwrap();
            // A client that refuses a large body closes the socket before the end.
            let _ = socket.write_all(head.as_bytes()).await;
            let _ = socket.write_all(body.as_bytes()).await;
            String::from_utf8_lossy(&request[..read]).into_owned()
        });
        let client = ServiceClient::new(ServiceOrigin::parse(&origin).unwrap()).unwrap();
        let picture = client.explainer_thumbnail("session-token", ID, 3).await;
        (picture, server.await.unwrap())
    }

    #[tokio::test]
    async fn a_thumbnail_is_read_with_the_account_bearer() {
        let (picture, request) =
            thumbnail("200 OK", r#"{"png":"iVBORw0KGgoAAAAN"}"#.to_owned()).await;
        assert_eq!(picture.unwrap(), "iVBORw0KGgoAAAAN");
        assert!(request.starts_with(
            "GET /v1/explainers/0b9f6c1e-3f0a-4a53-9d3c-6a4b2f1d7e10/versions/3/thumbnail?width=desktop "
        ));
        assert!(
            request
                .to_lowercase()
                .contains("authorization: bearer session-token")
        );
    }

    #[tokio::test]
    async fn invalid_thumbnail_keeps_the_decoder_source_and_public_message() {
        use std::error::Error;

        let (picture, _) = thumbnail("200 OK", r#"{"png":"not base64"}"#.to_owned()).await;
        let error = picture.unwrap_err();
        assert!(error.source().unwrap().is::<base64::DecodeError>());
        assert_eq!(
            error.to_string(),
            "invalid response payload: Invalid Explainer thumbnail"
        );
    }

    #[tokio::test]
    async fn a_missing_oversized_or_foreign_thumbnail_is_an_error() {
        let (missing, _) = thumbnail("404 Not Found", "{}".to_owned()).await;
        assert!(matches!(
            missing,
            Err(ServiceError::Status { status: 404, .. })
        ));
        for body in [
            r#"{"png":"PHN2Zz48L3N2Zz4="}"#.to_owned(),
            r#"{"png":"not base64"}"#.to_owned(),
            format!(r#"{{"png":"iVBORw0KGgo{}"}}"#, "A".repeat(800 * 1024)),
        ] {
            let (picture, _) = thumbnail("200 OK", body).await;
            assert!(picture.is_err());
        }
    }
}
