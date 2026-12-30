//! Signing in with a code that the owner enters on a page of the service, on any device (ADR-0110).
//! Clients ask how it goes; the service is asked at most as often as it allows.

use sigo_types::id::{BotId, ConnectionId};

use super::sign_in::{Service, begin_failed, cannot_sign_in, invalid_state, sign_in_failed_by};
use super::{
    CatalogEntry, Connected, ConnectorsError, ConnectorsServiceState, DeviceSignInState,
    PendingDeviceSignIn, SignInRequest, SignInTarget,
};
use crate::oauth::{
    DeviceAnswer, DeviceAuthorization, DeviceCode, OAuthError, generate_secret, request_device_code,
};

/// Time between two looks at what the owner chose on the page of the service.
const LOOK_INTERVAL_MS: i64 = 5000;

const CODE_EXPIRED: &str =
    "The code was not entered in time. Nothing was changed. Get a new code to try again.";

/// A code for the owner to enter.
pub(crate) struct DeviceSignInStart {
    /// Names the sign-in when a client asks how it goes.
    pub key: String,
    pub user_code: String,
    pub verification_url: String,
    pub expires_at: i64,
    pub retry_after_ms: i64,
}

pub(crate) enum DeviceSignInProgress {
    Waiting {
        retry_after_ms: i64,
    },
    Done {
        connected: Box<Connected>,
        /// Set while the owner has not chosen what Sigo may see, as far as the service says.
        choose_access_retry_after_ms: Option<i64>,
    },
}

impl ConnectorsServiceState {
    pub(crate) async fn start_device_sign_in(
        &self,
        request: SignInRequest,
    ) -> Result<DeviceSignInStart, ConnectorsError> {
        let request = self.prepare_sign_in(request).await?;
        let entry = self.require_catalog_entry(&request.connector_id)?;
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
            .map_err(|error| begin_failed(Service::Catalog(entry), error))?;

        let key = format!("device_{}", generate_secret()?);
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
        self.store
            .add_device_sign_in(&key, &pending, now_ms)
            .await?;
        Ok(DeviceSignInStart {
            key,
            user_code,
            verification_url,
            expires_at,
            retry_after_ms,
        })
    }

    pub(crate) async fn poll_device_sign_in(
        &self,
        key: String,
    ) -> Result<DeviceSignInProgress, ConnectorsError> {
        // One at a time: a code brings one token, and whoever asks second gets the saved answer.
        let _asking = self.device_sign_ins.lock().await;
        let mut pending = self.store.device_sign_in(&key).await?.ok_or_else(|| {
            invalid_state("This sign-in has ended. Get a new code to sign in again.")
        })?;
        let (mut authorization, next_ask_at) = match pending.state {
            DeviceSignInState::Done {
                ref connection_id,
                next_look_at,
            } => {
                let connection_id = connection_id.clone();
                let bot_id = pending.request.bot_id.clone();
                let next_look_at = match next_look_at {
                    Some(at) if at <= self.clock.now().0 => {
                        self.look_again(&key, pending, &connection_id).await?
                    }
                    not_yet => not_yet,
                };
                return self
                    .finished_device_sign_in(connection_id, bot_id, next_look_at)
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
            self.store.end_device_sign_in(&key).await?;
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
                let connected = match saved {
                    Ok(saved) => saved,
                    Err(error) => {
                        self.store.end_device_sign_in(&key).await?;
                        return Err(error);
                    }
                };
                let nothing_chosen = self
                    .has_no_installation(entry, &connected.connection.id)
                    .await;
                let next_look_at = (nothing_chosen == Some(true))
                    .then(|| self.clock.now().0.saturating_add(LOOK_INTERVAL_MS));
                pending.state = DeviceSignInState::Done {
                    connection_id: connected.connection.id.clone(),
                    next_look_at,
                };
                self.store.save_device_sign_in(&key, &pending).await?;
                return Ok(done(connected, next_look_at.map(|_| LOOK_INTERVAL_MS)));
            }
            Err(error) => {
                self.store.end_device_sign_in(&key).await?;
                return Err(refused(entry, error));
            }
        };
        pending.state = waiting_state(authorization, self.clock.now().0, retry_after_ms);
        self.store.save_device_sign_in(&key, &pending).await?;
        Ok(waiting(retry_after_ms))
    }

    /// Looks whether the owner has chosen what Sigo may see. Returns when to look next.
    async fn look_again(
        &self,
        key: &str,
        mut pending: PendingDeviceSignIn,
        connection_id: &ConnectionId,
    ) -> Result<Option<i64>, ConnectorsError> {
        let entry = self.require_catalog_entry(&pending.request.connector_id)?;
        let chosen = self.has_no_installation(entry, connection_id).await == Some(false);
        let next_look_at = (!chosen).then(|| self.clock.now().0.saturating_add(LOOK_INTERVAL_MS));
        pending.state = DeviceSignInState::Done {
            connection_id: connection_id.clone(),
            next_look_at,
        };
        self.store.save_device_sign_in(key, &pending).await?;
        Ok(next_look_at)
    }

    /// Whether Sigo's app is installed nowhere that the owner of the connection can reach. `None`
    /// when the service does not say.
    async fn has_no_installation(
        &self,
        entry: &CatalogEntry,
        connection_id: &ConnectionId,
    ) -> Option<bool> {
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
        connection_id: ConnectionId,
        bot_id: Option<BotId>,
        next_look_at: Option<i64>,
    ) -> Result<DeviceSignInProgress, ConnectorsError> {
        let connection = self.require_connection(&connection_id).await?;
        let grant = match bot_id {
            Some(bot_id) => self.store.get_grant(&bot_id, &connection_id).await?,
            None => None,
        };
        let look_after_ms = next_look_at.map(|at| at.saturating_sub(self.clock.now().0).max(0));
        Ok(done(Connected { connection, grant }, look_after_ms))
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

fn waiting(retry_after_ms: i64) -> DeviceSignInProgress {
    DeviceSignInProgress::Waiting { retry_after_ms }
}

fn done(connected: Connected, choose_access_retry_after_ms: Option<i64>) -> DeviceSignInProgress {
    DeviceSignInProgress::Done {
        connected: Box::new(connected),
        choose_access_retry_after_ms,
    }
}

/// Why the service ended a sign-in, with the next step.
fn refused(entry: &CatalogEntry, error: OAuthError) -> ConnectorsError {
    let message = match &error {
        OAuthError::Refused(code) if code == "expired_token" => return invalid_state(CODE_EXPIRED),
        OAuthError::Refused(code) if code == "access_denied" => {
            "The sign-in was cancelled. Nothing was changed. Try again when you are ready."
                .to_owned()
        }
        _ => format!(
            "{} did not finish the sign-in. {error} Nothing was changed. Try again.",
            entry.name
        ),
    };
    sign_in_failed_by(message, error)
}
