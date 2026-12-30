//! Account changes, window demand and the local Environment's place.

use super::{
    AccountState, ComputerError, ComputerHold, ComputerListing, ComputersManager,
    ComputersSnapshot, HeldComputers, TakePlaceOutcome, TakePlaceResult, WindowState,
};
use crate::{LinkAnswer, LocalLink, PlaceConflict, PlaceStep};
use sigo_environment_client::{EnvironmentClient, WindowDemandWatcher};
use sigo_service_client::{AccountEnvironments, EnvironmentLinkStatusRequest, ServiceClient};
use sigo_types::id::EnvironmentId;

impl ComputersManager {
    /// Releases remote Relay watchers/clients and pauses computer sync when the last window closes.
    pub async fn pause_window_work(&self) {
        let _sync = self.inner.account_sync.lock().await;
        let previous = std::mem::replace(&mut *self.inner.window(), WindowState::Suspended);
        let WindowState::Open(cancel) = previous else {
            return;
        };
        cancel.cancel();
        self.release_remote_clients(HeldComputers::Keep).await;
        self.publish_snapshot();
    }

    /// Closes the terminals and channels of every remote computer, and leaves this computer alone.
    pub(super) async fn release_remote_clients(&self, held_computers: HeldComputers) {
        let (sessions, clients) = {
            let held = self.inner.held();
            let mut state = self.state();
            let mut sessions = Vec::new();
            let mut clients = Vec::new();
            for entry in state.computers.values_mut() {
                if !entry.origin.is_local() {
                    if let Some(session) = entry.connection.take_terminals() {
                        sessions.push(session);
                    }
                    let keep = held_computers == HeldComputers::Keep
                        && held.contains_key(&entry.environment_id);
                    if !keep && let Some(client) = entry.connection.take_client() {
                        clients.push(client);
                    }
                }
            }
            state.prune_history();
            (sessions, clients)
        };
        for session in sessions {
            session.shutdown().await;
        }
        for client in clients {
            client.shutdown().await;
        }
    }

    /// Reconciles remote computers again after the workbench window reopens.
    pub async fn resume_window_work(&self) {
        {
            let mut window = self.inner.window();
            if !matches!(*window, WindowState::Suspended)
                || !self.inner.port.window_demand().is_open()
            {
                return;
            }
            *window = WindowState::Open(self.inner.watcher_shutdown.child_token());
        }
        // The clients that were held lost their watchers with the window.
        let kept: Vec<(EnvironmentId, EnvironmentClient)> = {
            let state = self.state();
            let remote = state
                .computers
                .values()
                .filter(|entry| !entry.origin.is_local());
            remote
                .filter_map(|entry| {
                    Some((entry.environment_id.clone(), entry.connection.client()?))
                })
                .collect()
        };
        for (environment_id, client) in kept {
            self.spawn_remote_watcher(environment_id, client);
        }
        if self.inner.port.account().phase == AccountState::SignedIn {
            let _ = self.refresh_computers().await;
        }
    }

    /// Keeps the connection to a Computer when the workbench window closes, until the hold is
    /// dropped.
    pub fn hold_while_windowless(&self, environment_id: &EnvironmentId) -> ComputerHold {
        let mut held = self.inner.held();
        *held.entry(environment_id.to_owned()).or_default() += 1;
        ComputerHold {
            computers: self.clone(),
            environment_id: environment_id.to_owned(),
        }
    }

