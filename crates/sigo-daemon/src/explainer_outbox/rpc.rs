use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use prost::Message as _;
use sigo_channel::rpc::{RpcServer, StatusCode, Trailer};
use sigo_explainer_capture::MAX_HTML_BYTES;
use sigo_protocol::explainers::v1::{
    DecidePublicationConsentRequest, DecidePublicationConsentResponse,
    GetPublicationConsentRequest, GetPublicationConsentResponse, PublicationConsent,
    SubmitPublicationRequest, SubmitPublicationResponse,
    decide_publication_consent_request::Choice, submit_publication_response::Outcome,
};
use sigo_protocol::{DOMAIN_CODE_INVALID_REQUEST, DOMAIN_CODE_PERMISSION_DENIED};
use sigo_service_client::explainers::{
    ExplainerConversation, ExplainerOrigin, ExplainerRepository, ExplainerTerminal,
};
use uuid::Uuid;

use crate::access::SessionCaller;
use crate::conversations::rpc::resolve_caller_context_with_pane_created;
use crate::explainer_sources::{read_repository_origin, read_source_origin, register_checkout};
use crate::peer::PeerOrigin;
use crate::rpc_server::DaemonRpcState;

use super::store::{Publication, Scope};
use super::{ExplainerOutbox, PublicationStatus};

pub const SUBMIT: &str = "/sigo.explainers.v1.ExplainerPublicationService/SubmitPublication";
const GET: &str = "/sigo.explainers.v1.ExplainerPublicationService/GetPublicationConsent";
const DECIDE: &str = "/sigo.explainers.v1.ExplainerPublicationService/DecidePublicationConsent";

