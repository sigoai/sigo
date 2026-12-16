use std::path::Path;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use prost::Message as _;
use sigo_channel::rpc::{RpcServer, StatusCode, Trailer};
use sigo_protocol::DOMAIN_CODE_PERMISSION_DENIED;
use sigo_service_client::explainer_delivery::{FollowUpOutcome, FollowUpResponder};

use super::{CORE_TIMEOUT, LABEL, clean_bundle, current_link, ledger, trusted_executable};
use crate::agent_context::{AgentContext, classify_native_caller};
use crate::files::remote_machine::build_hardened_readonly_git_args;
use crate::peer::{PeerCredentials, PeerOrigin};
use crate::rpc_server::DaemonRpcState;

pub const ANSWER_METHOD: &str = "/sigo.explainers.v1.ExplainerService/Answer";

#[derive(Clone, PartialEq, prost::Message)]
pub struct AnswerRequest {
    #[prost(string, tag = "1")]
    pub answer: String,
    #[prost(bool, tag = "2")]
    pub needs_you: bool,
    #[prost(string, repeated, tag = "3")]
    pub choices: Vec<String>,
    #[prost(bool, tag = "4")]
    pub checked: bool,
}

#[derive(Clone, PartialEq, prost::Message)]
pub struct AnswerResponse {
    #[prost(string, tag = "1")]
    pub follow_up_id: String,
}

pub(crate) struct ExplainerAssignment {
    pub(crate) explainer_id: String,
    pub(crate) publish_id: String,
}

pub(crate) async fn assignment_for_caller(
    state: &DaemonRpcState,
    peer: &PeerCredentials,
) -> Result<Option<ExplainerAssignment>, Trailer> {
    if peer.origin != PeerOrigin::UnixSocket || !peer.is_local_owner {
        return Err(permission_denied());
    }
    let Some((_, attempt)) = find_assignment(state, peer).await? else {
        return Ok(None);
    };
    assignment_from_attempt(attempt)
}

fn assignment_from_attempt(
    attempt: ledger::Attempt,
) -> Result<Option<ExplainerAssignment>, Trailer> {
    if matches!(
        attempt.phase,
        ledger::Phase::Active | ledger::Phase::SendingToOriginal
    ) {
        return Ok(Some(ExplainerAssignment {
            explainer_id: attempt.claim.id,
            publish_id: attempt.claim.attempt,
        }));
    }
    // Original conversation terminals return to normal publishing once the active follow-up settles
    // or while a queued follow-up is waiting for the terminal to become ready.
    if attempt.phase == ledger::Phase::WaitingForOriginal
        || attempt.responder == Some(FollowUpResponder::OriginalConversation)
    {
        return Ok(None);
    }
    if matches!(attempt.outcome, Some(FollowUpOutcome::Answered { .. })) {
        return Ok(Some(ExplainerAssignment {
            explainer_id: attempt.claim.id,
            publish_id: attempt.claim.attempt,
        }));
    }
    Err(permission_denied())
}

async fn find_assignment(
    state: &DaemonRpcState,
    peer: &PeerCredentials,
) -> Result<Option<(String, ledger::Attempt)>, Trailer> {
    let Some(link) = current_link(&state.state_dir) else {
        return Ok(None);
    };
    let scope = ledger::scope(&link);
    let AgentContext::Agent(pane) =
        classify_native_caller(peer, &state.streams, &link.environment_id).await
    else {
        return Ok(None);
    };
    let created = pane.created_at.ok_or_else(permission_denied)?;
    if !current_link(&state.state_dir).is_some_and(|current| ledger::scope(&current) == scope) {
        return Err(permission_denied());
    }
    let attempt = ledger::for_pane(
        &ledger::open(&state.state_dir).map_err(|_| unavailable())?,
        &scope,
        &pane.terminal.core_id,
        &pane.terminal.address,
        created,
    )
    .map_err(|_| unavailable())?;
    if let Some(attempt) = attempt {
        return Ok(Some((scope, attempt)));
    }
    // Core may have accepted a new-agent terminal before the worker records the pane in its ledger.
    // Refuse an unbound publication until that assignment is visible.
    let (_, core) = state
        .streams
        .find_core_session(&pane.terminal.core_id)
        .await
        .ok_or_else(unavailable)?;
    let terminal = tokio::time::timeout(CORE_TIMEOUT, core.terminal_get(&pane.terminal.address))
        .await
        .map_err(|_| unavailable())?
        .map_err(|_| unavailable())?;
    if terminal.created_ms != created || terminal.labels.contains_key(LABEL) {
        return Err(unavailable());
    }
    Ok(None)
}

fn validate_choices(raw: &[String], needs_you: bool) -> Result<Vec<String>, Trailer> {
    if raw.is_empty() {
        return Ok(Vec::new());
    }
    if !needs_you || raw.len() > 4 {
        return Err(invalid_answer());
    }
    let mut choices = Vec::with_capacity(raw.len());
    for item in raw {
        let trimmed = item.trim();
        if trimmed.is_empty() || trimmed.encode_utf16().count() > 120 {
            return Err(invalid_answer());
        }
        choices.push(trimmed.to_owned());
    }
    Ok(choices)
}

async fn current_repo_head(repo: &Path) -> Option<String> {
    let args =
        build_hardened_readonly_git_args(&["rev-parse", "--verify", "HEAD^{commit}"]).ok()?;
    let git = trusted_executable("git")?;
    let mut command = tokio::process::Command::new(git);
    command
        .args(args)
        .current_dir(repo)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    for (key, _) in std::env::vars_os() {
        if key.to_string_lossy().starts_with("GIT_") {
            command.env_remove(key);
        }
    }
    command
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0");
    let output = tokio::time::timeout(Duration::from_secs(3), command.output())
        .await
        .ok()?
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let commit = std::str::from_utf8(&output.stdout).ok()?.trim();
    if matches!(commit.len(), 40 | 64)
        && commit
            .bytes()
            .all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f'))
    {
        Some(commit.to_owned())
    } else {
        None
    }
}

