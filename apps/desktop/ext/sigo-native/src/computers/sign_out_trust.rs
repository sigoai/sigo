//! Ends this Desktop's trust on remote computers when the user signs out (ADR-0098).
//!
//! The device key belongs to remote computers only: this computer is reached over its local socket,
//! so its terminals keep working while signed out.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, PoisonError, Weak};
use std::time::Duration;

use sigo_account_client::{BoxFuture, DeviceTrustPort};
use sigo_environment_client::{
    BoxFuture as EnvBoxFuture, EnvironmentClient, EnvironmentClientError, RelayCredentialPort,
};
use sigo_service_client::environments::AccountEnvironment;
use sigo_service_client::signing::{DeviceKeyJwk, EnvironmentSigner};
use sigo_service_client::{ServiceClient, ServiceOrigin};
use sigo_types::secret::SecretString;
use tokio::task::JoinSet;
use tokio::time::Instant;

use super::{
    AccountRelayCredentials, ComputersInner, ComputersManager, HeldComputers, relay_target,
    remote_client_options,
};
use crate::state::ShellError;

/// Longest wait for all computers together; they are asked at the same time.
const END_TRUST_DEADLINE: Duration = Duration::from_secs(8);

pub(super) struct SignOutTrust {
    pub(super) inner: Weak<ComputersInner>,
}

impl SignOutTrust {
    fn manager(&self) -> Option<ComputersManager> {
        self.inner.upgrade().map(|inner| ComputersManager { inner })
    }
}

impl DeviceTrustPort for SignOutTrust {
    fn end_trust(&self) -> BoxFuture<'_, Vec<String>> {
        Box::pin(async move {
            match self.manager() {
                Some(manager) => manager.end_trust_on_remotes().await,
                None => Vec::new(),
            }
        })
    }

    fn forget_device(&self) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            if let Some(manager) = self.manager() {
                // A remote client that is still open would create the key again.
                manager.on_signed_out().await;
                manager.inner.credentials.clear_identity();
            }
        })
    }
}

/// Uses the device key but never enrolls it: signing out must not create trust.
struct EndTrustCredentials {
    account: Arc<AccountRelayCredentials>,
    untrusted: AtomicBool,
}

impl RelayCredentialPort for EndTrustCredentials {
    fn account_jwt(
        &self,
        force_refresh: bool,
    ) -> EnvBoxFuture<'_, Result<SecretString, EnvironmentClientError>> {
        self.account.account_jwt(force_refresh)
    }

    fn bootstrap_grant<'a>(
        &'a self,
        _environment_id: &'a str,
        _device_key: &'a DeviceKeyJwk,
    ) -> EnvBoxFuture<'a, Result<SecretString, EnvironmentClientError>> {
        self.untrusted.store(true, Ordering::Release);
        Box::pin(async { Err(EnvironmentClientError::DeviceRevoked) })
    }

    fn device_signer(&self) -> Result<Arc<EnvironmentSigner>, EnvironmentClientError> {
        self.account.device_signer()
    }

    fn device_label_name(&self) -> String {
        self.account.device_label_name()
    }
}

impl ComputersManager {
    /// Returns the names of remote computers that may still list this Desktop.
    async fn end_trust_on_remotes(&self) -> Vec<String> {
        if !self.inner.credentials.has_identity() {
            return Vec::new();
        }
        let (own_ids, known) = {
            let state = self
                .inner
                .state
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            let own: Vec<String> = state
                .computers
                .values()
                .filter(|entry| entry.is_self)
                .map(|entry| entry.environment_id.clone())
                .collect();
            let known: Vec<String> = state
                .computers
                .values()
                .filter(|entry| !entry.is_self)
                .map(|entry| entry.name.clone())
                .collect();
            (own, known)
        };
        // An open client would enroll this Desktop again as soon as its trust ends, so a Live Preview
        // window does not keep one either.
        self.release_remote_clients(HeldComputers::Release).await;

        let deadline = Instant::now() + END_TRUST_DEADLINE;
        let (environments, relay_origin) =
            match tokio::time::timeout_at(deadline, self.list_for_sign_out()).await {
                Ok(Ok(listed)) => listed,
                Ok(Err(err)) => {
                    tracing::warn!(error = %err, "could not list computers while signing out");
                    return known;
                }
                Err(_elapsed) => return known,
            };
        let mut unreached = Vec::new();
        let mut asked = JoinSet::new();
        for env in environments
            .into_iter()
            .filter(|env| !own_ids.contains(&env.id))
        {
            if !env.online {
                unreached.push(env.name);
                continue;
            }
            let credentials = Arc::clone(&self.inner.credentials);
            let relay_origin = relay_origin.clone();
            asked.spawn(async move {
                let ended = end_trust_on(&env, &relay_origin, credentials, deadline).await;
                (!ended).then_some(env.name)
            });
        }
        while let Some(result) = asked.join_next().await {
            unreached.extend(result.ok().flatten());
        }
        unreached.sort();
        unreached
    }

    async fn list_for_sign_out(
        &self,
    ) -> Result<(Vec<AccountEnvironment>, ServiceOrigin), ShellError> {
        let account_error =
            |err: sigo_service_client::ServiceError| ShellError::Account(err.to_string());
        let service =
            ServiceClient::new(self.inner.account.service_origin()).map_err(account_error)?;
        let bearer = self.inner.account.session_bearer().await?;
        let listed = service
            .list_environments(bearer.expose_secret())
            .await
            .map_err(account_error)?;
        let relay_origin = service
            .discover()
            .await
            .map_err(account_error)?
            .relay_origin()
            .map_err(|err| ShellError::Account(err.to_string()))?;
        Ok((listed.environments, relay_origin))
    }
}

/// Whether `env` no longer trusts this Desktop.
async fn end_trust_on(
    env: &AccountEnvironment,
    relay_origin: &ServiceOrigin,
    account: Arc<AccountRelayCredentials>,
    deadline: Instant,
) -> bool {
    let credentials = Arc::new(EndTrustCredentials {
        account,
        untrusted: AtomicBool::new(false),
    });
    let client = EnvironmentClient::start_relay(
        relay_target(env, relay_origin),
        Arc::<EndTrustCredentials>::clone(&credentials),
        remote_client_options(),
    );
    let ended = tokio::time::timeout_at(deadline, client.end_own_trust()).await;
    client.shutdown().await;
    match ended {
        Ok(Ok(())) => true,
        // It asked this Desktop to enroll, so it holds no trust to end.
        _ if credentials.untrusted.load(Ordering::Acquire) => true,
        Ok(Err(err)) => {
            tracing::warn!(environment_id = %env.id, error = %err, "computer was not told about the sign-out");
            false
        }
        Err(_elapsed) => false,
    }
}
