//! Signing in with a code that the owner enters on a page of the service, on any device (ADR-0107).
//! Clients ask how it goes; the service is asked at most as often as it allows.

use super::sign_in::{Service, begin_failed, cannot_sign_in, invalid_state, sign_in_failed};
use super::{
    CatalogEntry, ConnectionGrant, ConnectionView, ConnectorDeviceSignInDone,
    ConnectorDeviceSignInWaiting, ConnectorsServiceState, DeviceSignInState, Outcome,
    PendingDeviceSignIn, PollConnectorDeviceSignInRequest, PollConnectorDeviceSignInResponse,
    SignInRequest, SignInTarget, StartConnectorDeviceSignInRequest,
    StartConnectorDeviceSignInResponse, Trailer, connection_not_found, internal_err,
};
use crate::oauth::{
    DeviceAnswer, DeviceAuthorization, DeviceCode, OAuthError, generate_secret, request_device_code,
};
use crate::service::connections::check_sign_in_request;

/// Time between two looks at what the owner chose on the page of the service.
const LOOK_INTERVAL_MS: i64 = 5000;

const CODE_EXPIRED: &str =
    "The code was not entered in time. Nothing was changed. Get a new code to try again.";

impl ConnectorsServiceState {
    pub async fn start_device_sign_in(
        &self,
        req: StartConnectorDeviceSignInRequest,
    ) -> Result<StartConnectorDeviceSignInResponse, Trailer> {
        let entry = self.require_catalog_entry(&req.connector_id)?;
        let request = SignInRequest {
            connector_id: req.connector_id,
            bot_id: req.bot_id,
            grant_level: req.grant_level,
            reconnect: req.reconnect_connection_id,
        };
        check_sign_in_request(&request)?;
        let service = entry
            .device_sign_in
            .as_ref()
            .ok_or_else(|| cannot_sign_in(Service::Catalog(entry)))?;
        if let Some(ref connection_id) = request.reconnect {
            self.require_connection_of(entry, connection_id).await?;
        }
        let DeviceCode {
            authorization,
            user_code,
            verification_url,
            lasts_ms,
        } = request_device_code(&self.http, service)
            .await
            .map_err(|error| begin_failed(Service::Catalog(entry), &error))?;

        let sign_in_id = format!("device_{}", generate_secret().map_err(internal_err)?);
        let now_ms = self.clock.now().0;
        let expires_at = now_ms.saturating_add(lasts_ms);
        let retry_after_ms = authorization.interval_ms;
        let pending = PendingDeviceSignIn {
            request,
            expires_at,
            state: DeviceSignInState::Waiting {
                next_ask_at: now_ms.saturating_add(retry_after_ms),
                authorization,
            },
        };
        let store = self.store.clone();
        let key = sign_in_id.clone();
        tokio::task::spawn_blocking(move || store.add_device_sign_in(&key, &pending, now_ms))
            .await
            .map_err(internal_err)?
            .map_err(internal_err)?;
        Ok(StartConnectorDeviceSignInResponse {
            sign_in_id,
            user_code,
            verification_url,
            expires_at,
            retry_after_ms,
        })
    }

    pub async fn poll_device_sign_in(
        &self,
        req: PollConnectorDeviceSignInRequest,
    ) -> Result<PollConnectorDeviceSignInResponse, Trailer> {
        // One at a time: a code brings one token, and whoever asks second gets the saved answer.
        let _asking = self.device_sign_ins.lock().await;
        let id = req.sign_in_id;
        let store = self.store.clone();
        let key = id.clone();
        let mut pending = tokio::task::spawn_blocking(move || store.device_sign_in(&key))
            .await
            .map_err(internal_err)?
            .map_err(internal_err)?
            .ok_or_else(|| {
                invalid_state("This sign-in has ended. Get a new code to sign in again.")
            })?;
        let (mut authorization, next_ask_at) = match pending.state {
            DeviceSignInState::Done {
                connection_id,
                next_look_at,
            } => {
                let next_look_at = self
                    .look_again(
                        &id,
                        (&pending.request, pending.expires_at),
                        &connection_id,
                        next_look_at,
                    )
                    .await?;
                return self
                    .finished_device_sign_in(connection_id, pending.request.bot_id, next_look_at)
                    .await;
            }
            DeviceSignInState::Waiting {
                authorization,
                next_ask_at,
            } => (authorization, next_ask_at),
        };
        let entry = self.require_catalog_entry(&pending.request.connector_id)?;
        let now_ms = self.clock.now().0;
        if now_ms >= pending.expires_at {
            self.end_device_sign_in(id).await?;
            return Err(invalid_state(CODE_EXPIRED));
        }
        if now_ms < next_ask_at {
            return Ok(waiting(next_ask_at.saturating_sub(now_ms)));
        }

        let retry_after_ms = match authorization.ask(&self.http).await {
            Ok(DeviceAnswer::Waiting) => authorization.interval_ms,
            // Nothing is known about the code. RFC 8628 wants a client to wait longer then.
            Err(OAuthError::Http(_)) => authorization.interval_ms.saturating_mul(2),
            Ok(DeviceAnswer::Allowed(tokens)) => {
                let target = SignInTarget::Catalog(pending.request.clone());
                let saved = self
                    .save_issued_tokens(
                        entry.name,
                        target,
                        authorization.session,
                        tokens,
                        Vec::new(),
                    )
                    .await;
                let (connection, grant) = match saved {
                    Ok(saved) => saved,
                    Err(error) => {
                        self.end_device_sign_in(id).await?;
                        return Err(error);
                    }
                };
                let nothing_chosen = self.has_no_installation(entry, &connection.id).await;
                let next_look_at = (nothing_chosen == Some(true))
                    .then(|| self.clock.now().0.saturating_add(LOOK_INTERVAL_MS));
                pending.state = DeviceSignInState::Done {
                    connection_id: connection.id.clone(),
                    next_look_at,
                };
                self.save_device_sign_in(id, pending).await?;
                return Ok(done(
                    connection,
                    grant,
                    next_look_at.map(|_| LOOK_INTERVAL_MS),
                ));
            }
            Err(error) => {
                self.end_device_sign_in(id).await?;
                return Err(refused(entry, &error));
            }
        };
        pending.state = waiting_state(authorization, self.clock.now().0, retry_after_ms);
        self.save_device_sign_in(id, pending).await?;
        Ok(waiting(retry_after_ms))
    }

