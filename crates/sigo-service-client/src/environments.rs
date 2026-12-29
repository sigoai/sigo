//! Environment links, channel-key rotation, link-status checks, bootstrap grants,
//! and `Sigo-Environment` signed HTTP requests.

use reqwest::header::{AUTHORIZATION, CONTENT_TYPE, ETAG, IF_MATCH};
use serde::{Deserialize, Serialize};
use sigo_types::BoxFuture;
use sigo_types::id::{AccountId, EnvironmentId};
use sigo_types::secret::SecretString;
use sigo_types::time::{Clock, SystemClock};

use crate::ServiceClient;
use crate::environment_origin::{EnvironmentOrigin, ReportedEnvironmentOrigin};
use crate::error::{ServiceError, ServiceResult};
use crate::signing::{
    ChannelKeyCertificate, DeviceKeyJwk, EnvironmentSigner, format_environment_auth_header,
};

pub(crate) const ACCOUNT_ENVIRONMENTS_PATH: &str = "/v1/account/environments";
pub(crate) const ENVIRONMENT_LINK_STATUS_PATH: &str = "/v1/environment-link";

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountEnvironment {
    pub id: EnvironmentId,
    pub name: String,
    pub public_key: String,
    pub linked_at: serde_json::Value,
    pub online: bool,
    pub latency_ms: Option<u64>,
    pub last_seen_at: Option<serde_json::Value>,
    #[serde(default)]
    pub generation: Option<String>,
    /// `None` for a link from before origins whose daemon has not reported one yet.
    #[serde(default)]
    pub origin: Option<EnvironmentOrigin>,
    /// The Environment that has the place of this computer, when both are linked and the user has to
    /// keep one (ADR-0100).
    #[serde(default)]
    pub duplicate_of: Option<EnvironmentId>,
    /// The day (`2027-01-24`) by which a computer without an `origin` must run a newer Sigo.
    #[serde(default)]
    pub update_by: Option<String>,
    #[serde(default)]
    pub channel_key_certificate: Option<ChannelKeyCertificate>,
}

