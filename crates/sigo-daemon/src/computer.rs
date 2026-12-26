//! Environment mutation (`MutateEnvironment`), Relay link refresh (`RefreshLink`), and read-only
//! offline `access.sqlite` snapshot helpers.

use std::path::Path;
use std::time::Duration;

use sigo_service_client::{ServiceClient, ServiceError, ServiceOrigin};
use sigo_types::error::codes;
use sigo_types::id::EnvironmentId;
use sigo_types::secret::SecretString;

use sigo_environment_store::{EndedLink, EnvironmentStore, LinkEnd};
use sigo_relay_host::RelayState;

const ACCOUNT_LINK_LOCK_TIMEOUT: Duration = Duration::from_secs(12);

#[derive(Clone, Copy)]
pub(crate) enum Action {
    Rename,
    Unlink,
    Invalid,
}

#[derive(Clone)]
pub(crate) struct Mutation {
    pub action: Action,
    pub environment_id: Option<EnvironmentId>,
    pub name: String,
    pub service_origin: String,
    pub bearer: SecretString,
    pub generation: String,
}

pub(crate) enum Outcome {
    Renamed,
    Unlinked,
    Error(String),
}

pub(crate) struct LinkStatus {
    pub link_state: String,
    pub environment_id: Option<EnvironmentId>,
    pub service_origin: String,
}

/// Executes `EnvironmentService/MutateEnvironment` (rename/unlink with remote-write gating).
pub(crate) async fn handle_mutate_environment(
    state_dir: &Path,
    allow_remote_writes: bool,
    relay_state: &RelayState,
    req: Mutation,
) -> Outcome {
    let Some(link) = EnvironmentStore::new(state_dir)
        .read_link_snapshot()
        .await
        .ok()
        .flatten()
    else {
        return Outcome::Error(codes::ACCOUNT_MISMATCH.to_owned());
    };
    if link.ended.is_some() || link.service_origin != req.service_origin {
        return Outcome::Error(codes::ACCOUNT_MISMATCH.to_owned());
    }

    let Some(environment_id) = req.environment_id else {
        return Outcome::Error(codes::FAILED.to_owned());
    };
    let is_local = environment_id == link.environment_id;
    if !is_local && !allow_remote_writes {
        return Outcome::Error(codes::REMOTE_WRITE_DISABLED.to_owned());
    }

    let Ok(origin) = ServiceOrigin::parse(&req.service_origin) else {
        return Outcome::Error(codes::FAILED.to_owned());
    };
    let Ok(client) = ServiceClient::with_timeout(origin, Duration::from_secs(12)) else {
        return Outcome::Error(codes::FAILED.to_owned());
    };

    // Verify caller's bearer token belongs to the same Account linked to this Computer.
    match client.get_session(req.bearer.expose_secret()).await {
        Ok(Some(session)) => {
            if session.user.id != link.account_id {
                return Outcome::Error(codes::ACCOUNT_MISMATCH.to_owned());
            }
        }
        Ok(None) | Err(ServiceError::Unauthorized) => {
            return Outcome::Error(codes::SIGN_IN_REQUIRED.to_owned());
        }
        Err(_) => return Outcome::Error(codes::FAILED.to_owned()),
    }

    let lock_store = EnvironmentStore::new(state_dir);
    let Ok(_lock) = lock_store
        .acquire_account_link_lock(ACCOUNT_LINK_LOCK_TIMEOUT)
        .await
    else {
        return Outcome::Error(codes::FAILED.to_owned());
    };

    // Re-check local account link under lock (CAS fence).
    let Some(current) = EnvironmentStore::new(state_dir)
        .read_link_snapshot()
        .await
        .ok()
        .flatten()
    else {
        return Outcome::Error(codes::LINK_CHANGED.to_owned());
    };
    if current.ended.is_some()
        || current.service_origin != link.service_origin
        || current.account_id != link.account_id
        || current.linked_at != link.linked_at
    {
        return Outcome::Error(codes::LINK_CHANGED.to_owned());
    }

    match req.action {
        Action::Rename => {
            match client
                .rename_environment(
                    req.bearer.expose_secret(),
                    &environment_id,
                    &req.generation,
                    &req.name,
                )
                .await
            {
                Ok(()) => {
                    if is_local {
                        relay_state.notify_link_changed();
                    }
                    Outcome::Renamed
                }
                Err(ServiceError::Unauthorized) => {
                    Outcome::Error(codes::SIGN_IN_REQUIRED.to_owned())
                }
                Err(ServiceError::PreconditionFailed) => {
                    Outcome::Error(codes::LINK_CHANGED.to_owned())
                }
                Err(ServiceError::Status {
                    code: Some(code), ..
                }) if code == codes::LINK_CHANGED => Outcome::Error(codes::LINK_CHANGED.to_owned()),
                Err(_) => Outcome::Error(codes::UNCONFIRMED.to_owned()),
            }
        }
        Action::Unlink => {
            match client
                .unlink_environment(req.bearer.expose_secret(), &environment_id, &req.generation)
                .await
            {
                Ok(()) => {
                    if is_local {
                        let _ = EnvironmentStore::new(state_dir)
                            .mark_account_link_ended_cas(
                                &current.service_origin,
                                &current.account_id,
                                current.linked_at,
                                EndedLink::now(LinkEnd::Unlinked),
                            )
                            .await;
                        relay_state.notify_link_changed();
                    }
                    Outcome::Unlinked
                }
                Err(ServiceError::Unauthorized) => {
                    Outcome::Error(codes::SIGN_IN_REQUIRED.to_owned())
                }
                Err(ServiceError::PreconditionFailed) => {
                    Outcome::Error(codes::LINK_CHANGED.to_owned())
                }
                Err(ServiceError::Status {
                    code: Some(code), ..
                }) if code == codes::LINK_CHANGED || code == codes::UNLINK_PENDING => {
                    Outcome::Error(code)
                }
                Err(_) => Outcome::Error(codes::UNCONFIRMED.to_owned()),
            }
        }
        Action::Invalid => Outcome::Error(codes::FAILED.to_owned()),
    }
}

/// Executes `EnvironmentService/RefreshLink`: wakes the Relay supervisor to re-read `environment.sqlite`.
pub(crate) async fn handle_refresh_link(state_dir: &Path, relay_state: &RelayState) -> LinkStatus {
    relay_state.notify_link_changed();
    match EnvironmentStore::new(state_dir)
        .read_link_snapshot()
        .await
        .ok()
        .flatten()
    {
        None => LinkStatus {
            link_state: "not_linked".to_owned(),
            environment_id: None,
            service_origin: String::new(),
        },
        Some(snap) => LinkStatus {
            link_state: EndedLink::link_state(snap.ended).to_owned(),
            environment_id: Some(snap.environment_id),
            service_origin: snap.service_origin,
        },
    }
}
