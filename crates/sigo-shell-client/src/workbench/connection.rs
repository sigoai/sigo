//! Serial local connections retain a usable channel after an unsuccessful workbench open.

use super::{ActiveCatalog, Workbench, WorkbenchError};
use sigo_environment_client::{
    ComputerOrigin, ConnectedCoreHandle, CoreLocation, EnvironmentClient, EnvironmentClientError,
    EnvironmentClientOptions, TransportTarget,
};
use sigo_terminal_client::TerminalAddress;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio_util::sync::CancellationToken;

const LOCAL_CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

/// Service permission is independent of a retained channel. The binding itself has one phase.
pub(super) struct LocalState {
    pub(super) dir: PathBuf,
    allowed: bool,
    binding: Binding,
}

enum Binding {
    Idle,
    Connecting(CancellationToken),
    Retained(EnvironmentClient),
    Connected,
}

impl LocalState {
    pub(super) fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            allowed: false,
            binding: Binding::Idle,
        }
    }

    fn cancel(&self) {
        if let Binding::Connecting(token) = &self.binding {
            token.cancel();
        }
    }

    fn interrupted(&self, token: &CancellationToken) -> Result<(), WorkbenchError> {
        if !self.allowed {
            return Err(WorkbenchError::Offline);
        }
        if token.is_cancelled() {
            return Err(WorkbenchError::Cancelled);
        }
        Ok(())
    }
}

impl Workbench {
    pub fn allow_local_connection(&self, allowed: bool) {
        let mut local = self.local();
        local.allowed = allowed;
        if !allowed {
            local.cancel();
        }
    }

    #[cfg(test)]
    pub(super) fn retain_for_retry(&self, client: EnvironmentClient) {
        self.local().binding = Binding::Retained(client);
    }

    /// A native test fixture can seed an already started client.
    #[doc(hidden)]
    pub fn bind_environment(&self, client: EnvironmentClient) {
        let mut local = self.local();
        local.binding = Binding::Connected;
        self.inner.environment_tx.send_replace(Some(client));
    }

    pub async fn has_unopened_connection(&self) -> bool {
        let _guard = self.inner.connect_lock.lock().await;
        matches!(&self.local().binding, Binding::Retained(env) if env.snapshot().connected)
    }

    pub async fn ensure_local_environment(&self) -> Result<EnvironmentClient, WorkbenchError> {
        if let Some(env) = self.local_environment() {
            return Ok(env);
        }
        let _guard = self.inner.connect_lock.lock().await;
        if let Some(env) = self.local_environment() {
            return Ok(env);
        }
        self.open_local(None).await?;
        self.require_env()
    }

    pub async fn connect_local(&self, dir: Option<PathBuf>) -> Result<(), WorkbenchError> {
        self.local().cancel();
        let _guard = self.inner.connect_lock.lock().await;
        self.open_local(dir).await
    }

    async fn open_local(&self, dir: Option<PathBuf>) -> Result<(), WorkbenchError> {
        let cancel = CancellationToken::new();
        let (dir, previous) = {
            let mut local = self.local();
            local.interrupted(&cancel)?;
            if let Some(dir) = dir {
                local.dir = dir;
            }
            let previous =
                std::mem::replace(&mut local.binding, Binding::Connecting(cancel.clone()));
            (local.dir.clone(), previous)
        };
        let _ = self.interactions().bind_state_dir(&dir);
        if !self.front_is_elsewhere() {
            self.shutdown_session().await;
        }
        let current = self.inner.environment_tx.send_replace(None);
        let retained = match previous {
            Binding::Connected => {
                if let Some(env) = current {
                    env.shutdown().await;
                }
                None
            }
            Binding::Retained(env) => Some(env),
            Binding::Idle | Binding::Connecting(_) => None,
        };
        let result = self.start_and_attach(&dir, &cancel, retained).await;
        if result.is_err() {
            let mut local = self.local();
            if matches!(local.binding, Binding::Connecting(_)) {
                local.binding = Binding::Idle;
            }
        }
        result
    }