    /// Starts the tracked account-sync background task:
    /// - Links the local Host daemon immediately on sign-in (`DP-037`, `DP-038`).
    /// - Lists the local Host as this computer once it connects, signed in or not.
    /// - Reconciles `My computers` and opens one Relay Secure channel per remote computer.
    /// - Tears down remote sessions once signed out. The device key stays: an expired session is not
    ///   a sign-out (ADR-0098), and an explicit one deletes the key through `DeviceTrustPort`.
    pub fn start_background(&self) {
        let manager = self.clone();
        let mut account_rx = self.inner.port.account_changes();
        let mut environment_rx = self.inner.port.subscribe_environment();
        // The local Host may have connected before this subscription.
        environment_rx.mark_changed();
        let mut superseded_rx = self.inner.port.subscribe_superseded();
        let shutdown = self.inner.watcher_shutdown.clone();
        drop(self.inner.watcher_tracker.spawn_on(async move {
            let initial = account_rx.current();
            let mut last_phase = initial.phase;
            let mut last_service_origin = initial.service_origin;
            if last_phase == AccountState::SignedIn {
                let _ = manager.on_signed_in().await;
            }
            loop {
                tokio::select! {
                    () = shutdown.cancelled() => break,
                    res = environment_rx.changed() => {
                        if res.is_err() {
                            break;
                        }
                        let connected = environment_rx.borrow_and_update().is_some();
                        // Signed in, a refresh opens Relay channels: not without a window.
                        if connected
                            && last_phase == AccountState::SignedIn
                            && manager.inner.port.window_demand().is_open()
                        {
                            let _ = manager.refresh_computers().await;
                        }
                        continue;
                    }
                    res = superseded_rx.changed() => {
                        if res.is_err() {
                            break;
                        }
                        // Reopening the window refreshes too.
                        if last_phase == AccountState::SignedIn
                            && manager.inner.port.window_demand().is_open()
                        {
                            let _ = manager.refresh_computers().await;
                        }
                        continue;
                    }
                    changed = account_rx.changed() => {
                        if !changed {
                            break;
                        }
                    }
                }
                let next = account_rx.current();
                if next.service_origin != last_service_origin {
                    last_service_origin = next.service_origin.clone();
                    manager.inner.credentials.invalidate_cache();
                }
                if next.phase == last_phase {
                    continue;
                }
                last_phase = next.phase;
                if next.phase == AccountState::SignedIn {
                    manager
                        .inner
                        .state
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .place
                        .begin_sign_in();
                    if manager.inner.port.window_demand().is_open() {
                        if let Err(err) = manager.on_signed_in().await {
                            tracing::debug!(error = %err, "post-sign-in computer sync deferred");
                        }
                    } else {
                        let mut state = manager
                            .inner
                            .state
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner);
                        state.mark_signed_in();
                    }
                } else if next.phase == AccountState::SignedOut {
                    manager.on_signed_out().await;
                }
            }
        }, &self.inner.runtime_handle));

        // Beside the task above, which can wait for the Service for a long time.
        let this_computer = self.clone();
        let this_shutdown = self.inner.watcher_shutdown.clone();
        let mut local = self.inner.port.subscribe_environment();
        local.mark_changed();
        drop(self.inner.watcher_tracker.spawn_on(
            async move {
                loop {
                    tokio::select! {
                        () = this_shutdown.cancelled() => break,
                        changed = local.changed() => if changed.is_err() { break },
                    }
                    if local.borrow_and_update().is_some() {
                        this_computer.list_this_computer().await;
                    }
                }
            },
            &self.inner.runtime_handle,
        ));

