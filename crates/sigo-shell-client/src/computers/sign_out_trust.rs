//! Explicit sign-out withdraws remote trust. Expiration only ends the active sessions.
use super::{ComputerError, ComputerListing, ComputersInner, ComputersManager, HeldComputers};
use sigo_environment_client::end_trust_on;
use sigo_service_client::{AccountEnvironment, ServiceClient, ServiceOrigin};
use sigo_types::{BoxFuture, id::EnvironmentId};
use std::sync::{Arc, Weak};
use std::time::Duration;
use tokio::{task::JoinSet, time::Instant};

/// Bound the combined wait, including the Account listing.
const END_TRUST_DEADLINE: Duration = Duration::from_secs(8);

pub struct SignOutTrust {
    pub(super) inner: Weak<ComputersInner>,
}

impl SignOutTrust {
    fn manager(&self) -> Option<ComputersManager> {
        self.inner.upgrade().map(|inner| ComputersManager { inner })
    }
}

impl SignOutTrust {
    pub fn end_trust(&self) -> BoxFuture<'_, Vec<String>> {
        Box::pin(async move {
            match self.manager() {
                Some(manager) => manager.end_trust_on_remotes().await,
                None => Vec::new(),
            }
        })
    }

    pub fn forget_device(&self) -> BoxFuture<'_, ()> {
        Box::pin(async move {
            if let Some(manager) = self.manager() {
                // A remote client that is still open would create the key again.
                manager.on_signed_out().await;
                manager.inner.credentials.clear_identity();
            }
        })
    }
}

impl ComputersManager {
    /// Returns the names of remote computers that may still list this Desktop.
    async fn end_trust_on_remotes(&self) -> Vec<String> {
        {
            let _sync = self.inner.account_sync.lock().await;
            self.state().listing = ComputerListing::Revoking;
        }
        if !self.inner.credentials.has_identity() {
            return Vec::new();
        }
        let (own_ids, known) = {
            let state = self.state();
            let own: Vec<EnvironmentId> = state
                .computers
                .values()
                .filter(|entry| entry.origin.is_local())
                .map(|entry| entry.environment_id.clone())
                .collect();
            let known: Vec<String> = state
                .computers
                .values()
                .filter(|entry| !entry.origin.is_local())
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
    ) -> Result<(Vec<AccountEnvironment>, ServiceOrigin), ComputerError> {
        let service = ServiceClient::new(self.inner.port.service_origin())?;
        let bearer = self.inner.port.session_bearer().await?;
        let listed = service.list_environments(bearer.expose_secret()).await?;
        let relay_origin = service
            .discover()
            .await?
            .relay_origin()
            .map_err(|err| ComputerError::Account(err.to_string()))?;
        Ok((listed.environments, relay_origin))
    }
}
