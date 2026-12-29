//! Desktop Computer directory, navigation, terminal sessions and account trust.

use crate::AccountPlace;
use serde::Deserialize;
use sigo_environment_client::DesktopRelay;
use sigo_service_client::AccountIdentity;
use sigo_types::id::{CoreId, EnvironmentId, PaneId, SpaceId, TerminalId};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::watch as updates;
use tokio_util::{sync::CancellationToken, task::TaskTracker};

mod account;
mod directory;
mod navigation;
mod port;
mod session;
mod sign_out_trust;
mod snapshot;
mod terminal;
#[cfg(test)]
mod tests;
mod watch;

pub use port::{AccountChanges, AccountState, AccountView, ComputerPort};
use session::ComputerSessionEntry;
pub use sign_out_trust::SignOutTrust;
pub use snapshot::{
    ComputerActionsSnapshot, ComputerEntrySnapshot, ComputerInboxEntrySnapshot, ComputerListing,
    ComputerNavigationSnapshot, ComputerSpaceSnapshot, ComputerStatus, ComputerTarget,
    ComputersSnapshot, PendingApproval, TakePlaceOutcome, TakePlaceResult,
};
pub use terminal::NewTerminal;
pub use watch::{ComputerWatch, ComputerWatchPort, connected};

#[derive(Debug, thiserror::Error)]
pub enum ComputerError {
    #[error("{0}")]
    Workbench(String),
    #[error("{0}")]
    Account(String),
    #[error("{0}")]
    InvalidIntent(String),
    #[error("{0}")]
    PaneNotFound(String),
    #[error("{0}")]
    Notice(String),
    #[error(transparent)]
    Environment(#[from] sigo_environment_client::EnvironmentClientError),
    #[error(transparent)]
    Terminal(#[from] sigo_terminal_client::TerminalClientError),
    #[error(transparent)]
    Service(#[from] sigo_service_client::ServiceError),
}

const DEFAULT_OPEN_FRAME_WAIT_MS: u64 = 10_000;
const DEFAULT_IMAGE_PASTE_TIMEOUT: Duration = Duration::from_secs(20);

/// Request parameters for opening a terminal on any local or remote Computer.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenComputerTerminalRequest {
    pub environment_id: EnvironmentId,
    #[serde(default)]
    pub core_id: Option<CoreId>,
    #[serde(default)]
    pub space_id: Option<SpaceId>,
    #[serde(default)]
    pub terminal_id: Option<TerminalId>,
    #[serde(default)]
    pub pane_id: Option<PaneId>,
    #[serde(default)]
    pub cols: Option<u16>,
    #[serde(default)]
    pub rows: Option<u16>,
    /// The user turned to this terminal, so it takes control once it shows. Without it the pane
    /// stays `Observing` (`DP-033`).
    #[serde(default)]
    pub take_control: bool,
    /// Optional timeout waiting for the remote terminal's first frame before atomic switch (`DP-036`).
    #[serde(default)]
    pub wait_for_first_frame_ms: Option<u64>,
}

/// Outcome of opening a terminal on a Computer.
#[derive(Debug, Clone)]
pub struct OpenComputerTerminalResult {
    pub environment_id: EnvironmentId,
    pub core_id: CoreId,
    pub terminal_id: TerminalId,
    pub pane_id: PaneId,
    pub control_state: String,
    pub output_bytes: u64,
    pub snapshot: ComputersSnapshot,
}

#[derive(Debug, Clone)]
struct PendingRemoval {
    environment_id: EnvironmentId,
    name: String,
    generation: String,
}

#[derive(Default)]
struct ComputersState {
    shows_development: bool,
    listing: ComputerListing,
    account: Option<AccountIdentity>,
    quota: u64,
    opening: Option<Opening>,
    history: Vec<ComputerTarget>,
    history_index: usize,
    remove_confirm: Option<PendingRemoval>,
    computers: BTreeMap<EnvironmentId, ComputerSessionEntry>,
    place: AccountPlace,
}

struct Opening {
    environment_id: EnvironmentId,
    ticket: Arc<()>,
}

impl ComputersState {
    fn mark_signed_in(&mut self) {
        if self.listing == ComputerListing::SignedOut {
            self.listing = ComputerListing::AwaitingService;
        }
    }

    fn active(&self) -> Option<&ComputerTarget> {
        self.history.get(self.history_index)
    }
}

enum WindowState {
    Open(CancellationToken),
    Suspended,
}

struct ComputersInner {
    port: Arc<dyn ComputerPort>,
    credentials: Arc<DesktopRelay>,
    state: Mutex<ComputersState>,
    snapshot_tx: updates::Sender<ComputersSnapshot>,
    runtime_handle: tokio::runtime::Handle,
    watcher_tracker: TaskTracker,
    watcher_shutdown: CancellationToken,
    window: Mutex<WindowState>,
    /// Computers that a window beside the workbench uses, with how many use each.
    held: Mutex<BTreeMap<EnvironmentId, usize>>,
    /// Held from reading the Account's list until its answer is in `state`, and while the person
    /// takes the place of this Computer, so that a list read before that does not undo it.
    account_sync: tokio::sync::Mutex<()>,
}

/// Process-wide multi-computer session coordinator for `sigo-native` (`SIGO-1055`).
#[derive(Clone)]
pub struct ComputersManager {
    inner: Arc<ComputersInner>,
}

/// What happens to the Computers that a window beside the workbench uses.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HeldComputers {
    Keep,
    Release,
}

/// See [`ComputersManager::hold_while_windowless`].
pub struct ComputerHold {
    computers: ComputersManager,
    environment_id: EnvironmentId,
}

impl Drop for ComputerHold {
    fn drop(&mut self) {
        let inner = &self.computers.inner;
        let mut held = inner.held();
        if let Some(count) = held.get_mut(&self.environment_id) {
            *count -= 1;
            if *count > 0 {
                return;
            }
        }
        held.remove(&self.environment_id);
        if !matches!(*inner.window(), WindowState::Suspended) {
            return;
        }
        // The workbench window closed in the meantime, and this was the last use.
        let client = inner
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .computers
            .get_mut(&self.environment_id)
            .filter(|entry| !entry.origin.is_local())
            .and_then(|entry| entry.connection.take_client());
        drop(held);
        if let Some(client) = client {
            drop(inner.watcher_tracker.spawn_on(
                async move { client.shutdown().await },
                &inner.runtime_handle,
            ));
        }
    }
}

impl ComputersInner {
    fn window(&self) -> std::sync::MutexGuard<'_, WindowState> {
        self.window
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn held(&self) -> std::sync::MutexGuard<'_, BTreeMap<EnvironmentId, usize>> {
        self.held
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

impl ComputersManager {
    fn state(&self) -> std::sync::MutexGuard<'_, ComputersState> {
        self.inner
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    #[must_use]
    pub fn new(
        runtime_handle: tokio::runtime::Handle,
        shutdown: &CancellationToken,
        port: Arc<dyn ComputerPort>,
        credentials: Arc<DesktopRelay>,
        shows_development: bool,
    ) -> Self {
        let initial_state = ComputersState {
            shows_development,
            listing: if port.account().phase == AccountState::SignedIn {
                ComputerListing::AwaitingService
            } else {
                ComputerListing::SignedOut
            },
            ..ComputersState::default()
        };
        let (snapshot_tx, _) = updates::channel(initial_state.build_snapshot());
        Self {
            inner: Arc::new(ComputersInner {
                port,
                credentials,
                state: Mutex::new(initial_state),
                snapshot_tx,
                runtime_handle,
                watcher_tracker: TaskTracker::new(),
                watcher_shutdown: shutdown.child_token(),
                window: Mutex::new(WindowState::Open(shutdown.child_token())),
                held: Mutex::default(),
                account_sync: tokio::sync::Mutex::default(),
            }),
        }
    }

    #[must_use]
    pub fn sign_out_trust(&self) -> SignOutTrust {
        SignOutTrust {
            inner: Arc::downgrade(&self.inner),
        }
    }

    /// Returns the current immutable directory view.
    #[must_use]
    pub fn snapshot(&self) -> ComputersSnapshot {
        self.inner.snapshot_tx.borrow().clone()
    }

    #[must_use]
    pub fn subscribe(&self) -> updates::Receiver<ComputersSnapshot> {
        self.inner.snapshot_tx.subscribe()
    }
    fn publish_snapshot(&self) -> ComputersSnapshot {
        let state = self.state();
        let snap = state.build_snapshot();
        self.inner.snapshot_tx.send_if_modified(|published| {
            if *published == snap {
                return false;
            }
            published.clone_from(&snap);
            true
        });
        snap
    }
}
