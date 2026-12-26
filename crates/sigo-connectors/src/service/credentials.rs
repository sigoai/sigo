//! Keeping a sign-in alive, and ending it (ADR-0107).
//!
//! A credential is refreshed before it runs out, and once more when the service answers `401`. Only
//! the service ends a sign-in: with `invalid_grant`, or with a `401` that no refresh cures. A request
//! that failed on the way changes nothing.
//!
//! One gate for each connection lets one refresh run at a time. What a refresh brings replaces the old
//! credential in one write, and only while the old one is still stored, so a crash, `Reconnect` or
//! `Disconnect` at any point leaves one whole credential or none.
//!
//! `Disconnect` deletes first and asks the service afterwards, in work that goes on without the
//! caller: no network keeps a credential on the computer.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sigo_types::sync::MutexExt;

use super::{
    ConnectionKind, ConnectionView, ConnectorHttpError, ConnectorStoreError,
    ConnectorsServiceState, DisconnectConnectorRequest, DisconnectConnectorResponse,
    ManualRevocation, SecretString, StatusCode, StoredConnectionSecret, Trailer,
    UNREADABLE_CREDENTIAL, auth_failed, codes, connection_not_found, internal_err, invalid_request,
    is_valid_id, map_http_err,
};
use crate::oauth::{OAuthError, refresh, revoke};
use crate::policy::sign_in_expired;
use crate::store::{Credential, CredentialRevision, RemovedConnection};

/// A credential with less time left than this is refreshed before it is used. It covers the few
/// requests of one call.
const REFRESH_AHEAD_MS: i64 = 60 * 1000;

/// The owner waits this long to read whether the service ended a sign-in.
const REVOCATION_TIMEOUT: Duration = Duration::from_secs(10);

/// Why a request could not be made with the sign-in of a connection.
#[derive(Debug)]
pub(super) enum SignedInError {
    /// The connection was disconnected.
    NotFound,
    /// The sign-in is gone. The reason names the next step.
    Ended(String),
    /// The sign-in could not be refreshed now. Nothing changed, and trying again may work.
    NotRefreshed(String),
    /// The server got the request and failed, or could not be reached.
    Http(ConnectorHttpError),
    Internal(Trailer),
}

impl SignedInError {
    pub(super) fn into_trailer(self, connection_id: &str) -> Trailer {
        match self {
            Self::NotFound => connection_not_found(connection_id),
            Self::Ended(reason) => auth_failed(reason),
            Self::NotRefreshed(reason) => {
                Trailer::error(StatusCode::Unavailable, codes::UPSTREAM_ERROR, reason)
            }
            Self::Http(error) => map_http_err(error),
            Self::Internal(trailer) => trailer,
        }
    }
}

impl From<Trailer> for SignedInError {
    fn from(trailer: Trailer) -> Self {
        Self::Internal(trailer)
    }
}

/// How a refresh ended without a new credential.
#[derive(Debug, Clone)]
enum NoRefresh {
    /// The connection was disconnected.
    NotFound,
    Ended(String),
    /// There is nothing to refresh with, or the service does not refresh for this client any more.
    /// The credential may still work.
    NotPossible,
    Unavailable(String),
    Internal(String),
}

impl From<NoRefresh> for SignedInError {
    fn from(failure: NoRefresh) -> Self {
        match failure {
            NoRefresh::NotFound => Self::NotFound,
            NoRefresh::Ended(reason) => Self::Ended(reason),
            NoRefresh::Unavailable(reason) => Self::NotRefreshed(reason),
            NoRefresh::NotPossible => Self::Internal(internal_err("no refresh is possible")),
            NoRefresh::Internal(message) => Self::Internal(internal_err(message)),
        }
    }
}

/// The gate of one connection.
#[derive(Default)]
struct Gate {
    /// Refreshes that ended, so that one who waited knows that the last one ended meanwhile.
    ended: AtomicU64,
    /// Held while a refresh runs.
    last: tokio::sync::Mutex<LastRefresh>,
}

