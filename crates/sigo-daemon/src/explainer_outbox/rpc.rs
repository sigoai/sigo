use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use sigo_explainer_capture::MAX_HTML_BYTES;
use sigo_protocol::explainers::v1::{
    DecidePublicationConsentRequest, DecidePublicationConsentResponse, ExplainerPublicationService,
    GetPublicationConsentRequest, GetPublicationConsentResponse, PublicationConsent,
    SubmitPublicationRequest, SubmitPublicationResponse,
    decide_publication_consent_request::Choice, submit_publication_response::Outcome,
};
use sigo_rpc::{StatusCode, Trailer};
use sigo_service_client::explainers::{
    ExplainerConversation, ExplainerOrigin, ExplainerRepository, ExplainerTerminal,
};
use sigo_types::error::codes;
use uuid::Uuid;

use crate::explainer_follow_ups::ExplainerDeps;
use crate::peer::PeerOrigin;
use crate::rpc_auth::{DaemonAuthorizer, LocalOwnerCtx, WorkbenchCtx};
use crate::source_registry::register_checkout;
use sigo_access::SessionCaller;
use sigo_explainer_capture::explainer_sources::{read_repository_origin, read_source_origin};

use super::store::{Publication, Scope};
use super::{ExplainerOutbox, PublicationStatus};

/// Generated `sigo.explainers.v1.ExplainerPublicationService` implementation mounted on
/// `DaemonRouter` (ADR-0081).
pub(crate) struct ExplainerPublicationRpc {
    state: Arc<ExplainerDeps>,
}

impl ExplainerPublicationRpc {
    pub(crate) fn new(state: Arc<ExplainerDeps>) -> Self {
        Self { state }
    }
}

impl ExplainerPublicationService<DaemonAuthorizer> for ExplainerPublicationRpc {
    async fn submit_publication(
        &self,
        caller: LocalOwnerCtx,
        request: SubmitPublicationRequest,
    ) -> Result<SubmitPublicationResponse, Trailer> {
        let peer = caller.peer();
        if peer.origin != PeerOrigin::UnixSocket {
            return Err(denied());
        }
        let outbox = outbox(&self.state)?;
        validate(&request)?;
        let scope = outbox
            .scope()
            .await
            .filter(|scope| {
                request.service_origin.is_empty() || scope.service == request.service_origin
            })
            .ok_or_else(link_required)?;
        let assignment =
            crate::explainer_follow_ups::assignment_for_caller(&self.state, peer).await?;
        let mut input = publication(&self.state, peer, &scope, request).await?;
        let bound_publish_id = if let Some(assignment) = assignment {
            if input
                .explainer_id
                .as_ref()
                .is_some_and(|id| id != &assignment.explainer_id)
            {
                return Err(Trailer::error(
                    StatusCode::PermissionDenied,
                    codes::PERMISSION_DENIED,
                    "Publish a follow-up revision to its assigned Explainer.",
                ));
            }
            input.explainer_id = Some(assignment.explainer_id);
            input.file_key = None;
            Some(assignment.publish_id)
        } else {
            None
        };
        if outbox.scope().await.as_ref() != Some(&scope) {
            return Err(link_required());
        }
        let (publish_id, result) = outbox
            .submit(&scope, input, bound_publish_id)
            .await
            .map_err(|error| {
                Trailer::error(
                    StatusCode::FailedPrecondition,
                    codes::EXPLAINER_PUBLICATION_FAILED,
                    error.to_string(),
                )
            })?;
        let (outcome, explainer_id, version, phone_overflow) = match result {
            PublicationStatus::WaitingForOwner => (Outcome::WaitingForOwner, None, 0, false),
            PublicationStatus::Queued => (Outcome::Queued, None, 0, false),
            PublicationStatus::Published(receipt) => (
                Outcome::Published,
                Some(receipt.id),
                receipt.version,
                receipt.warning.is_some(),
            ),
        };
        Ok(SubmitPublicationResponse {
            outcome: outcome.into(),
            publish_id: publish_id.into_inner(),
            explainer_id: explainer_id.map(sigo_types::id::ExplainerId::into_inner),
            version,
            phone_overflow,
            service_origin: scope.service,
        })
    }

