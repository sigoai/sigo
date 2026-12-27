//! Owns layouts attached to a window and the single layout stream for each Environment.

use crate::{
    EnvironmentLayoutTransport, LayoutClient, LayoutClientConfig, LayoutWatchHub, ShellCompletions,
    StageSize, ThemeMode,
};
use sigo_environment_client::{ConnectedCoreHandle, EnvironmentClient, WindowDemand};
use std::sync::{Arc, Mutex, MutexGuard};
use tokio::sync::{Mutex as AsyncMutex, OwnedMutexGuard, watch};
use tokio_util::sync::CancellationToken;

#[derive(Clone)]
pub struct ActiveLayout {
    pub handle: ConnectedCoreHandle,
    pub client: LayoutClient,
    cancel: CancellationToken,
}

pub struct LayoutSessions {
    demand: WindowDemand,
    hubs: Mutex<Vec<(EnvironmentClient, LayoutWatchHub)>>,
    active: watch::Sender<Option<ActiveLayout>>,
    theme: watch::Sender<ThemeMode>,
    stage: watch::Sender<StageSize>,
    completions: Mutex<ShellCompletions>,
    attach: AsyncMutex<()>,
    background: Arc<AsyncMutex<()>>,
}

impl LayoutSessions {
    #[must_use]
    pub fn new(demand: WindowDemand) -> Self {
        Self {
            demand,
            hubs: Mutex::default(),
            active: watch::Sender::new(None),
            theme: watch::Sender::new(ThemeMode::Dark),
            stage: watch::Sender::new(StageSize::new(1120.0, 740.0)),
            completions: Mutex::default(),
            attach: AsyncMutex::new(()),
            background: Arc::default(),
        }
    }

    #[must_use]
    pub fn active(&self) -> Option<ActiveLayout> {
        self.active.borrow().clone()
    }

    #[must_use]
    pub fn client(&self) -> Option<LayoutClient> {
        self.active
            .borrow()
            .as_ref()
            .map(|active| active.client.clone())
    }

    #[must_use]
    pub fn for_target(&self, handle: &ConnectedCoreHandle) -> Option<LayoutClient> {
        self.active
            .borrow()
            .as_ref()
            .filter(|active| {
                active.handle.core_id == handle.core_id
                    && active.handle.env.same_client(&handle.env)
            })
            .map(|active| active.client.clone())
    }

    pub fn activate(
        &self,
        handle: ConnectedCoreHandle,
        client: LayoutClient,
        cancel: CancellationToken,
    ) -> Option<ActiveLayout> {
        self.replace(Some(ActiveLayout {
            handle,
            client,
            cancel,
        }))
    }

    pub fn detach(&self) -> Option<ActiveLayout> {
        self.replace(None)
    }

    fn replace(&self, next: Option<ActiveLayout>) -> Option<ActiveLayout> {
        let previous = self.active.send_replace(next);
        if let Some(active) = &previous {
            active.cancel.cancel();
        }
        previous
    }

    pub async fn attach_guard(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.attach.lock().await
    }

    pub async fn background_edit(&self) -> OwnedMutexGuard<()> {
        Arc::clone(&self.background).lock_owned().await
    }

    #[must_use]
    pub fn theme(&self) -> ThemeMode {
        *self.theme.borrow()
    }

    pub fn set_theme(&self, theme: ThemeMode) {
        self.theme.send_replace(theme);
    }

    #[must_use]
    pub fn stage(&self) -> StageSize {
        *self.stage.borrow()
    }

    pub fn resize(&self, next: StageSize) -> bool {
        if !next.is_valid() {
            return false;
        }
        self.stage.send_if_modified(|stage| {
            if (stage.width - next.width).abs() < 0.5 && (stage.height - next.height).abs() < 0.5 {
                return false;
            }
            *stage = next;
            true
        })
    }

    pub fn completions(&self) -> MutexGuard<'_, ShellCompletions> {
        self.completions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn hubs(&self) -> MutexGuard<'_, Vec<(EnvironmentClient, LayoutWatchHub)>> {
        self.hubs
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn watch_hub(&self, env: &EnvironmentClient) -> Option<LayoutWatchHub> {
        let mut hubs = self.hubs();
        if !self.demand.is_open() {
            return None;
        }
        if let Some((_, hub)) = hubs.iter().find(|(owner, _)| owner.same_client(env)) {
            return Some(hub.clone());
        }
        let hub = LayoutWatchHub::start(
            Arc::new(EnvironmentLayoutTransport::new(env.clone())),
            LayoutClientConfig::default().watch_retry_delay,
        );
        hubs.push((env.clone(), hub.clone()));
        Some(hub)
    }

    pub async fn release_watch_hub(&self, env: &EnvironmentClient) {
        let released = {
            let mut hubs = self.hubs();
            hubs.iter()
                .position(|(owner, _)| owner.same_client(env))
                .map(|index| hubs.swap_remove(index).1)
        };
        if let Some(hub) = released {
            hub.shutdown().await;
        }
    }

    pub async fn release_watch_hubs(&self) {
        let released = std::mem::take(&mut *self.hubs());
        for (_, hub) in released {
            hub.shutdown().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stage_rejects_invalid_and_subpixel_updates() {
        let sessions = LayoutSessions::new(WindowDemand::new(true));
        let initial = sessions.stage();
        assert!(!sessions.resize(StageSize::new(0.0, initial.height)));
        assert!(!sessions.resize(StageSize::new(initial.width + 0.4, initial.height)));
        assert!(sessions.resize(StageSize::new(initial.width + 1.0, initial.height)));
        assert_eq!(sessions.stage().width, initial.width + 1.0);
    }
}