        let window_manager = self.clone();
        let window_shutdown = self.inner.watcher_shutdown.clone();
        let mut window_changes = WindowDemandWatcher::new(&self.inner.port.window_demand());
        drop(self.inner.watcher_tracker.spawn_on(
            async move {
                loop {
                    tokio::select! {
                        () = window_shutdown.cancelled() => break,
                        changed = window_changes.next_change() => match changed {
                            Some(true) => window_manager.resume_window_work().await,
                            Some(false) => window_manager.pause_window_work().await,
                            None => break,
                        }
                    }
                }
            },
            &self.inner.runtime_handle,
        ));
    }

    /// Links the local Host daemon (if reachable) and reconciles `My computers` from Service.
    async fn on_signed_in(&self) -> Result<ComputersSnapshot, ComputerError> {
        {
            let mut state = self.state();
            state.mark_signed_in();
        }
        self.refresh_computers().await
    }

    pub(super) async fn on_signed_out(&self) {
        let _sync = self.inner.account_sync.lock().await;
        let (sessions_to_close, clients_to_close) = {
            let mut state = self.state();
            state.listing = ComputerListing::SignedOut;
            state.quota = 0;
            state.place.sign_out();
            state.remove_confirm = None;
            state.opening = None;
            let mut sessions = Vec::new();
            let mut clients = Vec::new();
            let remote_ids: Vec<EnvironmentId> = state
                .computers
                .iter()
                .filter(|(_, entry)| !entry.origin.is_local())
                .map(|(id, _)| id.clone())
                .collect();
            for id in remote_ids {
                if let Some(mut entry) = state.computers.remove(&id) {
                    if let Some(session) = entry.connection.take_terminals() {
                        sessions.push(session);
                    }
                    if let Some(client) = entry.connection.take_client() {
                        clients.push(client);
                    }
                }
            }
            state.prune_history();
            (sessions, clients)
        };

        for session in sessions_to_close {
            session.shutdown().await;
        }
        for client in clients_to_close {
            client.shutdown().await;
        }
        self.publish_snapshot();
    }

    /// Links the local Host daemon to the signed-in Account via `CoreManagementService/LinkAccount`
    /// so external CLI Host daemons and dev-mode daemons connect to the Relay immediately
    /// (`DP-037`, `DP-038`).
    pub async fn link_local_daemon_if_available(&self) -> Result<bool, ComputerError> {
        let _sync = self.inner.account_sync.lock().await;
        Ok(self.link_local_daemon(None).await == LinkAnswer::Linked)
    }

    /// `replaces` is the generation of the link that the person agreed to replace.
    async fn link_local_daemon(&self, replaces: Option<&str>) -> LinkAnswer {
        let Ok(bearer) = self.inner.port.session_bearer().await else {
            return LinkAnswer::Failed;
        };
        let local_env = match self.inner.port.local_environment() {
            Some(env) => env,
            None => match self.inner.port.ensure_local_environment().await {
                Ok(env) => env,
                Err(_) => return LinkAnswer::Failed,
            },
        };
        let origin = self.inner.port.service_origin();
        match local_env
            .link_account(origin.as_str(), Some(bearer.expose_secret()), replaces)
            .await
        {
            Ok(result) => result.into(),
            Err(err) => {
                tracing::debug!(error = %err, "linking this computer failed");
                LinkAnswer::Failed
            }
        }
    }

    /// The local daemon's own view of its link on `service_origin`, or `None` when it does not
    /// answer.
    async fn local_link(&self, service_origin: &str) -> Option<LocalLink> {
        let local_env = match self.inner.port.local_environment() {
            Some(env) => env,
            None => self.inner.port.ensure_local_environment().await.ok()?,
        };
        let status = local_env.status().await.ok()?;
        Some(match status.link_state.as_str() {
            "linked" if status.service_origin == service_origin => LocalLink::Linked,
            "superseded" if status.service_origin == service_origin => LocalLink::Superseded,
            _ => LocalLink::Missing,
        })
    }

    /// Gives this Computer its place in the Account. `replaces` is the generation of the link that
    /// the person agreed to replace, or empty when the place was free.
    pub async fn take_account_place(&self, replaces: &str) -> TakePlaceResult {
        let answer = {
            let _sync = self.inner.account_sync.lock().await;
            let answer = self
                .link_local_daemon((!replaces.is_empty()).then_some(replaces))
                .await;
            let mut state = self.state();
            match &answer {
                LinkAnswer::Linked => state.place.settle(None),
                LinkAnswer::Occupied(other) => state.place.ask_about(other.clone()),
                LinkAnswer::Full | LinkAnswer::Failed => {}
            }
            answer
        };
        self.publish_snapshot();
        let refreshed = match self.refresh_computers().await {
            Ok(_) => true,
            Err(err) => {
                tracing::debug!(error = %err, "computers refresh deferred");
                false
            }
        };
        match answer {
            LinkAnswer::Linked => TakePlaceResult::new(TakePlaceOutcome::Done),
            LinkAnswer::Occupied(other) => TakePlaceResult::changed(other),
            LinkAnswer::Full => TakePlaceResult::new(TakePlaceOutcome::Full),
            // The Service may have made the link although its answer was lost.
            LinkAnswer::Failed if refreshed && self.snapshot().conflict.is_none() => {
                TakePlaceResult::new(TakePlaceOutcome::Done)
            }
            LinkAnswer::Failed => TakePlaceResult::new(TakePlaceOutcome::Failed),
        }
    }

    /// Finds out whether this Computer has its place in the Account, and links it when nobody has
    /// to be asked. Returns the list again when a link changed it.
    pub(super) async fn settle_place<F>(
        &self,
        listed: AccountEnvironments,
        local_env_id: &EnvironmentId,
        service_client: &ServiceClient,
        list: impl Fn() -> F,
    ) -> Result<AccountEnvironments, ComputerError>
    where
        F: Future<Output = Result<AccountEnvironments, ComputerError>>,
    {
        let service_origin = self.inner.port.service_origin();
        // Without an answer nobody knows whether this Computer was replaced, and linking it could
        // take its place back unasked.
        let Some(link) = self.local_link(service_origin.as_str()).await else {
            return Ok(listed);
        };
        let settle = |conflict| {
            self.state().place.settle(conflict);
        };
        let account_id = self.inner.port.account().account_id;
        let Some(account) = account_id.as_ref() else {
            return Ok(listed);
        };
        let is_listed = listed
            .environments
            .iter()
            .any(|env| &env.id == local_env_id);
        let (step, signing_in) = {
            let state = self.state();
            (
                state.place.next_step(link, is_listed, &listed.environments),
                state.place.is_signing_in(),
            )
        };
        let replaced = match step {
            PlaceStep::Listed => {
                settle(PlaceConflict::listed_twice(
                    &listed.environments,
                    local_env_id,
                ));
                return Ok(listed);
            }
            PlaceStep::Wait => return Ok(listed),
            PlaceStep::Link => false,
            PlaceStep::Replaced => true,
            PlaceStep::AskService => {
                let request = EnvironmentLinkStatusRequest {
                    environment_id: local_env_id.to_owned(),
                    account_id: account.clone(),
                    include_active: None,
                    public_key: None,
                };
                match service_client.environment_link_status(&request).await {
                    Ok(status) => status.superseded,
                    // Unknown, so the next refresh asks again instead of taking the place back.
                    Err(err) => {
                        tracing::debug!(error = %err, "the place of this computer is unknown");
                        return Ok(listed);
                    }
                }
            }
        };
        if replaced {
            let origin = self
                .inner
                .port
                .reported_origin(&service_origin, account)
                .await;
            if self.inner.port.service_origin() != service_origin
                || self.inner.port.account().account_id != account_id
            {
                return Ok(listed);
            }
            settle(Some(PlaceConflict::replaced(
                &listed.environments,
                origin.as_ref(),
            )));
            return Ok(listed);
        }
        match self.link_local_daemon(None).await {
            LinkAnswer::Linked => {
                let listed = list().await?;
                settle(PlaceConflict::listed_twice(
                    &listed.environments,
                    local_env_id,
                ));
                Ok(listed)
            }
            LinkAnswer::Occupied(other) => {
                settle(Some(PlaceConflict::NotInAccount {
                    other: Some(other),
                    // Signing in again on a computer that was replaced is no news.
                    replaced: link != LocalLink::Missing && !signing_in,
                }));
                Ok(listed)
            }
            // No answer about the place: what this app knew still holds.
            LinkAnswer::Full | LinkAnswer::Failed => Ok(listed),
        }
    }
}
