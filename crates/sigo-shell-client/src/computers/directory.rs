//! Reconcile a Service listing with the active local and Relay clients.

use super::WindowState;
use super::session::Connection;
use super::{
    AccountState, ComputerError, ComputerListing, ComputerSessionEntry, ComputerStatus,
    ComputersManager, ComputersSnapshot, ComputersState, HeldComputers, PendingRemoval,
};
use sigo_environment_client::{
    ComputerOrigin, EnvironmentClient, EnvironmentDevicesInfo, EnvironmentInbox, ReachableComputer,
    RelayAccessInfo, RemoteAccess, watch_relay,
};
use sigo_service_client::ServiceClient;
use sigo_types::id::{DeviceId, EnvironmentId};
use std::collections::BTreeMap;

impl ComputersManager {
    pub async fn refresh_computers(&self) -> Result<ComputersSnapshot, ComputerError> {
        let account = self.inner.port.account();
        let signed_in = account.phase == AccountState::SignedIn;
        let local_env = self.inner.port.local_environment();
        let local_catalog = if let Some(ref env) = local_env {
            env.get_catalog().await.ok()
        } else {
            None
        };
        let local_inbox = if let Some(ref env) = local_env {
            env.get_inbox().await.unwrap_or_default()
        } else {
            EnvironmentInbox::default()
        };
        let local_env_id = local_catalog
            .as_ref()
            .map(|c| c.environment_id.clone())
            .or_else(|| local_env.as_ref()?.snapshot().environment_id);

        let unlisted_local = |state: &mut ComputersState, id: &EnvironmentId| {
            let name = local_catalog
                .as_ref()
                .map(|c| c.name.as_str())
                .filter(|name| !name.is_empty())
                .unwrap_or("This computer");
            let entry = state.computers.entry(id.clone()).or_insert_with(|| {
                ComputerSessionEntry::new(id.clone(), name.to_owned(), ComputerOrigin::Local)
            });
            entry.origin = ComputerOrigin::Local;
            if !signed_in {
                name.clone_into(&mut entry.name);
                entry.access = RemoteAccess::Online;
            }
            if let Some(client) = &local_env {
                entry.connection.attach(client.clone());
            }
            if local_catalog.is_some() {
                entry.catalog.clone_from(&local_catalog);
            }
            entry.inbox.clone_from(&local_inbox);
        };

        if account != self.inner.port.account() {
            return Ok(self.snapshot());
        }
        if !signed_in {
            {
                let mut state = self.state();
                if state.listing == ComputerListing::Revoking {
                    return Ok(self.snapshot());
                }
                state.listing = ComputerListing::SignedOut;
                if let Some(id) = local_env_id.as_ref() {
                    unlisted_local(&mut state, id);
                }
            }
            return Ok(self.publish_snapshot());
        }

        let service_origin = self.inner.port.service_origin();
        let service_client = ServiceClient::new(service_origin)?;
        let bearer = self.inner.port.session_bearer().await?;
        let list = || async {
            Ok(service_client
                .list_environments(bearer.expose_secret())
                .await?)
        };
        let sync = self.inner.account_sync.lock().await;
        if account != self.inner.port.account()
            || matches!(*self.inner.window(), WindowState::Suspended)
            || self.state().listing == ComputerListing::Revoking
        {
            return Ok(self.snapshot());
        }
        let listed = match local_env_id.as_ref() {
            Some(id) => {
                self.settle_place(list().await?, id, &service_client, list)
                    .await?
            }
            None => list().await?,
        };
        let meta = service_client.discover().await?;
        let relay_origin = meta
            .relay_origin()
            .map_err(|err| ComputerError::Account(err.to_string()))?;

        if account != self.inner.port.account()
            || matches!(*self.inner.window(), WindowState::Suspended)
            || self.state().listing == ComputerListing::Revoking
        {
            return Ok(self.snapshot());
        }
        // Reconcile listed environments into state; spawn watchers for newly discovered remotes.
        let mut new_watchers: Vec<(EnvironmentId, EnvironmentClient)> = Vec::new();
        let mut removed_clients: Vec<Connection> = Vec::new();
        let mut connected_remotes: Vec<(EnvironmentId, EnvironmentClient)> = Vec::new();

        {
            let mut state = self.state();
            if state.listing == ComputerListing::Revoking {
                return Ok(self.snapshot());
            }
            state.listing = ComputerListing::Listed;
            state.account = account.identity();
            state.quota = listed.quota;

            let shows_development = state.shows_development;
            let listed_ids: Vec<EnvironmentId> =
                listed.environments.iter().map(|e| e.id.clone()).collect();
            let stale_remote_ids: Vec<EnvironmentId> = state
                .computers
                .iter()
                .filter(|(id, entry)| {
                    // One that turns out to be a development instance is listed again below,
                    // without its connection.
                    let disconnects = entry.connection.client().is_some()
                        && !shows_development
                        && listed
                            .environments
                            .iter()
                            .any(|env| env.id == **id && env.is_development());
                    !entry.origin.is_local() && (!listed_ids.contains(id) || disconnects)
                })
                .map(|(id, _)| id.clone())
                .collect();
            for stale_id in stale_remote_ids {
                if let Some(removed) = state.computers.remove(&stale_id) {
                    removed_clients.push(removed.connection);
                }
            }

            // Ensure local computer is present even if not yet linked on Service.
            if let Some(id) = local_env_id.as_ref().filter(|id| !listed_ids.contains(*id)) {
                unlisted_local(&mut state, id);
            }
            for env_info in &listed.environments {
                let is_self = local_env_id.as_ref() == Some(&env_info.id);
                let entry = state
                    .computers
                    .entry(env_info.id.clone())
                    .or_insert_with(|| {
                        ComputerSessionEntry::new(
                            env_info.id.clone(),
                            env_info.name.clone(),
                            if is_self {
                                ComputerOrigin::Local
                            } else {
                                ComputerOrigin::Remote
                            },
                        )
                    });
                entry.origin = if is_self {
                    ComputerOrigin::Local
                } else {
                    ComputerOrigin::Remote
                };
                entry.name.clone_from(&env_info.name);
                entry.development = env_info.is_development();
                entry.update_by.clone_from(&env_info.update_by);
                entry.service_online = env_info.online;
                entry.last_seen_at_ms =
                    crate::parse_last_seen_at_ms(env_info.last_seen_at.as_ref());
                entry.latency_ms = env_info.latency_ms;
                entry.generation = env_info.generation.clone().unwrap_or_default();
                if is_self {
                    entry.access = RemoteAccess::Online;
                    if let Some(client) = &local_env {
                        entry.connection.attach(client.clone());
                    }
                    if local_catalog.is_some() {
                        entry.catalog.clone_from(&local_catalog);
                    }
                    entry.inbox.clone_from(&local_inbox);
                    continue;
                }
                let connects = env_info.online && (shows_development || !entry.development);
                if let Some(client) = entry.connection.client() {
                    let snap = client.snapshot();
                    entry.observe(&snap);
                    if snap.connected {
                        connected_remotes.push((env_info.id.clone(), client));
                    } else if env_info.online && snap.relay_access != RelayAccessInfo::Revoked {
                        client.request_reconnect();
                    }
                } else if connects {
                    let client = self.inner.credentials.connect(env_info, &relay_origin);
                    entry.connection.attach(client.clone());
                    entry.access = RemoteAccess::Connecting;
                    new_watchers.push((env_info.id.clone(), client));
                } else {
                    entry.access = if env_info.online {
                        RemoteAccess::Online
                    } else {
                        RemoteAccess::Offline
                    };
                }
            }
        }

        self.state().prune_history();
        drop(sync);

        for connection in removed_clients {
            connection.shutdown().await;
        }

        for (env_id, client) in new_watchers {
            self.spawn_remote_watcher(env_id, client);
        }

        for (env_id, client) in connected_remotes {
            self.refresh_remote_metadata(&env_id, &client).await;
        }

        Ok(self.publish_snapshot())
    }