pub(crate) fn register(server: &RpcServer, state: Arc<DaemonRpcState>, peer: PeerCredentials) {
    server.handle_unary_bytes(ANSWER_METHOD, move |body, _ctx| {
        let state = Arc::clone(&state);
        let peer = peer.clone();
        async move {
            if peer.origin != PeerOrigin::UnixSocket || !peer.is_local_owner {
                return Err(permission_denied());
            }
            let request = AnswerRequest::decode(body.as_slice()).map_err(|_| invalid_answer())?;
            let answer = request.answer.trim();
            if answer.is_empty() || answer.encode_utf16().count() > 8000 {
                return Err(invalid_answer());
            }
            if request.checked && request.needs_you {
                return Err(invalid_answer());
            }
            let choices = validate_choices(&request.choices, request.needs_you)?;
            for _ in 0..5 {
                let (scope, attempt) = find_assignment(&state, &peer)
                    .await?
                    .ok_or_else(permission_denied)?;
                if request.checked && !attempt.is_code_check {
                    return Err(invalid_answer());
                }
                let db = ledger::open(&state.state_dir).map_err(|_| unavailable())?;
                let response = AnswerResponse {
                    follow_up_id: attempt.claim.follow_up_id.clone(),
                };
                if !request.needs_you
                    && let Some(FollowUpOutcome::Answered {
                        answer: prior,
                        checked: prior_checked,
                        ..
                    }) = &attempt.outcome
                    && prior == answer
                    && *prior_checked == request.checked
                {
                    return Ok(response.encode_to_vec());
                }
                if request.needs_you
                    && let Some(FollowUpOutcome::NeedsYou {
                        question: prior,
                        choices: prior_choices,
                        ..
                    }) = &attempt.outcome
                    && prior == answer
                    && *prior_choices == choices
                {
                    return Ok(response.encode_to_vec());
                }
                if !matches!(
                    attempt.phase,
                    ledger::Phase::Active | ledger::Phase::SendingToOriginal
                ) {
                    return Err(permission_denied());
                }
                let checked_commit = if request.checked {
                    if let Some(source) = &attempt.source {
                        current_repo_head(&source.repo).await
                    } else {
                        None
                    }
                } else {
                    None
                };
                let responder = Some(attempt.responder.unwrap_or(FollowUpResponder::NewAgent));
                let mut result = attempt.clone();
                result.phase = ledger::Phase::Settled;
                result.reported = false;
                result.outcome = Some(if request.needs_you {
                    FollowUpOutcome::NeedsYou {
                        question: answer.to_owned(),
                        choices: choices.clone(),
                        responder,
                    }
                } else {
                    FollowUpOutcome::Answered {
                        answer: answer.to_owned(),
                        responder,
                        checked: request.checked,
                        checked_commit,
                    }
                });
                if ledger::save(&db, &scope, &attempt, &result).map_err(|_| unavailable())? {
                    let _ = clean_bundle(&state.state_dir, &scope, &result);
                    return Ok(response.encode_to_vec());
                }
            }
            Err(unavailable())
        }
    });
}

fn permission_denied() -> Trailer {
    Trailer::error(
        StatusCode::PermissionDenied,
        DOMAIN_CODE_PERMISSION_DENIED,
        "Answer from the agent terminal assigned to this Explainer follow-up.",
    )
}

fn invalid_answer() -> Trailer {
    Trailer::error(
        StatusCode::InvalidArgument,
        "",
        "Enter an answer of 1 to 8000 characters.",
    )
}

fn unavailable() -> Trailer {
    Trailer::error(
        StatusCode::Unavailable,
        "",
        "Could not save the answer. Try again.",
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use sigo_service_client::explainer_delivery::{FollowUpClaim, FollowUpFailure};

    fn base_attempt(phase: ledger::Phase, responder: Option<FollowUpResponder>) -> ledger::Attempt {
        ledger::Attempt {
            claim: FollowUpClaim {
                id: "explainer-1".into(),
                follow_up_id: "fu-1".into(),
                revision: 1,
                attempt: "attempt-1".into(),
            },
            phase,
            core_id: Some("local".into()),
            pane_created_at: Some(99),
            terminal: None,
            outcome: None,
            reported: false,
            bundle_cleaned: false,
            responder,
            original_conversation_id: None,
            original_agent: None,
            wait_started_ms: None,
            device_id: None,
            source: None,
            is_code_check: false,
            has_comment_quotes: false,
        }
    }

    #[test]
    fn original_terminal_publish_is_allowed_while_waiting_or_after_failed_or_settled() {
        assert!(
            assignment_from_attempt(base_attempt(ledger::Phase::WaitingForOriginal, None))
                .unwrap()
                .is_none()
        );
        let mut failed_original = base_attempt(
            ledger::Phase::Settled,
            Some(FollowUpResponder::OriginalConversation),
        );
        failed_original.outcome = Some(FollowUpOutcome::Failed {
            failure: FollowUpFailure::AgentExited,
        });
        assert!(assignment_from_attempt(failed_original).unwrap().is_none());

        assert!(
            assignment_from_attempt(base_attempt(
                ledger::Phase::SendingToOriginal,
                Some(FollowUpResponder::OriginalConversation),
            ))
            .unwrap()
            .is_some()
        );
        assert!(
            assignment_from_attempt(base_attempt(
                ledger::Phase::Active,
                Some(FollowUpResponder::OriginalConversation),
            ))
            .unwrap()
            .is_some()
        );
    }
}