    async fn start_and_attach(
        &self,
        dir: &Path,
        cancel: &CancellationToken,
        retained: Option<EnvironmentClient>,
    ) -> Result<(), WorkbenchError> {
        let env = self.start_local_client(dir, cancel, retained).await?;
        let result = self.prepare_local(&env, cancel).await;
        let interrupted = self.local().interrupted(cancel);
        if let Err(error) = interrupted {
            if !self.front_is_elsewhere() {
                self.shutdown_session().await;
            }
            env.shutdown().await;
            return Err(error);
        }
        match result {
            Ok(target) => {
                self.bind_environment(env);
                if let Some((handle, catalog)) = target {
                    self.activate_layout_target(handle, Some(catalog));
                }
                Ok(())
            }
            Err(error) => {
                self.local().binding = Binding::Retained(env);
                Err(error)
            }
        }
    }

    async fn prepare_local(
        &self,
        env: &EnvironmentClient,
        cancel: &CancellationToken,
    ) -> Result<Option<(ConnectedCoreHandle, ActiveCatalog)>, WorkbenchError> {
        let catalog = tokio::select! {
            () = cancel.cancelled() => return Err(WorkbenchError::Cancelled),
            result = env.get_catalog() => result?,
        };
        let selected = self.connected_core();
        let target = match selected.as_ref().filter(|handle| {
            !handle.origin.is_local()
                || handle.location.is_machine() && handle.environment_id == catalog.environment_id
        }) {
            Some(handle) if !handle.origin.is_local() => return Ok(None),
            Some(handle) => catalog
                .targets
                .iter()
                .find(|target| target.id == handle.core_id),
            None => catalog
                .targets
                .iter()
                .find(|target| target.status == "ready")
                .or_else(|| catalog.targets.first()),
        };
        let Some(target) = target else {
            return Ok(None);
        };
        let active = ActiveCatalog::from_target(catalog.environment_id.clone(), target);
        let fallback = if target
            .spaces
            .first()
            .and_then(|space| space.tabs.first())
            .is_some_and(|tab| !tab.panes.is_empty())
        {
            None
        } else {
            active.fallback().map(|terminal_id| TerminalAddress {
                environment_id: catalog.environment_id.clone(),
                core_id: target.id.clone(),
                terminal_id,
            })
        };
        self.prepare_local_session(env, cancel, fallback).await?;
        self.local().interrupted(cancel)?;
        Ok(Some((
            ConnectedCoreHandle {
                env: env.clone(),
                environment_id: catalog.environment_id,
                origin: ComputerOrigin::Local,
                computer_name: catalog.name,
                core_id: target.id.clone(),
                location: CoreLocation::from(target),
                state_dir: self.state_dir(),
                epoch: self.next_epoch(),
            },
            active,
        )))
    }

    async fn start_local_client(
        &self,
        dir: &Path,
        cancel: &CancellationToken,
        retained: Option<EnvironmentClient>,
    ) -> Result<EnvironmentClient, WorkbenchError> {
        let here = TransportTarget::Local {
            state_dir: dir.to_path_buf(),
        };
        let env = match retained {
            Some(env) if *env.target() == here => env,
            other => {
                if let Some(env) = other {
                    env.shutdown().await;
                }
                EnvironmentClient::start_local(
                    dir.to_path_buf(),
                    EnvironmentClientOptions::default(),
                )
            }
        };
        let Err(error) = env
            .wait_connected_with_cancel(LOCAL_CONNECT_TIMEOUT, cancel.clone())
            .await
        else {
            return Ok(env);
        };
        env.shutdown().await;
        match error {
            EnvironmentClientError::Closed => {
                self.local().interrupted(cancel)?;
                Err(WorkbenchError::Cancelled)
            }
            other => Err(other.into()),
        }
    }

    pub async fn disconnect_local(&self) {
        self.allow_local_connection(false);
        let _guard = self.inner.connect_lock.lock().await;
        if !self.front_is_elsewhere() {
            self.shutdown_session().await;
            self.release_front();
        }
        self.shutdown_local().await;
    }

    pub async fn shutdown(&self) {
        self.allow_local_connection(false);
        let _guard = self.inner.connect_lock.lock().await;
        self.interactions().shutdown();
        self.shutdown_session().await;
        self.release_front();
        self.shutdown_local().await;
    }

    async fn shutdown_local(&self) {
        let binding = std::mem::replace(&mut self.local().binding, Binding::Idle);
        let active = self.inner.environment_tx.send_replace(None);
        let client = match binding {
            Binding::Connected => active,
            Binding::Retained(client) => Some(client),
            Binding::Idle | Binding::Connecting(_) => None,
        };
        if let Some(client) = client {
            client.shutdown().await;
        }
    }
}