    pub(super) fn spawn_remote_watcher(&self, env_id: EnvironmentId, client: EnvironmentClient) {
        let manager = self.clone();
        let shutdown = self.inner.watcher_shutdown.clone();
        let window = {
            let guard = self.inner.window();
            let WindowState::Open(window) = &*guard else {
                return;
            };
            window.clone()
        };
        drop(self.inner.watcher_tracker.spawn_on(
            async move {
                watch_relay(&client, &shutdown, &window, |snapshot| {
                    let manager = manager.clone();
                    let env_id = env_id.clone();
                    let client = client.clone();
                    Box::pin(async move {
                        let became_connected = {
                            let mut state = manager.state();
                            let Some(entry) = state
                                .computers
                                .get_mut(&env_id)
                                .filter(|entry| entry.connection.matches(&client))
                            else {
                                return false;
                            };
                            let was_online = entry.access == RemoteAccess::Online;
                            entry.observe(&snapshot);
                            !was_online && snapshot.connected
                        };
                        manager.publish_snapshot();
                        if became_connected {
                            manager.refresh_remote_metadata(&env_id, &client).await;
                        }
                        true
                    })
                })
                .await;
            },
            &self.inner.runtime_handle,
        ));
    }

    pub(super) async fn refresh_remote_metadata(
        &self,
        env_id: &EnvironmentId,
        client: &EnvironmentClient,
    ) {
        let generation = client.snapshot().generation;
        let catalog_res = client.get_catalog().await;
        let inbox_res = client.get_inbox().await;
        {
            let mut state = self.state();
            if let Some(entry) = state
                .computers
                .get_mut(env_id)
                .filter(|entry| entry.connection.matches(client))
            {
                let snapshot = client.snapshot();
                entry.observe(&snapshot);
                // A reconnect or refusal can overtake a slow catalog or Inbox read.
                if snapshot.generation == generation && snapshot.connected {
                    match catalog_res {
                        Ok(catalog) if &catalog.environment_id == env_id => {
                            entry.catalog = Some(catalog);
                        }
                        Err(error) => {
                            tracing::debug!(%env_id, %error, "remote catalog refresh failed");
                        }
                        Ok(_) => {
                            tracing::warn!(%env_id, "remote catalog belongs to another Environment");
                            entry.access = RemoteAccess::Offline;
                            entry.catalog = None;
                            entry.inbox = EnvironmentInbox::default();
                        }
                    }
                    if entry.access == RemoteAccess::Online
                        && let Ok(inbox) = inbox_res
                    {
                        entry.inbox = inbox;
                    }
                }
            }
        }
        self.publish_snapshot();
    }