#[derive(Default)]
struct LastRefresh {
    failure: Option<NoRefresh>,
    /// What it brought for a connection that was disconnected meanwhile, for `Disconnect` to revoke.
    unsaved: Option<StoredConnectionSecret>,
}

/// The gates of every connection that was refreshed or disconnected since the Runtime started.
#[derive(Clone, Default)]
pub(super) struct Gates(Arc<Mutex<HashMap<String, Arc<Gate>>>>);

impl Gates {
    fn of(&self, connection_id: &str) -> Arc<Gate> {
        let mut gates = self.0.lock_unpoisoned();
        Arc::clone(gates.entry(connection_id.to_owned()).or_default())
    }
}

impl Credential {
    fn has_run_out(&self, now_ms: i64) -> bool {
        self.secret.expires_at.is_some_and(|end| end <= now_ms)
    }

    fn runs_out_soon(&self, now_ms: i64) -> bool {
        self.has_run_out(now_ms.saturating_add(REFRESH_AHEAD_MS))
    }
}

impl ConnectorsServiceState {
    /// The stored credential. One that cannot be read ends the sign-in.
    async fn stored_credential(&self, connection_id: &str) -> Result<Credential, NoRefresh> {
        let id = connection_id.to_owned();
        let now_ms = self.clock.now().0;
        let stored = self
            .on_store(move |store| match store.credential(&id) {
                Ok(Some(credential)) => Ok(Ok(credential)),
                Ok(None) => Ok(Err(NoRefresh::NotFound)),
                Err(ConnectorStoreError::CorruptedCredential) => {
                    store.quarantine_unreadable_connections(now_ms)?;
                    Ok(Err(NoRefresh::Ended(UNREADABLE_CREDENTIAL.to_owned())))
                }
                Err(error) => Err(error),
            })
            .await;
        stored.unwrap_or_else(|trailer| Err(NoRefresh::Internal(trailer.message)))
    }

    /// Sends a request to the server of a connection with its token, refreshed when needed.
    pub(super) async fn signed_in<T, Sent>(
        &self,
        connection: &ConnectionView,
        send: impl Fn(Option<SecretString>) -> Sent,
    ) -> Result<T, SignedInError>
    where
        Sent: Future<Output = Result<T, ConnectorHttpError>>,
    {
        let id = connection.id.as_str();
        let mut credential = self.usable_credential(connection).await?;
        let mut refreshed = false;
        loop {
            match send(credential.secret.token().cloned()).await {
                Ok(answer) => return Ok(answer),
                Err(ConnectorHttpError::AuthFailed { status: 401, .. }) => {}
                Err(error) => return Err(SignedInError::Http(error)),
            }
            // A refresh may have ended this token while the request was on its way. The one it brought
            // is stored already, and refreshing again would end that one under somebody else.
            let stored = self.stored_credential(id).await?;
            if stored.revision != credential.revision {
                credential = stored;
                continue;
            }
            if !refreshed {
                match self.refresh_credential(connection, &credential).await {
                    Ok(new) => {
                        credential = new;
                        refreshed = true;
                        continue;
                    }
                    Err(NoRefresh::NotPossible) => {}
                    Err(failure) => return Err(failure.into()),
                }
            }
            let reason = self.end_sign_in(connection, &credential).await?;
            return Err(SignedInError::Ended(reason));
        }
    }

    /// The stored credential, refreshed first when it is about to run out.
    async fn usable_credential(
        &self,
        connection: &ConnectionView,
    ) -> Result<Credential, SignedInError> {
        let credential = self.stored_credential(&connection.id).await?;
        let now_ms = self.clock.now().0;
        if !credential.runs_out_soon(now_ms) {
            return Ok(credential);
        }
        match self.refresh_credential(connection, &credential).await {
            Ok(new) => Ok(new),
            // The service has the last word on a credential that Sigo cannot refresh.
            Err(NoRefresh::NotPossible) => Ok(credential),
            Err(NoRefresh::Unavailable(_)) if !credential.has_run_out(now_ms) => Ok(credential),
            Err(failure) => Err(failure.into()),
        }
    }

