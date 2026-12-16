//! Account-owned Explainer publication.

use serde::{Deserialize, Serialize};

use crate::signing::EnvironmentSigner;
use crate::{ServiceClient, ServiceError, ServiceResult};

pub const MAX_EXPLAINER_HTML_BYTES: usize = 16 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishExplainer<'a> {
    pub publish_id: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<&'a str>,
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
    pub environment_id: Option<String>,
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
    pub core_id: String,
    pub address: String,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct ExplainerConversation {
    pub agent: String,
    pub id: String,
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
    pub id: String,
    pub version: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<ExplainerPublishWarning>,
}

#[derive(Copy, Clone, Deserialize, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ExplainerPublishWarning {
    PhoneHorizontalOverflow,
}

#[derive(Deserialize)]
struct ErrorResponse {
    code: String,
}

impl ServiceClient {
    pub async fn native_explainer_command(
        &self,
        signer: &EnvironmentSigner,
        environment_id: &str,
        command: &serde_json::Value,
    ) -> ServiceResult<serde_json::Value> {
        let path = format!("/v1/explainers/native/{environment_id}");
        let body = serde_json::to_vec(command)
            .map_err(|error| ServiceError::InvalidResponse(error.to_string()))?;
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
                if uuid::Uuid::parse_str(&receipt.id).is_err() || receipt.version == 0 {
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
}
