//! Environment-authenticated Explainer follow-up delivery.

use serde::{Deserialize, Serialize, de::DeserializeOwned};
use sigo_types::id::{
    CoreId, EnvironmentId, ExplainerEntryId, ExplainerId, ExplainerPublishId, ExplainerThreadId,
    FollowUpId, TerminalId, WorkspaceId,
};
use sigo_types::time::{Clock, SystemClock};

use crate::signing::{DeviceKeyJwk, EnvironmentSigner, format_environment_auth_header};
use crate::{ServiceClient, ServiceError, ServiceResult};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowUpJob {
    pub intent: FollowUpIntent,
    pub html: String,
    pub source_note: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowUpCommentMessageQuote {
    pub author_name: String,
    pub text: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowUpCommentQuote {
    pub workspace_id: WorkspaceId,
    pub entry_id: ExplainerEntryId,
    pub thread_id: ExplainerThreadId,
    pub author_name: String,
    pub anchor_quote: String,
    pub messages: Vec<FollowUpCommentMessageQuote>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowUpIntent {
    pub id: ExplainerId,
    pub follow_up_id: FollowUpId,
    pub revision: u64,
    pub version: u64,
    pub environment_id: EnvironmentId,
    pub html_digest: String,
    pub source_note_digest: String,
    pub anchor: FollowUpAnchor,
    pub question: String,
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub comment_quotes: Vec<FollowUpCommentQuote>,
    pub public_key: DeviceKeyJwk,
    pub signature: String,
    pub launch: Option<FollowUpLaunch>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowUpLaunch {
    pub capability: String,
    pub repository_identity: String,
    pub commit: String,
    pub agent: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowUpAnchor {
    pub path: String,
    pub quote: String,
    pub prefix: String,
    pub suffix: String,
    pub unique_at_capture: bool,
    #[serde(flatten)]
    pub location: AnchorLocation,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum AnchorLocation {
    Text { start: u32, end: u32 },
    Svg { key: Option<String> },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowUpClaim {
    pub id: ExplainerId,
    pub follow_up_id: FollowUpId,
    pub revision: u64,
    pub attempt: ExplainerPublishId,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowUpTerminal {
    pub core_id: CoreId,
    pub address: TerminalId,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum FollowUpFailure {
    UntrustedDevice,
    InvalidProof,
    SourceUnavailable,
    RepositoryUnavailable,
    AgentUnavailable,
    LaunchUnconfirmed,
    AgentExited,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum FollowUpResponder {
    OriginalConversation,
    NewAgent,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum FollowUpOutcome {
    Active {
        terminal: FollowUpTerminal,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        responder: Option<FollowUpResponder>,
    },
    Answered {
        answer: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        responder: Option<FollowUpResponder>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        checked: bool,
        #[serde(
            rename = "checkedCommit",
            default,
            skip_serializing_if = "Option::is_none"
        )]
        checked_commit: Option<String>,
    },
    #[serde(rename = "needs-you")]
    NeedsYou {
        question: String,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        choices: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        responder: Option<FollowUpResponder>,
    },
    Failed {
        failure: FollowUpFailure,
    },
    Revision {
        version: u32,
    },
}

#[derive(Serialize)]
struct ResultBody<'a> {
    #[serde(flatten)]
    claim: &'a FollowUpClaim,
    #[serde(flatten)]
    outcome: &'a FollowUpOutcome,
}

#[derive(Deserialize)]
struct PendingJob {
    job: Option<FollowUpJob>,
}

#[derive(Deserialize)]
struct Decision {
    accepted: bool,
}

impl ServiceClient {
    pub async fn pull_explainer_follow_up(
        &self,
        environment_id: &EnvironmentId,
        signer: &EnvironmentSigner,
    ) -> ServiceResult<Option<FollowUpJob>> {
        let pending: PendingJob = self
            .explainer_delivery(environment_id, signer, "pull", &serde_json::json!({}))
            .await?;
        Ok(pending.job)
    }

    pub async fn claim_explainer_follow_up(
        &self,
        environment_id: &EnvironmentId,
        signer: &EnvironmentSigner,
        claim: &FollowUpClaim,
    ) -> ServiceResult<bool> {
        let decision: Decision = self
            .explainer_delivery(environment_id, signer, "claim", claim)
            .await?;
        Ok(decision.accepted)
    }

    pub async fn report_explainer_follow_up(
        &self,
        environment_id: &EnvironmentId,
        signer: &EnvironmentSigner,
        claim: &FollowUpClaim,
        outcome: &FollowUpOutcome,
    ) -> ServiceResult<bool> {
        let decision: Decision = self
            .explainer_delivery(
                environment_id,
                signer,
                "outcome",
                &ResultBody { claim, outcome },
            )
            .await?;
        Ok(decision.accepted)
    }

    async fn explainer_delivery<T: DeserializeOwned>(
        &self,
        environment_id: &EnvironmentId,
        signer: &EnvironmentSigner,
        operation: &str,
        body: &impl Serialize,
    ) -> ServiceResult<T> {
        if environment_id.as_str().len() > 128
            || !environment_id
                .as_str()
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        {
            return Err(ServiceError::InvalidResponse(
                "Invalid Environment identity".into(),
            ));
        }
        let path = format!("/v1/explainers/delivery/{environment_id}/{operation}");
        let body = serde_json::to_vec(body)
            .map_err(|_| ServiceError::InvalidResponse("Invalid follow-up message".into()))?;
        let timestamp = SystemClock.now().0;
        let header = format_environment_auth_header(signer, "POST", &path, &body, timestamp)?;
        let mut response = self
            .http()
            .post(self.endpoint(&path)?)
            .header("Authorization", header)
            .header("Content-Type", "application/json")
            .body(body)
            .send()
            .await?;
        let status = response.status().as_u16();
        match status {
            200 => {
                const MAX_DELIVERY_BYTES: usize = 6 * 16 * 1024 * 1024 + 64 * 1024;
                let mut bytes = Vec::new();
                while let Some(chunk) = response.chunk().await? {
                    if chunk.len() > MAX_DELIVERY_BYTES - bytes.len() {
                        return Err(ServiceError::InvalidResponse(
                            "Follow-up message is too large".into(),
                        ));
                    }
                    bytes.extend_from_slice(&chunk);
                }
                serde_json::from_slice(&bytes)
                    .map_err(|_| ServiceError::InvalidResponse("Invalid follow-up message".into()))
            }
            401 => Err(ServiceError::Unauthorized),
            429 => Err(ServiceError::RateLimited),
            status => Err(ServiceError::Status {
                status,
                code: None,
                message: None,
            }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answered_outcome_serializes_checked_commit_in_camel_case() {
        let outcome = FollowUpOutcome::Answered {
            answer: "Still matches current code.".into(),
            responder: Some(FollowUpResponder::NewAgent),
            checked: true,
            checked_commit: Some("0123456789abcdef0123456789abcdef01234567".into()),
        };
        let value = serde_json::to_value(&outcome).expect("serialize FollowUpOutcome::Answered");
        assert_eq!(value["state"], "answered");
        assert_eq!(value["checked"], true);
        assert_eq!(
            value["checkedCommit"],
            "0123456789abcdef0123456789abcdef01234567"
        );
        assert!(
            value.get("checked_commit").is_none(),
            "checked_commit must serialize as camelCase checkedCommit"
        );
        let round_trip: FollowUpOutcome =
            serde_json::from_value(value).expect("deserialize FollowUpOutcome::Answered");
        assert_eq!(round_trip, outcome);
    }
}
