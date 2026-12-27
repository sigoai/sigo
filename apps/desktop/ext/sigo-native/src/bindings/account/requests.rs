use serde::Deserialize;
use sigo_account_client::SensitiveAction;
use sigo_service_client::{EnvironmentLinkRequest, ReportedEnvironmentOrigin};
use sigo_types::id::EnvironmentId;

/// Sensitive action input payload accepted by automation / native invocation.
#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SensitiveActionRequest {
    CreatePersonalAccessToken {
        name: String,
        #[serde(default)]
        expires_in_days: Option<u32>,
    },
    LinkEnvironment {
        environment_id: EnvironmentId,
        name: String,
        #[serde(default)]
        public_key: Option<String>,
        #[serde(default)]
        proof: Option<String>,
        /// Origin that `proof` signs (ADR-0100).
        #[serde(default)]
        origin: Option<ReportedEnvironmentOrigin>,
    },
    ApproveDeviceCode {
        user_code: String,
        approve: bool,
    },
    IssueAddDeviceLogin {
        #[serde(default)]
        cancel: bool,
        #[serde(default)]
        token: Option<String>,
    },
    DeleteAccount,
}

impl From<SensitiveActionRequest> for SensitiveAction {
    fn from(request: SensitiveActionRequest) -> Self {
        match request {
            SensitiveActionRequest::CreatePersonalAccessToken {
                name,
                expires_in_days,
            } => SensitiveAction::CreatePersonalAccessToken {
                name,
                expires_in_days,
            },
            SensitiveActionRequest::LinkEnvironment {
                environment_id,
                name,
                public_key,
                proof,
                origin,
            } => {
                let proof_request = match (public_key, proof, origin) {
                    (Some(pk), Some(pr), Some(origin)) => Some(Box::new(EnvironmentLinkRequest {
                        environment_id: environment_id.clone(),
                        public_key: pk,
                        name: name.clone(),
                        proof: pr,
                        origin,
                        channel_key_certificate: None,
                        replaces: None,
                    })),
                    _ => None,
                };
                SensitiveAction::LinkEnvironment {
                    environment_id,
                    name,
                    proof_request,
                }
            }
            SensitiveActionRequest::ApproveDeviceCode { user_code, approve } => {
                SensitiveAction::ApproveDeviceCode { user_code, approve }
            }
            SensitiveActionRequest::IssueAddDeviceLogin { cancel, token } => {
                SensitiveAction::IssueAddDeviceLogin { cancel, token }
            }
            SensitiveActionRequest::DeleteAccount => SensitiveAction::DeleteAccount,
        }
    }
}