    /// Explicitly retries a refused or offline remote computer (`DP-032`).
    pub async fn retry_computer(
        &self,
        environment_id: &EnvironmentId,
    ) -> Result<ComputersSnapshot, ComputerError> {
        let client = {
            let state = self.state();
            state
                .computers
                .get(environment_id)
                .and_then(|entry| entry.connection.client())
        };
        let Some(client) = client else {
            return self.refresh_computers().await;
        };
        let _ = client.retry_connect().await;
        let snap = client.snapshot();
        {
            let mut state = self.state();
            if let Some(entry) = state
                .computers
                .get_mut(environment_id)
                .filter(|entry| entry.connection.matches(&client))
            {
                entry.observe(&snap);
            }
        }
        if snap.connected {
            self.refresh_remote_metadata(environment_id, &client).await;
        }
        Ok(self.publish_snapshot())
    }

    /// Polls a remote computer's catalog (used to observe live revocations or remote updates).
    pub async fn poll_computer(
        &self,
        environment_id: &EnvironmentId,
    ) -> Result<ComputersSnapshot, ComputerError> {
        let client = {
            let state = self.state();
            state
                .computers
                .get(environment_id)
                .and_then(|entry| entry.connection.client())
        };
        let Some(client) = client else {
            return Err(ComputerError::Workbench(format!(
                "computer not found: {environment_id}"
            )));
        };
        self.refresh_remote_metadata(environment_id, &client).await;
        Ok(self.snapshot())
    }