impl AccountEnvironment {
    /// Whether the Service knows this as a development instance. One that has not reported an
    /// origin yet is an ordinary computer.
    #[must_use]
    pub fn is_development(&self) -> bool {
        self.origin
            .as_ref()
            .is_some_and(EnvironmentOrigin::is_development)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct AccountEnvironments {
    pub quota: u64,
    pub environments: Vec<AccountEnvironment>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvironmentLinkRequest {
    pub environment_id: EnvironmentId,
    pub public_key: String,
    pub name: String,
    pub proof: String,
    pub origin: ReportedEnvironmentOrigin,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub channel_key_certificate: Option<ChannelKeyCertificate>,
    /// Generation of the link that the user agreed to replace.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub replaces: Option<String>,
}

/// The running link that has the place of this computer in the Account.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct ActiveComputer {
    pub id: EnvironmentId,
    pub name: String,
    pub generation: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EnvironmentTakenReason {
    OtherAccount,
    KeyChanged,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EnvironmentLinkOutcome {
    Linked {
        environment_id: EnvironmentId,
    },
    QuotaReached {
        quota: u64,
    },
    EnvironmentTaken {
        reason: Option<EnvironmentTakenReason>,
    },
    /// Nothing changed. Send [`EnvironmentLinkRequest::replaces`] once the user agrees.
    ComputerActive {
        computer: ActiveComputer,
    },
    UnlinkPending,
    LinkPending,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvironmentLinkStatusRequest {
    pub environment_id: EnvironmentId,
    pub account_id: AccountId,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub include_active: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub public_key: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnvironmentLinkStatus {
    pub linked: bool,
    pub active: Option<bool>,
    pub key_matches: Option<bool>,
    pub generation: Option<String>,
    /// Another Environment took the place of this one, which is why it is not linked.
    pub superseded: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EnvironmentOriginReport<'a> {
    account_id: &'a AccountId,
    origin: &'a ReportedEnvironmentOrigin,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EnvironmentLinkedBody {
    environment_id: EnvironmentId,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EnvironmentLinkErrorBody {
    error: String,
    #[serde(default)]
    quota: Option<u64>,
    #[serde(default)]
    reason: Option<EnvironmentTakenReason>,
    #[serde(default)]
    computer: Option<ActiveComputer>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EnvironmentLinkStatusBody {
    linked: bool,
    #[serde(default)]
    active: Option<bool>,
    #[serde(default)]
    key_matches: Option<bool>,
    #[serde(default)]
    superseded: bool,
}

#[derive(Deserialize)]
struct EnvironmentNameBody {
    name: String,
}

#[derive(Serialize)]
struct RenameBody<'a> {
    name: &'a str,
}

#[derive(Serialize)]
struct BootstrapGrantRequest<'a> {
    key: &'a DeviceKeyJwk,
}

#[derive(Deserialize)]
struct BootstrapGrantResponse {
    grant: SecretString,
}

pub(crate) fn format_etag(generation: &str) -> String {
    format!("\"{generation}\"")
}

pub(crate) fn parse_etag(etag: &str) -> Option<String> {
    let inner = etag.strip_prefix('"')?.strip_suffix('"')?;
    if inner.is_empty() {
        return None;
    }
    Some(inner.to_owned())
}

impl ServiceClient {
    /// Lists the Account's linked Environments (`GET /v1/account/environments`).
    pub fn list_environments<'a>(
        &'a self,
        bearer: &'a str,
    ) -> BoxFuture<'a, ServiceResult<AccountEnvironments>> {
        Box::pin(async move {
            let url = self.endpoint(ACCOUNT_ENVIRONMENTS_PATH)?;
            let response = self.http().get(url).bearer_auth(bearer).send().await?;
            let status = response.status();
            if status.as_u16() == 401 {
                return Err(ServiceError::Unauthorized);
            }
            if status.as_u16() == 429 {
                return Err(ServiceError::RateLimited);
            }
            if !status.is_success() {
                return Err(ServiceError::Status {
                    status: status.as_u16(),
                    code: None,
                    message: None,
                });
            }
            response
                .json::<AccountEnvironments>()
                .await
                .map_err(ServiceError::invalid_http_response)
        })
    }

    /// Links an Environment to the signed-in Account (`POST /v1/account/environments`).
    pub fn link_environment<'a>(
        &'a self,
        bearer: &'a str,
        request: &'a EnvironmentLinkRequest,
    ) -> BoxFuture<'a, ServiceResult<EnvironmentLinkOutcome>> {
        Box::pin(async move {
            let url = self.endpoint(ACCOUNT_ENVIRONMENTS_PATH)?;
            let response = self
                .http()
                .post(url)
                .bearer_auth(bearer)
                .json(request)
                .send()
                .await?;
            let status = response.status().as_u16();
            if status == 401 {
                return Err(ServiceError::Unauthorized);
            }
            if status == 429 {
                return Err(ServiceError::RateLimited);
            }
            if (200..300).contains(&status) {
                let body: EnvironmentLinkedBody = response
                    .json()
                    .await
                    .map_err(ServiceError::invalid_http_response)?;
                return Ok(EnvironmentLinkOutcome::Linked {
                    environment_id: body.environment_id,
                });
            }
            let err_body = response.json::<EnvironmentLinkErrorBody>().await.ok();
            if let Some(body) = err_body {
                if body.error == "computer_active"
                    && let Some(computer) = body.computer
                {
                    return Ok(EnvironmentLinkOutcome::ComputerActive { computer });
                }
                match body.error.as_str() {
                    "quota_reached" => {
                        return Ok(EnvironmentLinkOutcome::QuotaReached {
                            quota: body.quota.unwrap_or(0),
                        });
                    }
                    "environment_taken" => {
                        return Ok(EnvironmentLinkOutcome::EnvironmentTaken {
                            reason: body.reason,
                        });
                    }
                    "unlink_pending" => return Ok(EnvironmentLinkOutcome::UnlinkPending),
                    "link_pending" => return Ok(EnvironmentLinkOutcome::LinkPending),
                    other => {
                        return Err(ServiceError::Status {
                            status,
                            code: Some(other.to_owned()),
                            message: None,
                        });
                    }
                }
            }
            Err(ServiceError::Status {
                status,
                code: None,
                message: None,
            })
        })
    }

    /// Renames a linked Environment (`PATCH /v1/account/environments/:id`, guarded by `If-Match`).
    pub async fn rename_environment(
        &self,
        bearer: &str,
        environment_id: &EnvironmentId,
        generation: &str,
        name: &str,
    ) -> ServiceResult<()> {
        let url = self.endpoint(&format!("{ACCOUNT_ENVIRONMENTS_PATH}/{environment_id}"))?;
        let response = self
            .http()
            .patch(url)
            .bearer_auth(bearer)
            .header(IF_MATCH, format_etag(generation))
            .json(&RenameBody { name })
            .send()
            .await?;
        match response.status().as_u16() {
            204 => Ok(()),
            401 => Err(ServiceError::Unauthorized),
            412 => Err(ServiceError::PreconditionFailed),
            429 => Err(ServiceError::RateLimited),
            status => {
                let code = response
                    .json::<EnvironmentLinkErrorBody>()
                    .await
                    .ok()
                    .map(|b| b.error);
                Err(ServiceError::Status {
                    status,
                    code,
                    message: None,
                })
            }
        }
    }

    /// Unlinks an Environment (`DELETE /v1/account/environments/:id`, guarded by `If-Match`), also
    /// while it is online: a Computer that unlinks itself.
    pub async fn unlink_environment(
        &self,
        bearer: &str,
        environment_id: &EnvironmentId,
        generation: &str,
    ) -> ServiceResult<()> {
        self.delete_link(bearer, environment_id, generation, "")
            .await
    }

    /// Removes another Computer from a list, only while it is offline. One that is back online
    /// keeps its generation, and the Service answers [`ServiceError::PreconditionFailed`].
    pub async fn remove_offline_environment(
        &self,
        bearer: &str,
        environment_id: &EnvironmentId,
        generation: &str,
    ) -> ServiceResult<()> {
        self.delete_link(bearer, environment_id, generation, "?when=offline")
            .await
    }

    async fn delete_link(
        &self,
        bearer: &str,
        environment_id: &EnvironmentId,
        generation: &str,
        condition: &str,
    ) -> ServiceResult<()> {
        let url = self.endpoint(&format!(
            "{ACCOUNT_ENVIRONMENTS_PATH}/{environment_id}{condition}"
        ))?;
        let response = self
            .http()
            .delete(url)
            .bearer_auth(bearer)
            .header(IF_MATCH, format_etag(generation))
            .send()
            .await?;
        match response.status().as_u16() {
            204 => Ok(()),
            401 => Err(ServiceError::Unauthorized),
            412 => Err(ServiceError::PreconditionFailed),
            429 => Err(ServiceError::RateLimited),
            status => {
                let code = response
                    .json::<EnvironmentLinkErrorBody>()
                    .await
                    .ok()
                    .map(|b| b.error);
                Err(ServiceError::Status {
                    status,
                    code,
                    message: None,
                })
            }
        }
    }

    /// Publishes a rotated channel key certificate (`PUT /v1/account/environments/:id/channel-key`).
    pub fn rotate_channel_key<'a>(
        &'a self,
        environment_id: &'a EnvironmentId,
        certificate: &'a ChannelKeyCertificate,
    ) -> BoxFuture<'a, ServiceResult<()>> {
        Box::pin(async move {
            let url = self.endpoint(&format!(
                "{ACCOUNT_ENVIRONMENTS_PATH}/{environment_id}/channel-key"
            ))?;
            let response = self.http().put(url).json(certificate).send().await?;
            match response.status().as_u16() {
                204 => Ok(()),
                404 => Err(ServiceError::NotFound),
                429 => Err(ServiceError::RateLimited),
                status => {
                    let code = response
                        .json::<EnvironmentLinkErrorBody>()
                        .await
                        .ok()
                        .map(|b| b.error);
                    Err(ServiceError::Status {
                        status,
                        code,
                        message: None,
                    })
                }
            }
        })
    }