    /// Refreshes `used`, or returns what is stored when that is another credential by now. Everyone
    /// who asks while a refresh runs gets its result. It goes on when the caller is gone, because the
    /// service may have ended the old credential already.
    async fn refresh_credential(
        &self,
        connection: &ConnectionView,
        used: &Credential,
    ) -> Result<Credential, NoRefresh> {
        let gate = self.gates.of(&connection.id);
        let seen = gate.ended.load(Ordering::Acquire);
        let state = self.clone();
        let connection = connection.clone();
        let used = used.clone();
        let lease = self.activity.acquire_lease();
        self.tasks
            .spawn(async move {
                let _lease = lease;
                let mut last = gate.last.lock().await;
                let stored = state.stored_credential(&connection.id).await?;
                if stored.revision != used.revision {
                    return Ok(stored);
                }
                if gate.ended.load(Ordering::Acquire) != seen
                    && let Some(failure) = &last.failure
                {
                    return Err(failure.clone());
                }
                let result = state
                    .refresh_stored(&connection, stored, &mut last.unsaved)
                    .await;
                last.failure = result.as_ref().err().cloned();
                gate.ended.fetch_add(1, Ordering::Release);
                result
            })
            .await
            .unwrap_or_else(|error| Err(NoRefresh::Internal(error.to_string())))
    }

    /// Runs one refresh. The caller holds the gate.
    async fn refresh_stored(
        &self,
        connection: &ConnectionView,
        stored: Credential,
        unsaved: &mut Option<StoredConnectionSecret>,
    ) -> Result<Credential, NoRefresh> {
        let Credential { secret, revision } = stored;
        let (Some(session), Some(refresh_token)) = (secret.oauth, secret.refresh_token) else {
            return Err(NoRefresh::NotPossible);
        };
        let tokens = match refresh(&self.http, &session, &refresh_token).await {
            Ok(tokens) => tokens,
            Err(error) if error.is_sign_in_gone() => {
                let reason = sign_in_expired(&self.service_name(connection));
                self.record_end(&connection.id, &revision, &reason)
                    .await
                    .map_err(|trailer| NoRefresh::Internal(trailer.message))?;
                return Err(NoRefresh::Ended(reason));
            }
            Err(error) if error.is_unknown_client() => return Err(NoRefresh::NotPossible),
            Err(_) => {
                return Err(NoRefresh::Unavailable(format!(
                    "This computer could not renew the sign-in to {}. Nothing was changed. Try again in a moment.",
                    self.service_name(connection)
                )));
            }
        };
        let now_ms = self.clock.now().0;
        let renewed = StoredConnectionSecret {
            access_token: Some(tokens.access_token),
            // A server that sends no new one keeps taking the old one.
            refresh_token: Some(tokens.refresh_token.unwrap_or(refresh_token)),
            token_type: tokens.token_type,
            expires_at: tokens
                .expires_in_ms
                .map(|lasts| now_ms.saturating_add(lasts)),
            bearer_token: None,
            oauth: Some(session),
        };
        let id = connection.id.clone();
        let brought = renewed.clone();
        let saved = self
            .on_store(move |store| store.replace_credential(&id, &revision, renewed, tokens.scopes))
            .await
            .map_err(|trailer| NoRefresh::Internal(trailer.message))?;
        if let Some(credential) = saved {
            return Ok(credential);
        }
        // The owner signed in again meanwhile, or disconnected.
        let stored = self.stored_credential(&connection.id).await;
        if matches!(stored, Err(NoRefresh::NotFound)) {
            *unsaved = Some(brought);
        }
        stored
    }

    /// Ends the sign-in after the service refused `credential` for good, and says so.
    async fn end_sign_in(
        &self,
        connection: &ConnectionView,
        credential: &Credential,
    ) -> Result<String, Trailer> {
        let reason = sign_in_expired(&self.service_name(connection));
        self.record_end(&connection.id, &credential.revision, &reason)
            .await?;
        Ok(reason)
    }

    async fn record_end(
        &self,
        connection_id: &str,
        refused: &CredentialRevision,
        reason: &str,
    ) -> Result<(), Trailer> {
        let (id, refused, reason) = (connection_id.to_owned(), refused.clone(), reason.to_owned());
        let now_ms = self.clock.now().0;
        let ended = self
            .on_store(move |store| store.end_sign_in(&id, &refused, &reason, now_ms))
            .await?;
        if ended {
            self.notify_changed();
        }
        Ok(())
    }