    /// Opens the confirmation dialog to remove an offline non-self computer from `My computers` (`DP-045`).
    pub fn request_remove_computer(
        &self,
        environment_id: &EnvironmentId,
    ) -> Result<ComputersSnapshot, ComputerError> {
        {
            let mut state = self.state();
            let entry = state.computers.get(environment_id).ok_or_else(|| {
                ComputerError::Workbench(format!("computer not found: {environment_id}"))
            })?;
            if entry.origin.is_local() || !entry.can_remove() {
                return Err(ComputerError::InvalidIntent(format!(
                    "computer {} cannot be removed while online or local",
                    entry.name
                )));
            }
            state.remove_confirm = Some(PendingRemoval {
                environment_id: entry.environment_id.clone(),
                name: entry.name.clone(),
                generation: entry.generation.clone(),
            });
        }
        Ok(self.publish_snapshot())
    }

    /// Cancels a pending offline computer removal dialog.
    pub fn cancel_remove_computer(&self) -> ComputersSnapshot {
        {
            let mut state = self.state();
            state.remove_confirm = None;
        }
        self.publish_snapshot()
    }

    /// Confirms removal of the pending offline computer via `DELETE /v1/account/environments/:id`
    /// guarded by `If-Match: "<generation>"` and only while it is offline (`DP-045`).
    pub async fn confirm_remove_computer(
        &self,
        environment_id: Option<&EnvironmentId>,
    ) -> Result<ComputersSnapshot, ComputerError> {
        let pending = {
            let mut state = self.state();
            let pending = state.remove_confirm.take().ok_or_else(|| {
                ComputerError::InvalidIntent("no pending computer removal confirmation".to_owned())
            })?;
            if let Some(expected) = environment_id
                && &pending.environment_id != expected
            {
                state.remove_confirm = Some(pending);
                return Err(ComputerError::InvalidIntent(
                    "remove confirmation target mismatch".to_owned(),
                ));
            }
            pending
        };

        let bearer = self.inner.port.session_bearer().await?;
        let service_client = ServiceClient::new(self.inner.port.service_origin())?;
        service_client
            .remove_offline_environment(
                bearer.expose_secret(),
                &pending.environment_id,
                &pending.generation,
            )
            .await?;

        self.refresh_computers().await
    }

    /// Lists devices and pending new-device approvals on a local or remote computer.
    pub async fn list_devices(
        &self,
        environment_id: &EnvironmentId,
    ) -> Result<EnvironmentDevicesInfo, ComputerError> {
        let client = self.require_writable_computer(environment_id)?;
        client
            .list_devices()
            .await
            .map_err(ComputerError::Environment)
    }

    /// Approves a pending device request on `environment_id`.
    pub async fn approve_device(
        &self,
        environment_id: &EnvironmentId,
        device_id: &DeviceId,
        expected_code: Option<&str>,
        expected_expires_at_ms: Option<i64>,
    ) -> Result<bool, ComputerError> {
        let client = self.require_writable_computer(environment_id)?;
        client
            .approve_device(device_id, expected_code, expected_expires_at_ms)
            .await
            .map_err(ComputerError::Environment)
    }

    /// Denies a pending device request on `environment_id`.
    pub async fn deny_device(
        &self,
        environment_id: &EnvironmentId,
        device_id: &DeviceId,
    ) -> Result<bool, ComputerError> {
        let client = self.require_writable_computer(environment_id)?;
        client
            .deny_device(device_id)
            .await
            .map_err(ComputerError::Environment)
    }