    async fn get_publication_consent(
        &self,
        caller: WorkbenchCtx,
        _request: GetPublicationConsentRequest,
    ) -> Result<GetPublicationConsentResponse, Trailer> {
        require_human_origin(&self.state, caller.caller()).await?;
        let outbox = outbox(&self.state)?;
        let pending = match human_scope(&outbox, caller.caller()).await? {
            Some(scope) => outbox.pending(&scope).await.map_err(|_| unavailable())?,
            None => None,
        }
        .map(|entry| PublicationConsent {
            id: entry.id.into_inner(),
            title: entry.title,
            terminal_core_id: entry
                .terminal_core_id
                .map(sigo_types::id::CoreId::into_inner),
            terminal_id: entry.terminal_address,
            mac: cfg!(target_os = "macos"),
        });
        Ok(GetPublicationConsentResponse { pending })
    }

    async fn decide_publication_consent(
        &self,
        caller: WorkbenchCtx,
        request: DecidePublicationConsentRequest,
    ) -> Result<DecidePublicationConsentResponse, Trailer> {
        require_human_origin(&self.state, caller.caller()).await?;
        let approve = match Choice::try_from(request.choice) {
            Ok(Choice::KeepOnSigo) => true,
            Ok(Choice::KeepOnComputer) => false,
            _ => return Err(invalid()),
        };
        if Uuid::parse_str(&request.id).is_err() {
            return Err(invalid());
        }
        let outbox = outbox(&self.state)?;
        let scope = human_scope(&outbox, caller.caller())
            .await?
            .ok_or_else(link_required)?;
        if !outbox
            .decide(&scope, &request.id.parse().map_err(|_| invalid())?, approve)
            .await
            .map_err(|_| unavailable())?
        {
            return Err(Trailer::error(
                StatusCode::NotFound,
                codes::REQUEST_UNAVAILABLE,
                "This consent request is no longer pending.",
            ));
        }
        Ok(DecidePublicationConsentResponse {})
    }
}

fn validate(request: &SubmitPublicationRequest) -> Result<(), Trailer> {
    if request.title.trim().is_empty()
        || request.title.encode_utf16().count() > 240
        || request.source_note.trim().is_empty()
        || request.source_note.encode_utf16().count() > 4000
        || request.html.is_empty()
        || request.html.len() > MAX_HTML_BYTES
        || request
            .explainer_id
            .as_ref()
            .is_some_and(|id| Uuid::parse_str(id).is_err())
        || request
            .file_key
            .as_ref()
            .is_some_and(|key| key.len() != 64 || !key.bytes().all(|byte| byte.is_ascii_hexdigit()))
        || request
            .repository_root
            .as_ref()
            .is_some_and(|root| !root.starts_with('/') || root.encode_utf16().count() > 4096)
        || request.repository_commit.as_ref().is_some_and(|commit| {
            !matches!(commit.len(), 40 | 64) || !commit.bytes().all(|byte| byte.is_ascii_hexdigit())
        })
    {
        return Err(invalid());
    }
    Ok(())
}

async fn publication(
    state: &ExplainerDeps,
    peer: &crate::peer::PeerCredentials,
    scope: &Scope,
    request: SubmitPublicationRequest,
) -> Result<Publication, Trailer> {
    let repository = source_repository(state, &request).await?;
    let (context, pane_created_at) = tokio::time::timeout(
        Duration::from_secs(3),
        state.conversations().caller_context(peer),
    )
    .await
    .ok()
    .filter(|(context, _)| {
        context.service_origin.as_ref() == Some(&scope.service)
            && context.account_id.as_deref() == Some(scope.account.as_str())
            && context.environment_id == scope.environment.as_str()
    })
    .map_or((None, None), |(context, created)| (Some(context), created));
    let terminal = context
        .as_ref()
        .and_then(|context| context.terminal.as_ref())
        .and_then(|terminal| {
            Some(ExplainerTerminal {
                core_id: terminal.core_id.parse().ok()?,
                address: terminal.terminal_id.parse().ok()?,
            })
        });
    let conversation = context
        .and_then(|context| context.conversation)
        .and_then(|conversation| {
            Some(ExplainerConversation {
                agent: conversation.agent,
                id: conversation.id.parse().ok()?,
            })
        });
    let file_key = conversation.as_ref().and(request.file_key);
    Ok(Publication {
        explainer_id: request
            .explainer_id
            .map(|id| id.parse())
            .transpose()
            .map_err(|_| invalid())?,
        title: request.title,
        html: request.html,
        source_note: request.source_note,
        origin: Some(ExplainerOrigin {
            environment_id: Some(scope.environment.clone()),
            terminal,
            conversation,
            repository,
        }),
        file_key,
        pane_created_at,
    })
}