pub fn register_explainer_outbox_handlers(
    server: &RpcServer,
    state: Arc<DaemonRpcState>,
    caller: SessionCaller,
) {
    let relay_scope = caller
        .relay_context()
        .and_then(|_| state.inbox.explainer_outbox()?.scope());
    let get_relay_scope = relay_scope.clone();
    let submit_state = Arc::clone(&state);
    let submit_caller = caller.clone();
    server.handle_unary_bytes(SUBMIT, move |body, _| {
        let state = Arc::clone(&submit_state);
        let caller = submit_caller.clone();
        async move {
            let peer = caller.require_owner_peer()?;
            if peer.origin != PeerOrigin::UnixSocket {
                return Err(denied());
            }
            let outbox = outbox(&state)?;
            let request =
                SubmitPublicationRequest::decode(body.as_slice()).map_err(|_| invalid())?;
            validate(&request)?;
            let scope = outbox
                .scope()
                .filter(|scope| {
                    request.service_origin.is_empty() || scope.service == request.service_origin
                })
                .ok_or_else(link_required)?;
            let assignment =
                crate::explainer_follow_ups::assignment_for_caller(&state, peer).await?;
            let mut input = publication(&state, peer, &scope, request).await?;
            let bound_publish_id = if let Some(assignment) = assignment {
                if input
                    .explainer_id
                    .as_ref()
                    .is_some_and(|id| id != &assignment.explainer_id)
                {
                    return Err(Trailer::error(
                        StatusCode::PermissionDenied,
                        DOMAIN_CODE_PERMISSION_DENIED,
                        "Publish a follow-up revision to its assigned Explainer.",
                    ));
                }
                input.explainer_id = Some(assignment.explainer_id);
                input.file_key = None;
                Some(assignment.publish_id)
            } else {
                None
            };
            if outbox.scope().as_ref() != Some(&scope) {
                return Err(link_required());
            }
            let (publish_id, result) = outbox
                .submit(&scope, input, bound_publish_id)
                .await
                .map_err(|error| {
                    Trailer::error(
                        StatusCode::FailedPrecondition,
                        "explainer_publication_failed",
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
                publish_id,
                explainer_id,
                version,
                phone_overflow,
                service_origin: scope.service,
            }
            .encode_to_vec())
        }
    });

    let get_state = Arc::clone(&state);
    let get_caller = caller.clone();
    server.handle_unary_bytes(GET, move |body, _| {
        let state = Arc::clone(&get_state);
        let caller = get_caller.clone();
        let relay_scope = get_relay_scope.clone();
        async move {
            require_human(&state, &caller)?;
            GetPublicationConsentRequest::decode(body.as_slice()).map_err(|_| invalid())?;
            let outbox = outbox(&state)?;
            let pending = match human_scope(&outbox, &caller, relay_scope.as_ref())? {
                Some(scope) => outbox.pending(&scope).map_err(|_| unavailable())?,
                None => None,
            }
            .map(|entry| PublicationConsent {
                id: entry.id,
                title: entry.title,
                terminal_core_id: entry.terminal_core_id,
                terminal_address: entry.terminal_address,
                mac: cfg!(target_os = "macos"),
            });
            Ok(GetPublicationConsentResponse { pending }.encode_to_vec())
        }
    });

    server.handle_unary_bytes(DECIDE, move |body, _| {
        let state = Arc::clone(&state);
        let caller = caller.clone();
        let relay_scope = relay_scope.clone();
        async move {
            require_human(&state, &caller)?;
            let request =
                DecidePublicationConsentRequest::decode(body.as_slice()).map_err(|_| invalid())?;
            let approve = match Choice::try_from(request.choice) {
                Ok(Choice::KeepOnSigo) => true,
                Ok(Choice::KeepOnComputer) => false,
                _ => return Err(invalid()),
            };
            if Uuid::parse_str(&request.id).is_err() {
                return Err(invalid());
            }
            let outbox = outbox(&state)?;
            let scope =
                human_scope(&outbox, &caller, relay_scope.as_ref())?.ok_or_else(link_required)?;
            if !outbox
                .decide(&scope, &request.id, approve)
                .map_err(|_| unavailable())?
            {
                return Err(Trailer::error(
                    StatusCode::NotFound,
                    "request_unavailable",
                    "This consent request is no longer pending.",
                ));
            }
            Ok(DecidePublicationConsentResponse {}.encode_to_vec())
        }
    });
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
    state: &DaemonRpcState,
    peer: &crate::peer::PeerCredentials,
    scope: &Scope,
    request: SubmitPublicationRequest,
) -> Result<Publication, Trailer> {
    let repository = source_repository(state, &request).await?;
    let (context, pane_created_at) = tokio::time::timeout(
        Duration::from_secs(3),
        resolve_caller_context_with_pane_created(state, peer),
    )
    .await
    .ok()
    .filter(|(context, _)| {
        context.service_origin.as_ref() == Some(&scope.service)
            && context.account_id.as_ref() == Some(&scope.account)
            && context.environment_id == scope.environment
    })
    .map_or((None, None), |(context, created)| (Some(context), created));
    let terminal = context
        .as_ref()
        .and_then(|context| context.terminal.as_ref())
        .map(|terminal| ExplainerTerminal {
            core_id: terminal.core_id.clone(),
            address: terminal.address.clone(),
        });
    let conversation = context
        .and_then(|context| context.conversation)
        .map(|conversation| ExplainerConversation {
            agent: conversation.agent,
            id: conversation.id,
        });
    let file_key = conversation.as_ref().and(request.file_key);
    Ok(Publication {
        explainer_id: request.explainer_id,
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
    state: &DaemonRpcState,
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
    let mapped = |error: crate::explainer_sources::SourceError| {
        Trailer::error(
            StatusCode::InvalidArgument,
            "source_manifest_invalid",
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

fn human_scope(
    outbox: &ExplainerOutbox,
    caller: &SessionCaller,
    relay_scope: Option<&Scope>,
) -> Result<Option<Scope>, Trailer> {
    let current = outbox.scope();
    if caller.relay_context().is_some()
        && (relay_scope.is_none() || current.as_ref() != relay_scope)
    {
        return Err(denied());
    }
    Ok(current)
}

fn require_human(state: &DaemonRpcState, caller: &SessionCaller) -> Result<(), Trailer> {
    caller.require_workbench_access(&state.access)?;
    match caller {
        SessionCaller::Local(peer) if !peer.is_loopback_workbench() => Err(denied()),
        SessionCaller::Relay(_) if !state.allow_remote_writes => Err(denied()),
        _ => Ok(()),
    }
}

fn outbox(state: &DaemonRpcState) -> Result<ExplainerOutbox, Trailer> {
    state.inbox.explainer_outbox().ok_or_else(unavailable)
}

fn invalid() -> Trailer {
    Trailer::error(
        StatusCode::InvalidArgument,
        DOMAIN_CODE_INVALID_REQUEST,
        "Invalid Explainer publication request.",
    )
}

fn denied() -> Trailer {
    Trailer::error(
        StatusCode::PermissionDenied,
        DOMAIN_CODE_PERMISSION_DENIED,
        "This operation requires an authorized Workbench.",
    )
}

fn link_required() -> Trailer {
    Trailer::error(
        StatusCode::FailedPrecondition,
        "computer_link_required",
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