    /// Records the origin of a linked Environment (`PUT /v1/account/environments/:id/origin`),
    /// signed with its identity key: a daemon holds no Account credential.
    pub fn report_environment_origin<'a>(
        &'a self,
        signer: &'a EnvironmentSigner,
        environment_id: &'a EnvironmentId,
        account_id: &'a AccountId,
        origin: &'a ReportedEnvironmentOrigin,
    ) -> BoxFuture<'a, ServiceResult<()>> {
        Box::pin(async move {
            let body = serde_json::to_vec(&EnvironmentOriginReport { account_id, origin })
                .map_err(ServiceError::InvalidJson)?;
            let path = format!("{ACCOUNT_ENVIRONMENTS_PATH}/{environment_id}/origin");
            let response = self
                .signed_environment_request(signer, reqwest::Method::PUT, &path, body)
                .await?;
            match response.status().as_u16() {
                204 => Ok(()),
                404 => Err(ServiceError::NotFound),
                429 => Err(ServiceError::RateLimited),
                status => {
                    let code = response
                        .json::<EnvironmentLinkErrorBody>()
                        .await
                        .ok()
                        .map(|b| b.error);
                    Err(ServiceError::Status {
                        status,
                        code,
                        message: None,
                    })
                }
            }
        })
    }

    /// Reads the name that every client shows for a linked Environment
    /// (`GET /v1/account/environments/:id/name`), signed with its identity key.
    pub async fn read_environment_name(
        &self,
        signer: &EnvironmentSigner,
        environment_id: &EnvironmentId,
    ) -> ServiceResult<String> {
        let path = format!("{ACCOUNT_ENVIRONMENTS_PATH}/{environment_id}/name");
        let response = self
            .signed_environment_request(signer, reqwest::Method::GET, &path, Vec::new())
            .await?;
        match response.status().as_u16() {
            200 => response
                .json::<EnvironmentNameBody>()
                .await
                .map(|body| body.name)
                .map_err(ServiceError::invalid_http_response),
            401 => Err(ServiceError::Unauthorized),
            404 => Err(ServiceError::NotFound),
            429 => Err(ServiceError::RateLimited),
            status => Err(ServiceError::Status {
                status,
                code: None,
                message: None,
            }),
        }
    }

    /// Checks whether an Environment is still linked to an Account (`POST /v1/environment-link`).
    pub fn environment_link_status<'a>(
        &'a self,
        request: &'a EnvironmentLinkStatusRequest,
    ) -> BoxFuture<'a, ServiceResult<EnvironmentLinkStatus>> {
        Box::pin(async move {
            let url = self.endpoint(ENVIRONMENT_LINK_STATUS_PATH)?;
            let response = self.http().post(url).json(request).send().await?;
            let status = response.status().as_u16();
            if status == 429 {
                return Err(ServiceError::RateLimited);
            }
            if !(200..300).contains(&status) {
                return Err(ServiceError::Status {
                    status,
                    code: None,
                    message: None,
                });
            }
            let generation = response
                .headers()
                .get(ETAG)
                .and_then(|v| v.to_str().ok())
                .and_then(parse_etag);
            let body: EnvironmentLinkStatusBody = response
                .json()
                .await
                .map_err(ServiceError::invalid_http_response)?;
            Ok(EnvironmentLinkStatus {
                linked: body.linked,
                active: body.active,
                key_matches: body.key_matches,
                generation,
                superseded: body.superseded,
            })
        })
    }

    /// Requests a 60s BootstrapGrant JWT (`POST /v1/account/environments/:id/grant`).
    pub fn request_bootstrap_grant<'a>(
        &'a self,
        bearer: &'a str,
        environment_id: &'a EnvironmentId,
        device_key: &'a DeviceKeyJwk,
    ) -> BoxFuture<'a, ServiceResult<SecretString>> {
        Box::pin(async move {
            let url = self.endpoint(&format!(
                "{ACCOUNT_ENVIRONMENTS_PATH}/{environment_id}/grant"
            ))?;
            let response = self
                .http()
                .post(url)
                .bearer_auth(bearer)
                .json(&BootstrapGrantRequest { key: device_key })
                .send()
                .await?;
            match response.status().as_u16() {
                200 => {
                    let body: BootstrapGrantResponse = response
                        .json()
                        .await
                        .map_err(ServiceError::invalid_http_response)?;
                    if !(1..=4096).contains(&body.grant.expose_secret().len()) {
                        return Err(ServiceError::InvalidResponse(
                            "invalid bootstrap grant length".to_owned(),
                        ));
                    }
                    Ok(body.grant)
                }
                401 => Err(ServiceError::Unauthorized),
                404 => Err(ServiceError::NotFound),
                429 => Err(ServiceError::RateLimited),
                status => {
                    let code = response
                        .json::<EnvironmentLinkErrorBody>()
                        .await
                        .ok()
                        .map(|b| b.error);
                    Err(ServiceError::Status {
                        status,
                        code,
                        message: None,
                    })
                }
            }
        })
    }

    /// Sends an HTTP request authenticated with `Authorization: Sigo-Environment <ms>.<sig>`.
    pub async fn signed_environment_request(
        &self,
        signer: &EnvironmentSigner,
        method: reqwest::Method,
        path: &str,
        body: Vec<u8>,
    ) -> ServiceResult<reqwest::Response> {
        let url = self.endpoint(path)?;
        let header = format_environment_auth_header(
            signer,
            method.as_str(),
            url.path(),
            &body,
            SystemClock.now().0,
        )?;
        let mut req = self
            .http()
            .request(method, url)
            .header(AUTHORIZATION, header);
        if !body.is_empty() {
            req = req.header(CONTENT_TYPE, "application/json").body(body);
        }
        Ok(req.send().await?)
    }
}