    /// Deletes a connection from the computer, then asks its service to end the sign-in.
    pub async fn disconnect(
        &self,
        req: DisconnectConnectorRequest,
    ) -> Result<DisconnectConnectorResponse, Trailer> {
        let id = req.connection_id;
        if !is_valid_id(&id) {
            return Err(invalid_request("Invalid connectionId."));
        }
        let key = id.clone();
        let RemovedConnection {
            connection,
            secret,
            ended_grants,
        } = self
            .on_store(move |store| store.delete_connection(&key))
            .await?
            .ok_or_else(|| connection_not_found(&id))?;
        self.notify_changed();

        let state = self.clone();
        let lease = self.activity.acquire_lease();
        let revoked = connection.clone();
        let revocation = self.tasks.spawn(async move {
            let _lease = lease;
            state.revoke_sign_in(&revoked, secret).await
        });
        let manual_revocation = match tokio::time::timeout(REVOCATION_TIMEOUT, revocation).await {
            Ok(Ok(manual_revocation)) => manual_revocation,
            _ => Some(self.not_confirmed(&connection)),
        };
        Ok(DisconnectConnectorResponse {
            connection_id: id,
            ended_grants,
            manual_revocation,
        })
    }

    /// Asks the service to end a sign-in that was just deleted. Returns what the owner can do when it
    /// did not confirm.
    async fn revoke_sign_in(
        &self,
        connection: &ConnectionView,
        secret: Option<StoredConnectionSecret>,
    ) -> Option<ManualRevocation> {
        // A refresh that runs ends first: what it brings is what is left to revoke then.
        let gate = self.gates.of(&connection.id);
        let brought = gate.last.lock().await.unsaved.take();

        let service = self.service_name(connection);
        let Some(secret) = brought.or(secret) else {
            return Some(self.by_hand(
                connection,
                &format!(
                    "This computer could not read the sign-in, so {service} was not asked to end it. To end it there,"
                ),
            ));
        };
        let Some(session) = &secret.oauth else {
            // A pasted token is the owner's own, and it may be in use elsewhere.
            secret.token()?;
            return Some(ManualRevocation {
                message: format!(
                    "The token you pasted still works at {service}. To end it, delete it in the settings of {service}."
                ),
                url: None,
            });
        };
        let Some(endpoint) = session.revocation_endpoint.as_deref() else {
            return Some(self.by_hand(
                connection,
                &format!("Sigo cannot end the sign-in at {service}. To end it there,"),
            ));
        };
        // Ending the refresh token should end the access tokens too (RFC 7009), but a server may
        // leave them until they run out.
        let mut confirmed: Result<(), OAuthError> = Ok(());
        if let Some(token) = &secret.refresh_token {
            confirmed = revoke(&self.http, session, endpoint, "refresh_token", token).await;
        }
        if let Some(token) = &secret.access_token {
            let access = revoke(&self.http, session, endpoint, "access_token", token).await;
            if secret.refresh_token.is_none() {
                confirmed = access;
            }
        }
        confirmed.err().map(|_| self.not_confirmed(connection))
    }

    fn not_confirmed(&self, connection: &ConnectionView) -> ManualRevocation {
        let service = self.service_name(connection);
        self.by_hand(
            connection,
            &format!("{service} did not confirm that the sign-in ended. To be sure,"),
        )
    }

    /// Where the owner ends a sign-in without Sigo. `why` leads up to it.
    fn by_hand(&self, connection: &ConnectionView, why: &str) -> ManualRevocation {
        let page = (connection.kind == ConnectionKind::Catalog.as_str())
            .then(|| self.catalog_entry(&connection.connector_id)?.manage_url)
            .flatten();
        ManualRevocation {
            message: format!(
                "{why} remove Sigo in the settings of {}.",
                self.service_name(connection)
            ),
            url: page.map(ToOwned::to_owned),
        }
    }
}