    /// Looks whether the owner has chosen what Sigo may see, when it is time to. Returns when to
    /// look next.
    async fn look_again(
        &self,
        id: &str,
        (request, expires_at): (&SignInRequest, i64),
        connection_id: &str,
        next_look_at: Option<i64>,
    ) -> Result<Option<i64>, Trailer> {
        let now_ms = self.clock.now().0;
        if next_look_at.is_none_or(|at| now_ms < at) {
            return Ok(next_look_at);
        }
        let entry = self.require_catalog_entry(&request.connector_id)?;
        let chosen = self.has_no_installation(entry, connection_id).await == Some(false);
        let next_look_at = (!chosen).then(|| now_ms.saturating_add(LOOK_INTERVAL_MS));
        self.save_device_sign_in(
            id.to_owned(),
            PendingDeviceSignIn {
                request: request.clone(),
                expires_at,
                state: DeviceSignInState::Done {
                    connection_id: connection_id.to_owned(),
                    next_look_at,
                },
            },
        )
        .await?;
        Ok(next_look_at)
    }

    /// Whether Sigo's app is installed nowhere that the owner of the connection can reach. `None`
    /// when the service does not say.
    async fn has_no_installation(&self, entry: &CatalogEntry, connection_id: &str) -> Option<bool> {
        let url = &entry.device_sign_in.as_ref()?.installations_url;
        let connection = self.require_connection(connection_id).await.ok()?;
        let installations = self
            .signed_in(&connection, |token| async move {
                self.http.get_json_with_token(url, token.as_ref()).await
            })
            .await
            .ok()?;
        Some(installations.get("total_count")?.as_u64()? == 0)
    }

    async fn finished_device_sign_in(
        &self,
        connection_id: String,
        bot_id: Option<String>,
        next_look_at: Option<i64>,
    ) -> Result<PollConnectorDeviceSignInResponse, Trailer> {
        let store = self.store.clone();
        let id = connection_id.clone();
        let (connection, grants) = tokio::task::spawn_blocking(move || {
            let grants = match bot_id {
                Some(bot_id) => store.list_grants(Some(&bot_id))?,
                None => Vec::new(),
            };
            Ok::<_, sigo_store::StoreError>((store.get_connection(&id)?, grants))
        })
        .await
        .map_err(internal_err)?
        .map_err(internal_err)?;
        let connection = connection.ok_or_else(|| connection_not_found(&connection_id))?;
        let grant = grants
            .into_iter()
            .find(|grant| grant.connection_id == connection_id);
        let look_after_ms = next_look_at.map(|at| at.saturating_sub(self.clock.now().0).max(0));
        Ok(done(connection, grant, look_after_ms))
    }

    async fn save_device_sign_in(
        &self,
        id: String,
        pending: PendingDeviceSignIn,
    ) -> Result<(), Trailer> {
        let store = self.store.clone();
        tokio::task::spawn_blocking(move || store.save_device_sign_in(&id, &pending))
            .await
            .map_err(internal_err)?
            .map_err(internal_err)
    }

    async fn end_device_sign_in(&self, id: String) -> Result<(), Trailer> {
        let store = self.store.clone();
        tokio::task::spawn_blocking(move || store.end_device_sign_in(&id))
            .await
            .map_err(internal_err)?
            .map_err(internal_err)
    }
}

fn waiting_state(
    authorization: DeviceAuthorization,
    now_ms: i64,
    retry_after_ms: i64,
) -> DeviceSignInState {
    DeviceSignInState::Waiting {
        authorization,
        next_ask_at: now_ms.saturating_add(retry_after_ms),
    }
}

fn waiting(retry_after_ms: i64) -> PollConnectorDeviceSignInResponse {
    PollConnectorDeviceSignInResponse {
        outcome: Some(Outcome::Waiting(ConnectorDeviceSignInWaiting {
            retry_after_ms,
        })),
    }
}

fn done(
    connection: ConnectionView,
    grant: Option<ConnectionGrant>,
    choose_access_retry_after_ms: Option<i64>,
) -> PollConnectorDeviceSignInResponse {
    PollConnectorDeviceSignInResponse {
        outcome: Some(Outcome::Done(Box::new(ConnectorDeviceSignInDone {
            connection: Some(connection),
            grant,
            choose_access_retry_after_ms,
        }))),
    }
}

/// Why the service ended a sign-in, with the next step.
fn refused(entry: &CatalogEntry, error: &OAuthError) -> Trailer {
    match error {
        OAuthError::Refused(code) if code == "expired_token" => invalid_state(CODE_EXPIRED),
        OAuthError::Refused(code) if code == "access_denied" => sign_in_failed(
            "The sign-in was cancelled. Nothing was changed. Try again when you are ready."
                .to_owned(),
        ),
        _ => sign_in_failed(format!(
            "{} did not finish the sign-in. {error} Nothing was changed. Try again.",
            entry.name
        )),
    }
}