    /// Another Computer that a layout can open now. The error tells the user why it cannot be
    /// opened and what to do.
    pub async fn reachable_computer(
        &self,
        environment_id: &EnvironmentId,
    ) -> Result<ReachableComputer, ComputerError> {
        let listed = {
            let state = self.state();
            state
                .computers
                .get(environment_id)
                .map(|entry| (entry.name.clone(), entry.status(), entry.origin.is_local()))
        };
        let Some((name, status, own_computer)) = listed else {
            return Err(ComputerError::Notice(String::from(
                "This computer is no longer available. Check My computers, then try again.",
            )));
        };
        if !own_computer && status != ComputerStatus::Online {
            return Err(ComputerError::Notice(unreachable_computer(&name, status)));
        }
        let (env, own_computer) = self
            .resolve_environment_client(Some(environment_id))
            .await
            .map_err(|_| {
                ComputerError::Notice(unreachable_computer(&name, ComputerStatus::Offline))
            })?;
        Ok(ReachableComputer {
            env,
            origin: if own_computer {
                ComputerOrigin::Local
            } else {
                ComputerOrigin::Remote
            },
            name,
        })
    }

    /// The Computers of the account that the workbench shows, by Environment.
    #[must_use]
    pub fn listed_ids(&self) -> std::collections::BTreeSet<EnvironmentId> {
        let state = self.state();
        state
            .computers
            .iter()
            .filter(|(_, entry)| !entry.settings_only(state.shows_development))
            .map(|(id, _)| id.clone())
            .collect()
    }

    /// The clients of the other Computers while the window is open, by Environment.
    #[must_use]
    pub fn remote_clients(&self) -> BTreeMap<EnvironmentId, EnvironmentClient> {
        let state = self.state();
        state
            .computers
            .iter()
            .filter(|(_, entry)| !entry.origin.is_local())
            .filter_map(|(id, entry)| Some((id.clone(), entry.connection.client()?)))
            .collect()
    }

    /// Resolves the active `EnvironmentClient` for `environment_id` (local or remote Relay).
    /// Returns `(client, is_local)` so callers can enforce local-only policies (`OwnerAccessService`).
    pub async fn resolve_environment_client(
        &self,
        environment_id: Option<&EnvironmentId>,
    ) -> Result<(EnvironmentClient, bool), ComputerError> {
        let Some(requested) = environment_id else {
            let local = self.inner.port.ensure_local_environment().await?;
            return Ok((local, true));
        };

        let lookup = {
            let state = self.state();
            state.computers.get(requested).map(|entry| {
                (
                    entry.origin.is_local(),
                    entry.connection.client(),
                    entry.name.clone(),
                    entry.status().message(),
                )
            })
        };

        if let Some((is_self, client, name, status_message)) = lookup {
            if is_self {
                let local = self.inner.port.ensure_local_environment().await?;
                return Ok((local, true));
            }
            let client = client.ok_or_else(|| {
                ComputerError::Workbench(format!(
                    "computer {name} ({requested}) is not connected ({status_message})"
                ))
            })?;
            return Ok((client, false));
        }

        // Before `refresh_computers` finishes (or while signed out), still resolve the local Host
        // daemon whenever `requested` matches the local Environment ID.
        if let Ok(local) = self.inner.port.ensure_local_environment().await
            && let Ok(info) = local.get_local_environment().await
            && &info.id == requested
        {
            return Ok((local, true));
        }

        Err(ComputerError::Workbench(format!(
            "computer not found: {requested}"
        )))
    }

    #[must_use]
    pub fn is_this_computer(&self, environment_id: &EnvironmentId) -> bool {
        let local = self.inner.port.local_environment();
        local.is_some_and(|local| local.snapshot().environment_id.as_ref() == Some(environment_id))
    }