async fn source_repository(
    state: &ExplainerDeps,
    request: &SubmitPublicationRequest,
) -> Result<Option<ExplainerRepository>, Trailer> {
    let Some((root, commit)) = request
        .repository_root
        .as_ref()
        .zip(request.repository_commit.as_ref())
    else {
        return if request.source_files.is_empty() {
            Ok(None)
        } else {
            Err(invalid())
        };
    };
    if request.source_files.is_empty() {
        let (_cancel, mut receiver) = tokio::sync::watch::channel(false);
        let commit_lower = commit.to_ascii_lowercase();
        if let Ok(source) =
            read_repository_origin(Path::new(root), Some(&commit_lower), &mut receiver).await
        {
            let _ = register_checkout(&state.state_dir, &source, &mut receiver).await;
            return Ok(Some(ExplainerRepository {
                root: source.root,
                commit: source.commit,
                identity: source.identity,
                source_files: Vec::new(),
            }));
        }
        return Ok(Some(ExplainerRepository {
            root: root.clone(),
            commit: commit_lower,
            identity: None,
            source_files: Vec::new(),
        }));
    }
    let (_cancel, mut receiver) = tokio::sync::watch::channel(false);
    let mapped = |error: sigo_explainer_capture::explainer_sources::SourceError| {
        Trailer::error(
            StatusCode::InvalidArgument,
            codes::SOURCE_MANIFEST_INVALID,
            error.to_string(),
        )
    };
    let source = read_source_origin(
        Path::new(root),
        Some(commit),
        &request.source_files,
        &mut receiver,
    )
    .await
    .map_err(mapped)?;
    register_checkout(&state.state_dir, &source, &mut receiver)
        .await
        .map_err(mapped)?;
    Ok(Some(ExplainerRepository {
        root: source.root,
        commit: source.commit,
        identity: source.identity,
        source_files: source.source_files,
    }))
}

async fn human_scope(
    outbox: &ExplainerOutbox,
    caller: &SessionCaller,
) -> Result<Option<Scope>, Trailer> {
    let current = outbox.scope().await;
    if let Some(relay) = caller.relay_context() {
        let relay_scope = relay.session_attachment::<Scope>();
        if relay_scope.is_none() || current != relay_scope {
            return Err(denied());
        }
    }
    Ok(current)
}

async fn require_human_origin(
    state: &ExplainerDeps,
    caller: &SessionCaller,
) -> Result<(), Trailer> {
    match caller {
        SessionCaller::Local(peer) => {
            if !peer.is_local_owner || peer.origin != PeerOrigin::UnixSocket {
                return Err(denied());
            }
            let context = state.operation_approvals.classify(peer.clone()).await;
            if context == sigo_inbox::AgentContext::Ordinary {
                Ok(())
            } else {
                Err(denied())
            }
        }
        SessionCaller::Relay(_) => Ok(()),
    }
}

fn outbox(state: &ExplainerDeps) -> Result<ExplainerOutbox, Trailer> {
    state.explainer_outbox().ok_or_else(unavailable)
}

fn invalid() -> Trailer {
    Trailer::error(
        StatusCode::InvalidArgument,
        codes::INVALID_REQUEST,
        "Invalid Explainer publication request.",
    )
}

fn denied() -> Trailer {
    Trailer::error(
        StatusCode::PermissionDenied,
        codes::PERMISSION_DENIED,
        "This operation requires an authorized Workbench.",
    )
}

fn link_required() -> Trailer {
    Trailer::error(
        StatusCode::FailedPrecondition,
        codes::COMPUTER_LINK_REQUIRED,
        "Link this Computer before publishing Explainers.",
    )
}

fn unavailable() -> Trailer {
    Trailer::error(
        StatusCode::Unavailable,
        "",
        "The Explainer publication queue is unavailable.",
    )
}