    /// The name that people gave a Computer.
    #[must_use]
    pub fn name(&self, environment_id: &EnvironmentId) -> Option<String> {
        let snapshot = self.inner.snapshot_tx.borrow();
        let mut computers = snapshot.computers.iter();
        computers
            .find(|computer| &computer.environment_id == environment_id)
            .map(|computer| computer.name.clone())
    }

    /// The live connection to exactly this Computer, for calls that no other Computer may receive.
    /// Never connects, and never falls back to this computer.
    pub fn connected_client(
        &self,
        environment_id: &EnvironmentId,
    ) -> Result<EnvironmentClient, ComputerError> {
        if let Some(local) = self.inner.port.local_environment() {
            let snapshot = local.snapshot();
            if snapshot.connected && snapshot.environment_id.as_ref() == Some(environment_id) {
                return Ok(local);
            }
        }
        self.require_writable_computer(environment_id)
    }

    pub(super) fn require_writable_computer(
        &self,
        environment_id: &EnvironmentId,
    ) -> Result<EnvironmentClient, ComputerError> {
        let state = self.state();
        let entry = state.computers.get(environment_id).ok_or_else(|| {
            ComputerError::Workbench(format!("computer not found: {environment_id}"))
        })?;
        if !entry.can_create() {
            return Err(ComputerError::InvalidIntent(format!(
                "computer {} is not ready ({})",
                entry.name,
                entry.status().message()
            )));
        }
        entry.connection.client().ok_or_else(|| {
            ComputerError::Workbench(format!("computer {environment_id} is not connected"))
        })
    }

    /// Adds a test Environment without an Account.
    pub fn add_remote_for_test(
        &self,
        environment_id: &EnvironmentId,
        status: ComputerStatus,
        client: Option<EnvironmentClient>,
    ) {
        let mut entry = ComputerSessionEntry::new(
            environment_id.clone(),
            environment_id.to_string(),
            ComputerOrigin::Remote,
        );
        entry.service_online = true;
        entry.access = match status {
            ComputerStatus::Online => RemoteAccess::Online,
            ComputerStatus::Offline => RemoteAccess::Offline,
            ComputerStatus::Connecting => RemoteAccess::Connecting,
            ComputerStatus::Refused => RemoteAccess::Refused,
            ComputerStatus::UpdateApp => RemoteAccess::UpdateApp,
            ComputerStatus::UpdateComputer => RemoteAccess::UpdateComputer,
            ComputerStatus::PendingApproval => RemoteAccess::PendingApproval {
                verification_code: String::new(),
                expires_at_ms: 0,
            },
        };
        if let Some(client) = client {
            entry.connection.attach(client);
        }
        self.state().computers.insert(environment_id.clone(), entry);
        self.publish_snapshot();
    }

    pub async fn shutdown_async(&self) {
        self.inner.watcher_shutdown.cancel();
        self.release_remote_clients(HeldComputers::Release).await;
        self.inner.watcher_tracker.close();
        self.inner.watcher_tracker.wait().await;
    }
}
fn unreachable_computer(name: &str, status: ComputerStatus) -> String {
    match status {
        ComputerStatus::PendingApproval => {
            format!("{name} has not approved this computer. Approve it on {name}, then try again.")
        }
        ComputerStatus::Refused => {
            format!("{name} refused access. Ask for access again in My computers, then try again.")
        }
        ComputerStatus::UpdateComputer => {
            format!("{name} needs an update. Update Sigo on {name}, then try again.")
        }
        ComputerStatus::UpdateApp => {
            format!("{name} has a newer Sigo. Update Sigo on this computer, then try again.")
        }
        ComputerStatus::Connecting => format!("{name} is still connecting. Try again in a moment."),
        ComputerStatus::Online | ComputerStatus::Offline => format!(
            "{} is offline. Check that it is on and connected, then try again.",
            if name.is_empty() {
                "This computer"
            } else {
                name
            }
        ),
    }
}
