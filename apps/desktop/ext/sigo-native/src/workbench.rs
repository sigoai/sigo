//! Safe workbench composition controller bridging `sigo-environment-client`,
//! `sigo-terminal-client`, `ShellRuntime`, and `ShellStore` (ADR-0087).
//!
//! Zero `unsafe` code and zero `sigo-protocol` types appear here.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Child;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

#[cfg(feature = "automation")]
use serde_json::{Value, json};
use sigo_environment_client::{
    ChannelError, CreateTerminalSpec, DaemonDiagnostics, DaemonStatus, EnvironmentCatalog,
    EnvironmentClient, EnvironmentClientError, EnvironmentClientOptions, FilesTarget, HelloInfo,
    LayoutEditOutcome, SocketEndpoint, TerminalStreamPriority, default_local_state_dir,
    resolve_local_socket_endpoint,
};
use sigo_host_core::{
    ServiceState, daemon_registration, has_service_definition, query_service_status,
    restart_service, start_service,
};
use sigo_terminal_client::{
    GridSize, HistoryBoundary, KeyAction, KeyInput, KeyMods, KeyboardAccessMode, LinkTarget,
    TerminalAddress, TerminalPane, TerminalPaneConfig, TerminalSession, keys,
};

#[cfg(target_os = "macos")]
use crate::appkit::pane::viewport::PaneViewport;
use crate::bundled_runtime::{BundledRuntime, RuntimeSource, VerifiedRuntime};
use crate::numeric::saturating_u16;
use crate::runtime::ShellRuntime;
use crate::state::{
    PaneGridSnapshot, PaneMetricsSnapshot, PaneSummarySnapshot, ShellError, ShellIntent,
    ShellSnapshot, ShellStore,
};
use crate::terminal_interactions::{
    DropOutcome, LinkActivationOutcome, PasteOutcome, TerminalInteractionController,
};
use crate::window::{WindowDemand, WindowDemandWatcher, WindowForeground, WindowWorkLease};

const MANAGED_DAEMON_BOOT_TIMEOUT: Duration = Duration::from_secs(15);

/// Where the line with the cursor is, in points from the top of the pane.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct CursorLine {
    pub(crate) top: u32,
    pub(crate) bottom: u32,
}

/// Per-pane GPU render & thread telemetry updated by `appkit::pane::render_thread`.
#[derive(Debug, Default)]
pub struct PaneRenderMetrics {
    /// Total frames presented to the pane's `CAMetalLayer`.
    pub render_count: AtomicU64,
    /// Render threads running for this `pane_id`: 0 once joined, and 2 for a moment while a view
    /// that was replaced waits to be freed.
    live_render_threads: AtomicU32,
    /// Most recent frame end-to-end present latency in microseconds.
    pub last_present_us: AtomicU32,
    /// Number of times `sigo.pane` attached to this `pane_id`.
    pub mount_count: AtomicU64,
    /// Number of times a dedicated render thread spawned for this `pane_id`.
    pub render_thread_spawn_count: AtomicU64,
    /// `None` until the first frame.
    cursor_line: watch::Sender<Option<CursorLine>>,
    /// `None` until the render thread measured the surface.
    #[cfg(target_os = "macos")]
    viewport: Mutex<Option<PaneViewport>>,
}

#[cfg(target_os = "macos")]
impl PaneRenderMetrics {
    /// Records one completed frame presentation.
    pub fn record_present(&self, elapsed_us: u32) {
        self.render_count.fetch_add(1, Ordering::Relaxed);
        self.last_present_us.store(elapsed_us, Ordering::Relaxed);
    }

    /// Records the line of the cursor in the frame that is drawn now.
    pub(crate) fn record_cursor_line(&self, line: CursorLine) {
        self.cursor_line.send_if_modified(|current| {
            let changed = *current != Some(line);
            *current = Some(line);
            changed
        });
    }

    pub(crate) fn record_viewport(&self, viewport: PaneViewport) {
        *self
            .viewport
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(viewport);
    }

    pub(crate) fn viewport(&self) -> Option<PaneViewport> {
        *self
            .viewport
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Records one render thread that exited.
    pub fn record_thread_exit(&self) {
        self.live_render_threads.fetch_sub(1, Ordering::AcqRel);
    }

    /// Records one `sigo.pane` component attachment for this `pane_id`.
    pub fn record_mount(&self) {
        self.mount_count.fetch_add(1, Ordering::AcqRel);
    }

    /// Records one render thread that started for this `pane_id`.
    pub fn record_thread_spawn(&self) {
        self.live_render_threads.fetch_add(1, Ordering::AcqRel);
        self.render_thread_spawn_count
            .fetch_add(1, Ordering::AcqRel);
    }
}

impl PaneRenderMetrics {
    pub(crate) fn subscribe_cursor_line(&self) -> watch::Receiver<Option<CursorLine>> {
        self.cursor_line.subscribe()
    }

    /// Whether a render thread is running for this `pane_id`.
    #[must_use]
    pub fn render_thread_alive(&self) -> bool {
        self.live_render_threads.load(Ordering::Acquire) > 0
    }
}

struct ManagedDaemon {
    child: Child,
    state_dir: PathBuf,
    replacement_pid: Option<u64>,
}

impl ManagedDaemon {
    fn pid(&self) -> u64 {
        self.replacement_pid
            .unwrap_or_else(|| u64::from(self.child.id()))
    }

    fn stop(&mut self) {
        if let Some(rep_pid) = self.replacement_pid.take()
            && let Ok(pid_u32) = u32::try_from(rep_pid)
            && sigo_platform::process::is_process_alive(pid_u32)
        {
            let _ = sigo_platform::process::signal_process(
                pid_u32,
                sigo_platform::process::Signal::Terminate,
            );
            let deadline = Instant::now() + Duration::from_secs(3);
            while Instant::now() < deadline && sigo_platform::process::is_process_alive(pid_u32) {
                std::thread::sleep(Duration::from_millis(25));
            }
            if sigo_platform::process::is_process_alive(pid_u32) {
                let _ = sigo_platform::process::signal_process(
                    pid_u32,
                    sigo_platform::process::Signal::Kill,
                );
            }
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for ManagedDaemon {
    fn drop(&mut self) {
        self.stop();
    }
}

struct MountPaneArgs {
    pane_id: String,
    requested_terminal: Option<String>,
    layout_core_id: Option<String>,
    /// Measured grid, or `None` until the pane's render thread measures its viewport. The pane
    /// mounts with the first one, and mounting is passive (ADR-0095).
    grid: Option<GridSize>,
    visible: bool,
    focused: bool,
}

pub(crate) struct ActiveCatalog {
    environment_id: String,
    core_id: String,
    /// `(terminal_id, display_name, state_label, is_live)` tuples from the active core catalog.
    terminals: Vec<(String, String, String, bool)>,
}

impl ActiveCatalog {
    fn from_target(
        environment_id: String,
        target: &sigo_environment_client::CatalogTargetInfo,
    ) -> Self {
        Self {
            environment_id,
            core_id: target.id.clone(),
            terminals: target
                .terminals
                .iter()
                .map(|terminal| {
                    (
                        terminal.terminal_id.clone(),
                        terminal.name.clone(),
                        terminal.state.clone(),
                        terminal.state == "live",
                    )
                })
                .collect(),
        }
    }
}

/// The target in front: one core of this Computer, of a Remote machine, or of another Computer.
#[derive(Clone)]
pub struct ConnectedCoreHandle {
    pub env: EnvironmentClient,
    pub environment_id: String,
    /// Whether `env` is this Computer and not another one of the account.
    pub own_computer: bool,
    /// Name of the Computer, for messages.
    pub computer_name: String,
    pub core_id: String,
    /// Name of a Remote machine; empty for a core on the Computer itself.
    pub core_name: String,
    pub state_dir: PathBuf,
    pub machine_target: bool,
    /// Monotonic connection epoch; increments whenever a new TerminalSession is installed.
    pub epoch: u64,
}

/// A Computer whose cores can be opened now.
pub(crate) struct ReachableComputer {
    pub(crate) env: EnvironmentClient,
    pub(crate) own_computer: bool,
    /// Name for messages; empty for this Computer while it has none.
    pub(crate) name: String,
}

type FilePeekListener = Arc<dyn Fn(&crate::terminal_interactions::FilePeekState) + Send + Sync>;

/// Terminal streams of the Computer in front.
#[derive(Clone)]
struct FrontSession {
    env: EnvironmentClient,
    terminals: TerminalSession,
}

struct WorkbenchInner {
    store: ShellStore,
    state_dir: RwLock<PathBuf>,
    environment: RwLock<Option<EnvironmentClient>>,
    session: RwLock<Option<FrontSession>>,
    catalog: RwLock<Option<ActiveCatalog>>,
    pane_order: RwLock<Vec<String>>,
    render_metrics: RwLock<BTreeMap<String, Arc<PaneRenderMetrics>>>,
    bundled_runtime: BundledRuntime,
    managed_daemon: Mutex<Option<ManagedDaemon>>,
    local_connect: tokio::sync::Mutex<Option<PathBuf>>,
    local_online: AtomicBool,
    local_protocol_mismatch: RwLock<Option<(bool, Option<String>)>>,
    connect_cancel: Mutex<CancellationToken>,
    environment_tx: watch::Sender<Option<EnvironmentClient>>,
    connected_core_tx: watch::Sender<Option<ConnectedCoreHandle>>,
    /// The local daemon says that another Sigo took its place in the Account.
    superseded_tx: watch::Sender<bool>,
    connection_epoch: AtomicU64,
    viewer_fit_locked: AtomicBool,
    interactions: TerminalInteractionController,
    file_peek_listener: RwLock<Option<FilePeekListener>>,
    window_demand: WindowDemand,
    window_foreground: WindowForeground,
    stream_work_lock: tokio::sync::Mutex<()>,
    session_lock: tokio::sync::Mutex<()>,
    stream_work_lease: Mutex<Option<WindowWorkLease>>,
    streams_suspended: AtomicBool,
    pending_fallback_terminal: Mutex<Option<String>>,
}

/// Process-wide workbench controller coordinating local environment access and mounted panes.
#[derive(Clone)]
pub struct WorkbenchManager {
    inner: Arc<WorkbenchInner>,
}

impl WorkbenchManager {
    pub(crate) fn store(&self) -> &ShellStore {
        &self.inner.store
    }

    /// Creates a new workbench controller bound to `store`.
    #[must_use]
    pub fn new(store: ShellStore) -> Self {
        Self::with_runtime(store, BundledRuntime::from_build())
    }

    pub(crate) fn with_runtime(store: ShellStore, bundled_runtime: BundledRuntime) -> Self {
        let (connected_core_tx, _) = watch::channel(None);
        let (environment_tx, _) = watch::channel(None);
        let initial_dir = default_local_state_dir();
        let interactions = TerminalInteractionController::new(Some(&initial_dir));
        let initial_window_open = !crate::login_item::detect_started_hidden();
        let wb = Self {
            inner: Arc::new(WorkbenchInner {
                store,
                state_dir: RwLock::new(initial_dir),
                environment: RwLock::new(None),
                session: RwLock::new(None),
                catalog: RwLock::new(None),
                pane_order: RwLock::new(Vec::new()),
                render_metrics: RwLock::new(BTreeMap::new()),
                bundled_runtime,
                managed_daemon: Mutex::new(None),
                local_connect: tokio::sync::Mutex::new(None),
                local_online: AtomicBool::new(true),
                local_protocol_mismatch: RwLock::new(None),
                connect_cancel: Mutex::new(CancellationToken::new()),
                environment_tx,
                connected_core_tx,
                superseded_tx: watch::channel(false).0,
                connection_epoch: AtomicU64::new(0),
                viewer_fit_locked: AtomicBool::new(false),
                interactions,
                file_peek_listener: RwLock::new(None),
                window_demand: WindowDemand::new(initial_window_open),
                window_foreground: WindowForeground::new(),
                stream_work_lock: tokio::sync::Mutex::new(()),
                session_lock: tokio::sync::Mutex::new(()),
                stream_work_lease: Mutex::new(None),
                streams_suspended: AtomicBool::new(false),
                pending_fallback_terminal: Mutex::new(None),
            }),
        };
        let settings = wb.inner.interactions.settings();
        let _ = wb.inner.store.seed_initial_workbench(|snap| {
            snap.terminal_font_family = settings.font_family;
            snap.terminal_font_size_px =
                saturating_u16(settings.font_size_px.round().clamp(10.0, 20.0));
            snap.terminal_option_as_alt = settings.option_as_alt;
            snap.terminal_color_scheme = settings.color_scheme;
            snap.terminal_copy_on_select = settings.copy_on_select;
            snap.secure_keyboard_entry_manual = settings.secure_keyboard_entry_manual;
        });
        wb
    }

    /// The bundled `sigo` runtime. Every process Desktop starts from it goes through this handle.
    pub(crate) fn bundled_runtime(&self) -> &BundledRuntime {
        &self.inner.bundled_runtime
    }

    /// Returns the terminal interaction controller (clipboard, settings, File Peek, Secure Input).
    #[must_use]
    pub fn interactions(&self) -> &TerminalInteractionController {
        &self.inner.interactions
    }

    /// Returns the shared workbench window demand owner (`ADR-0093`, `SIGO-1146`).
    #[must_use]
    pub fn window_demand(&self) -> WindowDemand {
        self.inner.window_demand.clone()
    }

    /// Returns whether the workbench window is in front of the user (SIGO-1202).
    #[must_use]
    pub fn window_foreground(&self) -> WindowForeground {
        self.inner.window_foreground.clone()
    }

    fn acquire_terminal_stream_lease(&self) {
        let lease = self.inner.window_demand.work("workbench.terminal-streams");
        let mut guard = self
            .inner
            .stream_work_lease
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *guard = Some(lease);
        self.inner.streams_suspended.store(false, Ordering::Release);
    }

    fn release_terminal_stream_lease(&self) {
        let mut guard = self
            .inner
            .stream_work_lease
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *guard = None;
    }

    fn front_session(&self) -> Option<FrontSession> {
        self.inner
            .session
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    fn terminal_session(&self) -> Option<TerminalSession> {
        self.front_session().map(|session| session.terminals)
    }

    fn take_session(&self) -> Option<TerminalSession> {
        self.inner
            .session
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take()
            .map(|session| session.terminals)
    }

    /// Whether the target in front is on another Computer, so this one can stop and start without
    /// touching the panes.
    fn front_is_elsewhere(&self) -> bool {
        self.connected_core()
            .is_some_and(|handle| !handle.own_computer)
    }

    /// The Computer whose terminals are in front.
    fn front_environment(&self) -> Result<EnvironmentClient, ShellError> {
        match self.connected_core().filter(|handle| !handle.own_computer) {
            Some(handle) => Ok(handle.env),
            None => self.require_env(),
        }
    }

    /// The terminal session on `env`. A session on another Computer ends first, with its panes.
    async fn ensure_session_for_env(
        &self,
        env: &EnvironmentClient,
    ) -> Result<TerminalSession, ShellError> {
        // Held until the new session runs, so two callers never open one each (ADR-0082).
        let _binding = self.inner.session_lock.lock().await;
        if let Some(existing) = self.front_session()
            && existing.env.same_client(env)
        {
            return Ok(existing.terminals);
        }
        if !self.inner.window_demand.is_open() {
            return Err(ShellError::Workbench(String::from(
                "workbench window is closed",
            )));
        }
        let created = TerminalSession::connect(env)
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        let previous = self
            .inner
            .session
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .replace(FrontSession {
                env: env.clone(),
                terminals: created.clone(),
            });
        if let Some(previous) = previous {
            self.inner
                .pane_order
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .clear();
            previous.terminals.shutdown().await;
        }
        self.acquire_terminal_stream_lease();
        Ok(created)
    }

    /// Releases window-only terminal streams and render-linked state when the last window closes,
    /// keeping mounted pane VT state and resume cursors for a prompt reopen (`ADR-0093`).
    pub async fn pause_window_work(&self) {
        let _guard = self.inner.stream_work_lock.lock().await;
        self.inner.streams_suspended.store(true, Ordering::Release);
        self.release_terminal_stream_lease();
        let session = self.terminal_session();
        if let Some(session) = session {
            session.close_streams();
        }
    }

    /// Resumes window-only terminal streams after reopen using the preserved resume cursors.
    pub async fn resume_window_work(&self) -> Result<(), ShellError> {
        if !self.inner.window_demand.is_open() {
            return Ok(());
        }
        let _guard = self.inner.stream_work_lock.lock().await;
        if !self.inner.window_demand.is_open() {
            return Ok(());
        }
        if self.inner.streams_suspended.load(Ordering::Acquire) {
            // Clients of other Computers end with the window. Their target attaches again on a new
            // client, which starts its own session.
            if self.front_is_elsewhere() {
                self.inner.streams_suspended.store(false, Ordering::Release);
                return Ok(());
            }
            if self.active_environment().is_none() {
                return Ok(());
            }
            if let Some(session) = self.terminal_session() {
                session
                    .recover()
                    .await
                    .map_err(|err| ShellError::Workbench(err.to_string()))?;
                self.acquire_terminal_stream_lease();
            }
        }
        let pending = self
            .inner
            .pending_fallback_terminal
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        if let Some(terminal_id) = pending {
            let panes_empty = self
                .inner
                .pane_order
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .is_empty();
            if panes_empty {
                let _ = self
                    .mount_pane_async(MountPaneArgs {
                        pane_id: String::from("pane-0"),
                        requested_terminal: Some(terminal_id),
                        layout_core_id: None,
                        grid: None,
                        visible: true,
                        focused: true,
                    })
                    .await;
            }
        }
        Ok(())
    }

    fn start_window_work_watcher(&self, runtime: &ShellRuntime) {
        let manager = self.clone();
        let mut window_changes = WindowDemandWatcher::new(&self.inner.window_demand);
        let shutdown = runtime.shutdown_token();
        runtime.spawn_tracked(async move {
            loop {
                tokio::select! {
                    () = shutdown.cancelled() => break,
                    changed = window_changes.next_change() => match changed {
                        Some(true) => {
                            if let Err(err) = manager.resume_window_work().await {
                                tracing::debug!(error = %err, "terminal streams resume deferred");
                            }
                        }
                        Some(false) => manager.pause_window_work().await,
                        None => break,
                    }
                }
            }
        });
    }

    /// Pastes clipboard contents into `pane` and refreshes the shell snapshot.
    pub fn paste_into_pane(&self, pane: &TerminalPane) -> Result<PasteOutcome, ShellError> {
        #[cfg(target_os = "macos")]
        if crate::layout_handles()
            .is_ok_and(|(_, layout)| layout.blocks_pending_pane_input(pane.pane_id()))
        {
            return Err(ShellError::Workbench(String::from(
                "Wait for the focused terminal before pasting.",
            )));
        }
        let outcome = self.inner.interactions.paste_into_pane(pane)?;
        let _ = self.sync_store_snapshot();
        Ok(outcome)
    }

    /// Pastes `text` into `pane` and refreshes the shell snapshot. An error means nothing was sent.
    pub fn paste_text_into_pane(&self, pane: &TerminalPane, text: &str) -> Result<(), ShellError> {
        #[cfg(target_os = "macos")]
        let waiting = crate::layout_handles()
            .is_ok_and(|(_, layout)| layout.blocks_pending_pane_input(pane.pane_id()));
        #[cfg(not(target_os = "macos"))]
        let waiting = false;
        if waiting || pane.paste_text(text) == 0 {
            return Err(ShellError::Workbench(String::from(
                "Wait for the focused terminal before inserting text.",
            )));
        }
        let _ = self.sync_store_snapshot();
        Ok(())
    }

    /// Handles dropped/pasted local files onto `pane` and refreshes the shell snapshot.
    pub fn drop_files_onto_pane(
        &self,
        pane: &TerminalPane,
        paths: &[PathBuf],
    ) -> Result<DropOutcome, ShellError> {
        #[cfg(target_os = "macos")]
        if crate::layout_handles()
            .is_ok_and(|(_, layout)| layout.blocks_pending_pane_input(pane.pane_id()))
        {
            return Err(ShellError::Workbench(String::from(
                "Wait for the focused terminal before dropping files.",
            )));
        }
        let outcome = self.inner.interactions.handle_file_drop(pane, paths)?;
        let _ = self.sync_store_snapshot();
        Ok(outcome)
    }

    /// Registers a listener invoked whenever terminal link activation opens or closes FilePeek.
    pub fn set_file_peek_listener(&self, listener: FilePeekListener) {
        if let Ok(mut guard) = self.inner.file_peek_listener.write() {
            *guard = Some(listener);
        }
    }

    fn notify_file_peek_listener(&self) {
        let listener = self
            .inner
            .file_peek_listener
            .read()
            .ok()
            .and_then(|guard| guard.clone());
        if let Some(cb) = listener {
            let state = self.inner.interactions.file_peek();
            cb(&state);
        }
    }

    /// Activates a detected link on `pane` (opens validated `http`/`https` URL or File Peek).
    pub fn activate_pane_link(
        &self,
        pane: &TerminalPane,
        target: LinkTarget,
    ) -> Result<LinkActivationOutcome, ShellError> {
        let outcome = self
            .inner
            .interactions
            .activate_link(pane, target, &self.inner.store)?;
        if outcome.kind == "filePeek" {
            self.notify_file_peek_listener();
        }
        let _ = self.sync_store_snapshot();
        Ok(outcome)
    }

    /// Applies terminal font family and/or size across every mounted pane immediately (`NT-08`, `DP-080`).
    pub fn set_terminal_font(
        &self,
        family: Option<String>,
        size_px: Option<f32>,
    ) -> Result<ShellSnapshot, ShellError> {
        let font = self.inner.interactions.set_font(family, size_px);
        if let Some(session) = self.terminal_session() {
            session.set_font_all(&font);
        }
        self.sync_store_snapshot()
    }

    /// Steps terminal font size across every mounted pane (`+1` zoom in, `-1` zoom out, `0` reset).
    pub fn step_terminal_font_size(&self, direction: i8) -> Result<ShellSnapshot, ShellError> {
        let font = self.inner.interactions.step_font_size(direction);
        if let Some(session) = self.terminal_session() {
            session.set_font_all(&font);
        }
        self.sync_store_snapshot()
    }

    /// Updates macOS Option-as-Alt mode across every mounted pane (`DP-102`).
    pub fn set_terminal_option_as_alt(&self, raw_mode: &str) -> Result<ShellSnapshot, ShellError> {
        let mode = self.inner.interactions.set_option_as_alt(raw_mode);
        if let Some(session) = self.terminal_session() {
            session.set_option_as_alt_all(mode);
        }
        self.sync_store_snapshot()
    }

    /// Syncs the shell snapshot (alias used by native AppKit callbacks).
    pub fn sync_snapshot(&self) -> Result<ShellSnapshot, ShellError> {
        self.sync_store_snapshot()
    }

    /// Sets whether an active `Observing` viewer split drag is locking PTY dimensions (`DP-073`).
    pub fn set_viewer_fit_locked(&self, locked: bool) {
        self.inner
            .viewer_fit_locked
            .store(locked, Ordering::Release);
    }

    /// Returns whether a divider preview currently owns the terminal viewport.
    #[must_use]
    pub fn is_viewer_fit_locked(&self) -> bool {
        #[cfg(target_os = "macos")]
        if crate::appkit::divider::is_drag_active() {
            return true;
        }
        self.inner.viewer_fit_locked.load(Ordering::Acquire)
    }

    /// Subscribes to local Environment + active core connection events (consumed by `LayoutController`).
    #[must_use]
    pub fn subscribe_connected_core(&self) -> watch::Receiver<Option<ConnectedCoreHandle>> {
        self.inner.connected_core_tx.subscribe()
    }

    /// Subscribes to active Environment bindings (initial connect, replacement, or offline teardown).
    #[must_use]
    pub fn subscribe_environment(&self) -> watch::Receiver<Option<EnvironmentClient>> {
        self.inner.environment_tx.subscribe()
    }

    /// Changes when another Sigo takes the place of this Computer in the Account, or it gets it back.
    pub(crate) fn subscribe_superseded(&self) -> watch::Receiver<bool> {
        self.inner.superseded_tx.subscribe()
    }

    pub(crate) fn observe_superseded(&self, superseded: bool) {
        self.inner
            .superseded_tx
            .send_if_modified(|known| std::mem::replace(known, superseded) != superseded);
    }

    /// Returns the currently connected Environment + core handle, if any.
    #[must_use]
    pub fn connected_core(&self) -> Option<ConnectedCoreHandle> {
        self.inner.connected_core_tx.borrow().clone()
    }

    /// Environment and core of the current layout scene, for Files requests started by the window.
    pub fn files_target(&self) -> Result<FilesTarget, EnvironmentClientError> {
        let handle = self
            .connected_core()
            .ok_or(EnvironmentClientError::Channel(ChannelError::NotConnected))?;
        FilesTarget::parse(&handle.environment_id, &handle.core_id)
    }

    /// Whether `core_id` is known to run on this Mac and not on a Remote machine reached from it.
    #[must_use]
    pub fn is_local_core(&self, core_id: &str) -> bool {
        self.connected_core().is_some_and(|handle| {
            handle.own_computer && !handle.machine_target && handle.core_id == core_id
        })
    }

    /// Installs a connected Environment and selected core without a Host daemon.
    #[cfg(test)]
    pub(crate) fn connect_core_for_test(
        &self,
        env: EnvironmentClient,
        core_id: &str,
        machine_target: bool,
    ) {
        *self
            .inner
            .environment
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(env.clone());
        self.inner
            .connected_core_tx
            .send_replace(Some(ConnectedCoreHandle {
                environment_id: env.snapshot().environment_id,
                own_computer: true,
                computer_name: String::from("Test computer"),
                env,
                core_id: core_id.to_owned(),
                core_name: if machine_target {
                    String::from("box")
                } else {
                    String::new()
                },
                state_dir: self.state_dir(),
                machine_target,
                epoch: 1,
            }));
    }

    /// Finds a core of `env` that a layout can open now: `core_id`, or its own core when `None`.
    pub(crate) async fn layout_target(
        &self,
        ReachableComputer {
            env,
            own_computer,
            name,
        }: ReachableComputer,
        core_id: Option<&str>,
    ) -> Result<(ConnectedCoreHandle, ActiveCatalog), ShellError> {
        let catalog = env
            .get_catalog()
            .await
            .map_err(|_| ShellError::Notice(computer_offline(&name)))?;
        let target = catalog
            .targets
            .iter()
            .find(|target| match core_id {
                Some(core_id) => target.id == core_id,
                None => !target.is_remote_machine() && target.status == "ready",
            })
            .filter(|target| target.status == "ready")
            .ok_or_else(|| ShellError::Notice(target_offline(&catalog, core_id)))?;
        let epoch = self
            .inner
            .connection_epoch
            .fetch_add(1, Ordering::AcqRel)
            .saturating_add(1);
        Ok((
            ConnectedCoreHandle {
                env,
                environment_id: catalog.environment_id.clone(),
                own_computer,
                computer_name: catalog.name.clone(),
                core_id: target.id.clone(),
                core_name: target.name.clone(),
                state_dir: self.state_dir(),
                machine_target: target.is_remote_machine(),
                epoch,
            },
            ActiveCatalog::from_target(catalog.environment_id.clone(), target),
        ))
    }

    pub(crate) fn activate_layout_target(
        &self,
        handle: ConnectedCoreHandle,
        catalog: ActiveCatalog,
    ) {
        *self
            .inner
            .catalog
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(catalog);
        self.inner.connected_core_tx.send_replace(Some(handle));
    }

    /// Leaves the target in front without another one, until this Computer connects.
    pub(crate) fn release_front(&self) {
        self.inner.connected_core_tx.send_replace(None);
    }

    /// Returns cached `(terminal_id, display_name, state_label, is_live)` entries for the active core.
    #[must_use]
    pub fn catalog_terminals(&self) -> Vec<(String, String, String, bool)> {
        self.inner
            .catalog
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .as_ref()
            .map(|c| c.terminals.clone())
            .unwrap_or_default()
    }

    /// Starts automatic background local workbench discovery when a local Host daemon socket
    /// already exists or a runtime is available to start one.
    ///
    /// Leaves the default shell snapshot untouched when neither is present so skeleton tests
    /// (`App.test.tsx`, `desktop-native-smoke.spec.ts`) see initial defaults cleanly.
    pub fn start_auto_connect(&self, runtime: &ShellRuntime) {
        self.start_window_work_watcher(runtime);
        let state_dir = self.state_dir();
        let socket_exists =
            resolve_local_socket_endpoint(&state_dir).is_ok_and(|ep| ep.path.exists());
        let can_spawn_daemon = should_manage_daemon()
            && self
                .inner
                .bundled_runtime
                .is_present(RuntimeSource::BundleOrStore);
        if !socket_exists && !can_spawn_daemon {
            return;
        }
        let manager = self.clone();
        let shutdown = runtime.shutdown_token();
        runtime.spawn_tracked(async move {
            tokio::select! {
                () = shutdown.cancelled() => {}
                res = manager.connect_local_async(Some(state_dir)) => {
                    if let Err(err) = res {
                        tracing::warn!(error = %err, "auto-connect to local Host daemon failed");
                    }
                }
            }
        });
    }

    /// Returns the configured local state directory.
    #[must_use]
    pub fn state_dir(&self) -> PathBuf {
        self.inner
            .state_dir
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    /// Returns the active [`EnvironmentClient`] handle, if connected or connecting.
    #[must_use]
    pub fn active_environment(&self) -> Option<EnvironmentClient> {
        self.inner
            .environment
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    /// Binds an already started client, as a finished local connect does.
    #[cfg(test)]
    pub(crate) fn bind_environment(&self, env: EnvironmentClient) {
        *self
            .inner
            .environment
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(env.clone());
        self.inner.environment_tx.send_replace(Some(env));
    }

    /// Returns the active local `EnvironmentClient`, if connected.
    #[must_use]
    pub fn local_environment(&self) -> Option<EnvironmentClient> {
        self.active_environment()
    }

    /// Returns the PID of the Desktop-spawned managed Host daemon, if any.
    #[must_use]
    pub fn managed_daemon_pid(&self) -> Option<u64> {
        self.inner
            .managed_daemon
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .as_ref()
            .map(ManagedDaemon::pid)
    }

    /// Latest incompatible local handshake, retained while no client exists.
    pub fn local_protocol_mismatch(&self) -> Option<(bool, Option<String>)> {
        if !resolve_local_socket_endpoint(&self.state_dir()).is_ok_and(|ep| ep.path.exists()) {
            self.clear_local_mismatch();
            return None;
        }
        self.inner
            .local_protocol_mismatch
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    /// Discover a service started externally after the initial connection attempt.
    pub async fn connect_available_local(&self) -> Result<(), ShellError> {
        let Ok(mut recovery_attempt) = self.inner.local_connect.try_lock() else {
            return Ok(());
        };
        if self.active_environment().is_some()
            || !self.inner.local_online.load(Ordering::Acquire)
            || !resolve_local_socket_endpoint(&self.state_dir()).is_ok_and(|ep| ep.path.exists())
        {
            return Ok(());
        }
        let cancel = self
            .inner
            .connect_cancel
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        self.connect_local_locked(None, &mut recovery_attempt, &cancel)
            .await
    }

    pub fn allow_local_connection(&self, allowed: bool) {
        self.inner.local_online.store(allowed, Ordering::Release);
    }

    fn cancel_pending_connect(&self) {
        let cancel = self
            .inner
            .connect_cancel
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        cancel.cancel();
    }

    /// Records or clears a protocol mismatch learned from the active `EnvironmentClient` snapshot.
    pub(crate) fn observe_local_protocol_mismatch(&self, mismatch: Option<(bool, Option<String>)>) {
        let mut guard = self
            .inner
            .local_protocol_mismatch
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if *guard != mismatch {
            *guard = mismatch;
        }
    }

    /// Reaps a Desktop-managed daemon child if it exited so zombie PIDs are never reported alive.
    #[must_use]
    pub fn try_reap_managed_daemon(&self, pid: u64) -> Option<bool> {
        let mut guard = self
            .inner
            .managed_daemon
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let managed = guard.as_mut()?;
        if u64::from(managed.child.id()) == pid {
            if managed.child.try_wait().ok().flatten().is_some() {
                if managed.replacement_pid.is_none() {
                    *guard = None;
                }
                return Some(false);
            }
            return Some(true);
        }
        None
    }

    /// Updates the tracked Desktop-managed daemon PID after a `PrepareRestart` handoff (`DP-023`).
    pub fn adopt_managed_daemon_pid(&self, new_pid: u64) {
        let mut guard = self
            .inner
            .managed_daemon
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(managed) = guard.as_mut() {
            managed.replacement_pid = Some(new_pid);
        }
    }

    /// Gates or ungates input across the mounted panes of this Computer (`DP-001`, `DP-024`).
    pub fn set_all_pane_input_gated(&self, gated: bool) {
        if self.front_is_elsewhere() {
            return;
        }
        if let Some(session) = self.terminal_session() {
            session.set_all_input_gated(gated);
        }
    }

    /// Resolves either an exact pane ID or a positional alias (`pane-0`, `pane-1`, ...)
    /// into the live mounted pane ID (skipping the transient Peek overlay pane).
    fn resolve_pane_id(&self, pane_id: &str) -> String {
        let exact_live = self
            .terminal_session()
            .is_some_and(|session| session.pane(pane_id).is_some());
        if exact_live {
            return pane_id.to_owned();
        }
        if let Some(idx) = pane_id
            .strip_prefix("pane-")
            .and_then(|rest| rest.parse::<usize>().ok())
        {
            let order = self
                .inner
                .pane_order
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if let Some(mapped) = order
                .iter()
                .filter(|id| {
                    id.as_str() != "__sigo_peek__" && !crate::scratch::is_scratch_pane_id(id)
                })
                .nth(idx)
            {
                return mapped.clone();
            }
        }
        pane_id.to_owned()
    }

    /// Returns when the terminal streams of this Computer work, with every mounted pane and its
    /// history. The session follows its connection by itself (ADR-0093); this only waits for it,
    /// and resumes streams that a closed window had suspended.
    pub async fn recover_terminal_session(&self) -> Result<(), ShellError> {
        let Some(session) = self.own_open_session().await? else {
            return Ok(());
        };
        session
            .recover()
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        let _ = self.sync_store_snapshot();
        Ok(())
    }

    /// Mounts every pane of this Computer again on new streams: its core came back on the same
    /// connection, or the user asked for a retry.
    pub async fn remount_terminal_session(&self) -> Result<(), ShellError> {
        let Some(session) = self.own_open_session().await? else {
            return Ok(());
        };
        session
            .remount()
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        let _ = self.sync_store_snapshot();
        Ok(())
    }

    /// The session on this Computer while a window shows it. `None` also after its suspended streams
    /// resumed: that mounted every pane on new streams.
    async fn own_open_session(&self) -> Result<Option<TerminalSession>, ShellError> {
        if !self.inner.window_demand.is_open() || self.front_is_elsewhere() {
            return Ok(None);
        }
        if self.inner.streams_suspended.load(Ordering::Acquire) {
            self.resume_window_work().await?;
            return Ok(None);
        }
        let env = self.require_env()?;
        Ok(self
            .front_session()
            .filter(|session| session.env.same_client(&env))
            .map(|session| session.terminals))
    }

    /// Releases window-only terminal stream state before closing or detaching client connections.
    fn reset_terminal_stream_state(&self) {
        self.release_terminal_stream_lease();
        self.inner.streams_suspended.store(false, Ordering::Release);
        *self
            .inner
            .pending_fallback_terminal
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = None;
    }

    async fn shutdown_session(&self) {
        if let Some(session) = self.take_session() {
            session.shutdown().await;
        }
    }

    /// Shuts down the Environment client of this Computer and clears its signal.
    async fn shutdown_environment(&self) {
        let env = self
            .inner
            .environment
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        if let Some(env) = env {
            env.shutdown().await;
        }
        self.inner.environment_tx.send_replace(None);
    }

    /// Stops the Desktop-managed Host daemon child when present.
    fn stop_managed_daemon_child(&self) {
        let daemon = self
            .inner
            .managed_daemon
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        if let Some(mut child) = daemon {
            child.stop();
        }
    }

    /// Stops only the Desktop-managed Host daemon child (used by `Go offline` and `Remove Sigo`).
    pub async fn stop_managed_daemon_only(&self) {
        self.allow_local_connection(false);
        self.cancel_pending_connect();
        let _guard = self.inner.local_connect.lock().await;
        let elsewhere = self.front_is_elsewhere();
        if !elsewhere {
            self.reset_terminal_stream_state();
            self.shutdown_session().await;
        }
        self.shutdown_environment().await;
        self.stop_managed_daemon_child();
        self.clear_local_mismatch();
        if !elsewhere {
            self.inner.connected_core_tx.send_replace(None);
        }
    }

    /// Closes client connections without stopping an external CLI or OS-service daemon on quit.
    pub async fn detach_without_stopping_daemon(&self) {
        self.allow_local_connection(false);
        self.cancel_pending_connect();
        let _guard = self.inner.local_connect.lock().await;
        self.reset_terminal_stream_state();
        self.shutdown_session().await;
        self.shutdown_environment().await;
    }

    /// Connects to the local Host daemon if not yet connected and returns its `EnvironmentClient`.
    pub async fn ensure_local_environment(&self) -> Result<EnvironmentClient, ShellError> {
        if let Some(env) = self.local_environment() {
            return Ok(env);
        }
        let state_dir = self.state_dir();
        self.connect_local_async(Some(state_dir)).await?;
        self.local_environment()
            .ok_or_else(|| ShellError::Workbench(String::from("local environment not connected")))
    }

    /// Looks up a live [`TerminalPane`] handle by `pane_id` (used by `appkit::pane`).
    #[must_use]
    pub fn terminal_pane(&self, pane_id: &str) -> Option<Arc<TerminalPane>> {
        let resolved = self.resolve_pane_id(pane_id);
        let session = self.terminal_session()?;
        session.pane(&resolved)
    }

    /// The mounted pane that shows `address`, if one does.
    pub(crate) fn pane_showing(&self, address: &TerminalAddress) -> Option<Arc<TerminalPane>> {
        self.terminal_session()?
            .panes()
            .into_iter()
            .find(|pane| pane.address() == address)
    }

    /// Unmounts any synthetic fallback `pane-*` currently attached to `terminal_id` so
    /// layout-owned panes never double-mount the same terminal.
    pub fn unmount_fallback_panes_for_terminal(&self, terminal_id: &str) {
        let session = self.terminal_session();
        let Some(session) = session else {
            return;
        };
        let to_remove: Vec<String> = session
            .panes()
            .into_iter()
            .filter(|pane| {
                pane.pane_id().starts_with("pane-") && pane.view_model().terminal_id == terminal_id
            })
            .map(|pane| pane.pane_id().to_owned())
            .collect();
        for id in to_remove {
            self.unmount_pane_if_present(&id);
        }
    }

    /// Returns (or creates) the shared render metrics record for `pane_id`.
    #[must_use]
    pub fn render_metrics(&self, pane_id: &str) -> Arc<PaneRenderMetrics> {
        let mut map = self
            .inner
            .render_metrics
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        Arc::clone(
            map.entry(pane_id.to_owned())
                .or_insert_with(|| Arc::new(PaneRenderMetrics::default())),
        )
    }

    /// Dispatches any [`ShellIntent`] asynchronously (safe to call from Tokio worker tasks such
    /// as the automation server).
    pub async fn dispatch_intent_async(
        &self,
        intent: ShellIntent,
    ) -> Result<ShellSnapshot, ShellError> {
        match intent {
            ShellIntent::ConnectLocal { state_dir } => {
                let target = state_dir.map(PathBuf::from);
                self.connect_local_async(target).await?;
                self.inner.store.snapshot()
            }
            ShellIntent::MountPane {
                pane_id,
                terminal_id,
                cols,
                rows,
                visible,
                focused,
            } => {
                self.mount_pane_async(MountPaneArgs {
                    pane_id,
                    requested_terminal: terminal_id,
                    layout_core_id: None,
                    grid: cols.zip(rows).map(|(cols, rows)| GridSize::new(cols, rows)),
                    visible: visible.unwrap_or(true),
                    focused: focused.unwrap_or(true),
                })
                .await?;
                self.sync_store_snapshot()
            }
            ShellIntent::UnmountPane { pane_id } => {
                self.unmount_pane(&pane_id)?;
                self.sync_store_snapshot()
            }
            ShellIntent::FocusPane { pane_id } => {
                self.focus_pane(&pane_id)?;
                self.sync_store_snapshot()
            }
            ShellIntent::SetPaneVisibility { pane_id, visible } => {
                self.require_pane(&pane_id)?.set_drawn(visible);
                self.sync_store_snapshot()
            }
            ShellIntent::SendPaneInput { pane_id, text } => {
                let Some(pane) = self.terminal_pane(&pane_id) else {
                    return Err(ShellError::PaneNotFound(pane_id));
                };
                let _ = pane.send_text(&text);
                self.sync_store_snapshot()
            }
            ShellIntent::SendPaneKey {
                pane_id,
                code,
                text,
                mods,
            } => {
                let Some(pane) = self.terminal_pane(&pane_id) else {
                    return Err(ShellError::PaneNotFound(pane_id));
                };
                let (key, unshifted) = keys::from_w3c_code(&code);
                let text_ref = text.as_deref().unwrap_or("");
                let key_mods = KeyMods::from_bits(mods.unwrap_or(0));
                let _ = pane.send_key_with_pane_option(&KeyInput {
                    action: KeyAction::Press,
                    key,
                    mods: key_mods,
                    consumed_mods: KeyMods::NONE,
                    composing: false,
                    text: text_ref,
                    unshifted_codepoint: unshifted,
                });
                self.sync_store_snapshot()
            }
            ShellIntent::ResizePane {
                pane_id,
                cols,
                rows,
            } => {
                let Some(pane) = self.terminal_pane(&pane_id) else {
                    return Err(ShellError::PaneNotFound(pane_id));
                };
                pane.resize(cols, rows, 0, 0);
                self.sync_store_snapshot()
            }
            ShellIntent::CreateLocalTerminal { command, name } => {
                self.create_local_terminal_async(command, name).await?;
                self.sync_store_snapshot()
            }
            ShellIntent::SetPaneSearchOpen { pane_id, open } => {
                let Some(pane) = self.terminal_pane(&pane_id) else {
                    return Err(ShellError::PaneNotFound(pane_id));
                };
                if open {
                    let _ = pane.open_search();
                } else {
                    let _ = pane
                        .close_search()
                        .map_err(|err| ShellError::Workbench(err.to_string()))?;
                }
                self.sync_store_snapshot()
            }
            ShellIntent::UpdatePaneSearch {
                pane_id,
                query,
                case_sensitive,
            } => {
                let Some(pane) = self.terminal_pane(&pane_id) else {
                    return Err(ShellError::PaneNotFound(pane_id));
                };
                let _ = pane
                    .set_search_query(&query, case_sensitive)
                    .map_err(|err| ShellError::Workbench(err.to_string()))?;
                self.sync_store_snapshot()
            }
            ShellIntent::NavigatePaneSearch { pane_id, direction } => {
                let Some(pane) = self.terminal_pane(&pane_id) else {
                    return Err(ShellError::PaneNotFound(pane_id));
                };
                if direction < 0 {
                    let _ = pane.search_prev();
                } else {
                    let _ = pane.search_next();
                }
                self.sync_store_snapshot()
            }
            ShellIntent::ScrollPaneToBottom { pane_id } => {
                let Some(pane) = self.terminal_pane(&pane_id) else {
                    return Err(ShellError::PaneNotFound(pane_id));
                };
                let _ = pane.scroll_to_bottom();
                self.sync_store_snapshot()
            }
            ShellIntent::ScrollPane { pane_id, target } => {
                let Some(pane) = self.terminal_pane(&pane_id) else {
                    return Err(ShellError::PaneNotFound(pane_id));
                };
                target.apply(&pane);
                self.sync_store_snapshot()
            }
            ShellIntent::SetTerminalFont { family, size_px } => {
                self.set_terminal_font(family, size_px.map(f32::from))
            }
            ShellIntent::StepTerminalFontSize { direction } => {
                self.step_terminal_font_size(direction)
            }
            ShellIntent::SetTerminalOptionAsAlt { mode } => self.set_terminal_option_as_alt(&mode),
            ShellIntent::SetTerminalColorScheme { scheme } => {
                self.inner.interactions.set_color_scheme(&scheme);
                self.sync_store_snapshot()
            }
            ShellIntent::SetTerminalCopyOnSelect { enabled } => {
                self.inner.interactions.set_copy_on_select(enabled);
                self.sync_store_snapshot()
            }
            ShellIntent::SetSecureKeyboardEntry { enabled } => {
                let _ = self
                    .inner
                    .interactions
                    .set_secure_keyboard_entry_manual(enabled);
                self.sync_store_snapshot()
            }
            ShellIntent::RedrawPane { pane_id } => {
                let Some(pane) = self.terminal_pane(&pane_id) else {
                    return Err(ShellError::PaneNotFound(pane_id));
                };
                let _ = pane.trigger_redraw();
                self.sync_store_snapshot()
            }
            ShellIntent::SetPaneKeyboardAccess { pane_id, mode } => {
                let Some(pane) = self.terminal_pane(&pane_id) else {
                    return Err(ShellError::PaneNotFound(pane_id));
                };
                let parsed = if mode.eq_ignore_ascii_case("output") {
                    KeyboardAccessMode::Output
                } else {
                    KeyboardAccessMode::Input
                };
                pane.set_keyboard_access(parsed);
                self.sync_store_snapshot()
            }
            ShellIntent::CloseFilePeek => {
                self.inner.interactions.close_file_peek();
                self.notify_file_peek_listener();
                self.sync_store_snapshot()
            }
            ShellIntent::TakeControl { pane_id } => self.take_control_pane(&pane_id),
            ShellIntent::LeaveTerminalView => self.leave_terminal_view(),
            other => self.inner.store.dispatch(other),
        }
    }

    /// Reads live visible grid text from a mounted terminal pane (or falls back to test hook store).
    pub fn pane_grid_text(&self, pane_id: &str) -> Result<PaneGridSnapshot, ShellError> {
        if let Some(pane) = self.terminal_pane(pane_id) {
            let grid = pane
                .grid_text()
                .map_err(|err| ShellError::Workbench(err.to_string()))?;
            return Ok(PaneGridSnapshot {
                pane_id: grid.pane_id,
                cols: grid.cols,
                rows: grid.rows,
                lines: grid.lines,
                text: grid.text,
            });
        }
        self.inner.store.pane_grid_text(pane_id)
    }

    /// Returns live render and stream metrics for a mounted pane (or historical metrics after unmount).
    pub fn pane_metrics(&self, pane_id: &str) -> Result<PaneMetricsSnapshot, ShellError> {
        let resolved = self.resolve_pane_id(pane_id);
        let metrics = {
            let map = self
                .inner
                .render_metrics
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            map.get(&resolved).or_else(|| map.get(pane_id)).cloned()
        };
        if let Some(pane) = self.terminal_pane(&resolved) {
            let vm = pane.view_model();
            let (
                render_count,
                render_thread_alive,
                last_present_us,
                mount_count,
                render_thread_spawn_count,
            ) = match metrics {
                Some(m) => (
                    m.render_count.load(Ordering::Relaxed),
                    m.render_thread_alive(),
                    m.last_present_us.load(Ordering::Relaxed),
                    m.mount_count.load(Ordering::Acquire),
                    m.render_thread_spawn_count.load(Ordering::Acquire),
                ),
                None => (0, false, 0, 0, 0),
            };
            return Ok(PaneMetricsSnapshot {
                pane_id: vm.pane_id,
                terminal_id: vm.terminal_id,
                cols: vm.cols,
                rows: vm.rows,
                visible: vm.visible,
                focused: vm.focused,
                control_state: vm.control_state.to_owned(),
                last_take: crate::state::last_take_label(&pane),
                render_count,
                render_thread_alive,
                last_present_us,
                mount_count,
                render_thread_spawn_count,
                // The view model is published on display changes, not on every output record.
                output_bytes: pane.output_bytes(),
                input_bytes: vm.input_bytes,
            });
        }
        if let Some(m) = metrics {
            return Ok(PaneMetricsSnapshot {
                pane_id: pane_id.to_owned(),
                terminal_id: String::new(),
                cols: 0,
                rows: 0,
                visible: false,
                focused: false,
                control_state: String::from("Unmounted"),
                last_take: String::from("none"),
                render_count: m.render_count.load(Ordering::Relaxed),
                render_thread_alive: m.render_thread_alive(),
                last_present_us: m.last_present_us.load(Ordering::Relaxed),
                mount_count: m.mount_count.load(Ordering::Acquire),
                render_thread_spawn_count: m.render_thread_spawn_count.load(Ordering::Acquire),
                output_bytes: 0,
                input_bytes: 0,
            });
        }
        Err(ShellError::PaneNotFound(pane_id.to_owned()))
    }

    /// Executes `EnvironmentService/Hello` via the active `EnvironmentClient`.
    pub async fn daemon_hello(&self) -> Result<HelloInfo, ShellError> {
        let env = self.require_env()?;
        env.hello()
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))
    }

    /// Executes `EnvironmentService/Status` via the active `EnvironmentClient`.
    pub async fn daemon_status(&self) -> Result<DaemonStatus, ShellError> {
        let env = self.require_env()?;
        let status = env
            .status()
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        let _ = self.sync_store_snapshot();
        Ok(status)
    }

    /// Executes `EnvironmentService/Diagnostics` via the active `EnvironmentClient`.
    pub async fn daemon_diagnostics(&self) -> Result<DaemonDiagnostics, ShellError> {
        let env = self.require_env()?;
        env.diagnostics()
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))
    }

    /// Executes `WorkbenchService/GetCatalog` via the active `EnvironmentClient`.
    pub async fn daemon_catalog(&self) -> Result<EnvironmentCatalog, ShellError> {
        let env = self.require_env()?;
        env.get_catalog()
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))
    }

    /// Returns resolved local Unix socket path and fallback status for the current state directory.
    pub fn daemon_socket_info(&self) -> Result<SocketEndpoint, ShellError> {
        let state_dir = self.state_dir();
        resolve_local_socket_endpoint(&state_dir)
            .map_err(|err| ShellError::Workbench(err.to_string()))
    }

    /// Serializes `HelloInfo` as JSON for the feature-gated automation seam.
    #[cfg(feature = "automation")]
    pub fn hello_to_json(info: &HelloInfo) -> Value {
        json!({
            "protocolVersion": info.protocol_version,
            "appVersion": info.app_version,
            "features": info.features,
            "daemon": info.daemon.as_ref().map(|d| json!({
                "environmentId": d.environment_id,
                "appVersion": d.app_version,
                "pid": d.pid,
                "startedAtMs": d.started_at_ms,
                "host": d.host,
            })),
        })
    }

    /// Serializes `DaemonStatus` as JSON for the feature-gated automation seam.
    #[cfg(feature = "automation")]
    pub fn status_to_json(status: &DaemonStatus) -> Value {
        json!({
            "linkState": status.link_state,
            "serviceOrigin": status.service_origin,
            "trustedDevices": status.trusted_devices,
            "workbenchOrigin": status.workbench_origin,
            "daemon": status.daemon.as_ref().map(|d| json!({
                "environmentId": d.environment_id,
                "appVersion": d.app_version,
                "pid": d.pid,
                "startedAtMs": d.started_at_ms,
                "host": d.host,
            })),
        })
    }

    /// Serializes `DaemonDiagnostics` as JSON for the feature-gated automation seam.
    #[cfg(feature = "automation")]
    pub fn diagnostics_to_json(diag: &DaemonDiagnostics) -> Value {
        let core_state = match diag.core_health {
            sigo_environment_client::CoreHealth::Reachable => "reachable",
            sigo_environment_client::CoreHealth::Unreachable => "unreachable",
            sigo_environment_client::CoreHealth::NotFound => "not_found",
            sigo_environment_client::CoreHealth::Unknown => "unknown",
            sigo_environment_client::CoreHealth::Unspecified => "unspecified",
        };
        json!({
            "coreHealth": core_state,
            "daemon": diag.daemon.as_ref().map(|d| json!({
                "environmentId": d.environment_id,
                "appVersion": d.app_version,
                "pid": d.pid,
                "startedAtMs": d.started_at_ms,
                "host": d.host,
            })),
        })
    }

    /// Serializes `EnvironmentCatalog` as JSON for the feature-gated automation seam.
    #[cfg(feature = "automation")]
    pub fn catalog_to_json(catalog: &EnvironmentCatalog) -> Value {
        json!({
            "environmentId": catalog.environment_id,
            "name": catalog.name,
            "targets": catalog.targets.iter().map(|t| json!({
                "id": t.id,
                "name": t.name,
                "socketPath": t.socket_path,
                "status": t.status,
                "terminals": t.terminals.iter().map(|term| json!({
                    "terminalId": term.terminal_id,
                    "name": term.name,
                    "title": term.title,
                    "state": term.state,
                })).collect::<Vec<_>>(),
            })).collect::<Vec<_>>(),
        })
    }

    /// Gracefully shuts down terminal streams, environment connection, and any managed Host daemon.
    pub async fn shutdown_async(&self) {
        self.cancel_pending_connect();
        self.reset_terminal_stream_state();
        self.inner.interactions.shutdown();
        self.shutdown_session().await;
        self.shutdown_environment().await;
        self.stop_managed_daemon_child();
    }

    async fn connect_local_async(&self, override_dir: Option<PathBuf>) -> Result<(), ShellError> {
        let cancel = {
            let mut slot = self
                .inner
                .connect_cancel
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            slot.cancel();
            let next = CancellationToken::new();
            *slot = next.clone();
            next
        };
        let mut recovery_attempt = self.inner.local_connect.lock().await;
        *recovery_attempt = None;
        let result = self
            .connect_local_locked(override_dir, &mut recovery_attempt, &cancel)
            .await;
        if result.is_err() {
            // Wake the controller to project startup health / protocol mismatch failures.
            self.inner.environment_tx.send_replace(None);
        }
        result
    }

    async fn connect_local_locked(
        &self,
        override_dir: Option<PathBuf>,
        recovery_attempt: &mut Option<PathBuf>,
        cancel: &CancellationToken,
    ) -> Result<(), ShellError> {
        if !self.inner.local_online.load(Ordering::Acquire) {
            return Err(ShellError::Workbench(String::from("Computer offline")));
        }
        if cancel.is_cancelled() {
            return Err(self.interrupted_connect_error(cancel));
        }
        self.clear_local_mismatch();
        let state_dir = match override_dir {
            Some(dir) => {
                (*self
                    .inner
                    .state_dir
                    .write()
                    .unwrap_or_else(std::sync::PoisonError::into_inner))
                .clone_from(&dir);
                dir
            }
            None => self.state_dir(),
        };
        let _ = self.inner.interactions.bind_state_dir(&state_dir);

        // Shut down any previous session on this Computer before replacing it.
        if !self.front_is_elsewhere() {
            self.reset_terminal_stream_state();
            self.shutdown_session().await;
            self.inner
                .pane_order
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .clear();
        }
        let prev_env = self
            .inner
            .environment
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        if let Some(prev) = prev_env {
            prev.shutdown().await;
        }
        self.inner.environment_tx.send_replace(None);

        let env = self
            .connect_or_spawn_local(&state_dir, recovery_attempt, cancel)
            .await?;
        *recovery_attempt = None;
        if cancel.is_cancelled() || !self.inner.local_online.load(Ordering::Acquire) {
            env.shutdown().await;
            return Err(self.interrupted_connect_error(cancel));
        }
        let catalog = match env.get_catalog().await {
            Ok(catalog) => catalog,
            Err(err) => {
                env.shutdown().await;
                return Err(ShellError::Workbench(err.to_string()));
            }
        };
        let env_snap = env.snapshot();
        *self
            .inner
            .environment
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(env.clone());

        let selected = self.connected_core();
        let active_target = match selected.as_ref().filter(|handle| {
            !handle.own_computer
                || handle.machine_target && handle.environment_id == env_snap.environment_id
        }) {
            Some(handle) if !handle.own_computer => None,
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
        if let Some(target) = active_target {
            let terminals: Vec<(String, String, String, bool)> = target
                .terminals
                .iter()
                .map(|t| {
                    (
                        t.terminal_id.clone(),
                        t.name.clone(),
                        t.state.clone(),
                        t.state == "live",
                    )
                })
                .collect();
            let layout_terminal_ids: Vec<String> = target
                .spaces
                .first()
                .and_then(|s| s.tabs.first())
                .map(|tab| {
                    tab.panes
                        .iter()
                        .filter(|p| !p.terminal_id.is_empty())
                        .map(|p| p.terminal_id.clone())
                        .collect()
                })
                .unwrap_or_default();

            *self
                .inner
                .catalog
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(ActiveCatalog {
                environment_id: catalog.environment_id.clone(),
                core_id: target.id.clone(),
                terminals: terminals.clone(),
            });

            if self.inner.window_demand.is_open() {
                let session = match TerminalSession::connect(&env).await {
                    Ok(session) => session,
                    Err(err) => {
                        *self
                            .inner
                            .environment
                            .write()
                            .unwrap_or_else(std::sync::PoisonError::into_inner) = None;
                        env.shutdown().await;
                        return Err(ShellError::Workbench(err.to_string()));
                    }
                };
                *self
                    .inner
                    .session
                    .write()
                    .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(FrontSession {
                    env: env.clone(),
                    terminals: session,
                });
                self.acquire_terminal_stream_lease();

                // When a layout document already exists on this core, `LayoutController`
                // owns mounting panes under their real layout pane IDs so each terminal is
                // mounted exactly once. Fall back to `pane-0` only when no layout exists yet.
                if layout_terminal_ids.is_empty() {
                    let fallback = terminals
                        .iter()
                        .find(|(_, _, _, live)| *live)
                        .or_else(|| terminals.first())
                        .map(|(tid, _, _, _)| tid.clone());
                    if let Some(tid) = fallback {
                        let _ = self
                            .mount_pane_async(MountPaneArgs {
                                pane_id: String::from("pane-0"),
                                requested_terminal: Some(tid),
                                layout_core_id: None,
                                grid: None,
                                visible: true,
                                focused: true,
                            })
                            .await;
                    }
                }
            } else if layout_terminal_ids.is_empty() {
                // No window is open yet: defer stream allocation and fallback mount until reopen.
                let fallback = terminals
                    .iter()
                    .find(|(_, _, _, live)| *live)
                    .or_else(|| terminals.first())
                    .map(|(tid, _, _, _)| tid.clone());
                *self
                    .inner
                    .pending_fallback_terminal
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner) = fallback;
            }
            let _ = self
                .inner
                .connected_core_tx
                .send_replace(Some(ConnectedCoreHandle {
                    env: env.clone(),
                    environment_id: catalog.environment_id.clone(),
                    own_computer: true,
                    computer_name: catalog.name.clone(),
                    core_id: target.id.clone(),
                    core_name: target.name.clone(),
                    state_dir: state_dir.clone(),
                    machine_target: target.is_remote_machine(),
                    epoch: self
                        .inner
                        .connection_epoch
                        .fetch_add(1, Ordering::AcqRel)
                        .saturating_add(1),
                }));
        }

        let _ = self.inner.store.update_workbench(|snap| {
            env_snap.state_label.clone_into(&mut snap.connection_state);
            snap.environment_id.clone_from(&env_snap.environment_id);
            snap.daemon_pid = env_snap.daemon_pid;
        });
        let _ = self.sync_store_snapshot();
        self.inner.environment_tx.send_replace(Some(env));
        Ok(())
    }

    fn interrupted_connect_error(&self, cancel: &CancellationToken) -> ShellError {
        if !self.inner.local_online.load(Ordering::Acquire) {
            ShellError::Workbench(String::from("Computer offline"))
        } else if cancel.is_cancelled() {
            ShellError::Workbench(String::from("connection cancelled"))
        } else {
            ShellError::Workbench(String::from("connection attempt interrupted"))
        }
    }

    async fn connect_or_spawn_local(
        &self,
        state_dir: &Path,
        recovery_attempt: &mut Option<PathBuf>,
        cancel: &CancellationToken,
    ) -> Result<EnvironmentClient, ShellError> {
        let options = EnvironmentClientOptions::default();
        let mut refused = match EnvironmentClient::connect_local(
            state_dir.to_path_buf(),
            options.clone(),
        )
        .await
        {
            Ok(client) => return Ok(client),
            Err(err @ EnvironmentClientError::Channel(ChannelError::VersionMismatch { .. })) => {
                return Err(self.record_local_mismatch(&err));
            }
            Err(
                err @ EnvironmentClientError::Channel(
                    ChannelError::SocketMissing | ChannelError::SocketRefused,
                ),
            ) if should_manage_daemon() => {
                matches!(
                    err,
                    EnvironmentClientError::Channel(ChannelError::SocketRefused)
                )
            }
            Err(err) => return Err(ShellError::Workbench(err.to_string())),
        };
        if cancel.is_cancelled() || !self.inner.local_online.load(Ordering::Acquire) {
            return Err(self.interrupted_connect_error(cancel));
        }

        if recovery_attempt.as_deref() != Some(state_dir) {
            if refused {
                // A previous socket can still be on disk while launchd starts a replacement.
                tokio::select! {
                    biased;
                    () = cancel.cancelled() => {
                        return Err(self.interrupted_connect_error(cancel));
                    }
                    () = tokio::time::sleep(Duration::from_millis(250)) => {}
                }
                if !self.inner.local_online.load(Ordering::Acquire) {
                    return Err(self.interrupted_connect_error(cancel));
                }
                match EnvironmentClient::connect_local(state_dir.to_path_buf(), options.clone())
                    .await
                {
                    Ok(client) => return Ok(client),
                    Err(
                        err @ EnvironmentClientError::Channel(ChannelError::VersionMismatch {
                            ..
                        }),
                    ) => {
                        return Err(self.record_local_mismatch(&err));
                    }
                    Err(EnvironmentClientError::Channel(ChannelError::SocketMissing)) => {
                        refused = false;
                    }
                    Err(EnvironmentClientError::Channel(ChannelError::SocketRefused)) => {}
                    Err(err) => return Err(ShellError::Workbench(err.to_string())),
                }
            }
            if !self.inner.local_online.load(Ordering::Acquire) {
                return Err(ShellError::Workbench(String::from("Computer offline")));
            }
            *recovery_attempt = Some(state_dir.to_path_buf());
            let service_dir = state_dir.to_path_buf();
            let registered = tokio::task::spawn_blocking(move || {
                recover_registered_service(&service_dir, refused)
            })
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))??;
            if !registered {
                self.start_managed_daemon(state_dir, cancel).await?;
                // Desktop can respawn its own child if startup fails. Registered services get one
                // recovery request per outage so reconnect probes cannot continually restart them.
                *recovery_attempt = None;
            }
            if cancel.is_cancelled() || !self.inner.local_online.load(Ordering::Acquire) {
                return Err(self.interrupted_connect_error(cancel));
            }
        }

        // The Rust EnvironmentClient owns retries/backoff until service readiness; this wait is a
        // single cancellable boot deadline rather than repeated probe clients.
        let env = EnvironmentClient::start_local(state_dir.to_path_buf(), options);
        match env
            .wait_connected_with_cancel(MANAGED_DAEMON_BOOT_TIMEOUT, cancel.clone())
            .await
        {
            Ok(_) => Ok(env),
            Err(err @ EnvironmentClientError::Channel(ChannelError::VersionMismatch { .. })) => {
                env.shutdown().await;
                Err(self.record_local_mismatch(&err))
            }
            Err(EnvironmentClientError::Closed) => {
                env.shutdown().await;
                Err(self.interrupted_connect_error(cancel))
            }
            Err(err) => {
                env.shutdown().await;
                Err(ShellError::Workbench(format!(
                    "timed out waiting for the computer service: {err}"
                )))
            }
        }
    }

    fn record_local_mismatch(&self, err: &EnvironmentClientError) -> ShellError {
        if let EnvironmentClientError::Channel(ChannelError::VersionMismatch {
            update_desktop,
            daemon_version,
        }) = &err
        {
            *self
                .inner
                .local_protocol_mismatch
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner) =
                Some((*update_desktop, daemon_version.clone()));
            // Notify the service controller even though no Environment client was attached.
            self.inner.environment_tx.send_replace(None);
        }
        ShellError::Workbench(err.to_string())
    }

    fn clear_local_mismatch(&self) {
        *self
            .inner
            .local_protocol_mismatch
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = None;
    }

    /// Verifies the bundled runtime, then starts it as this app's own Host daemon.
    async fn start_managed_daemon(
        &self,
        state_dir: &Path,
        cancel: &CancellationToken,
    ) -> Result<(), ShellError> {
        // The signature check can take seconds, so going offline does not wait for it.
        let runtime = tokio::select! {
            biased;
            () = cancel.cancelled() => return Err(self.interrupted_connect_error(cancel)),
            verified = self.inner.bundled_runtime.verify(RuntimeSource::BundleOrStore) => verified?,
        };
        if !self.inner.local_online.load(Ordering::Acquire) {
            return Err(self.interrupted_connect_error(cancel));
        }
        self.ensure_managed_daemon_spawned(&runtime, state_dir)
    }

    fn ensure_managed_daemon_spawned(
        &self,
        runtime: &VerifiedRuntime,
        state_dir: &Path,
    ) -> Result<(), ShellError> {
        let mut guard = self
            .inner
            .managed_daemon
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(existing) = guard.as_mut() {
            if existing.state_dir == state_dir && existing.child.try_wait().ok().flatten().is_none()
            {
                return Ok(());
            }
            existing.stop();
            *guard = None;
        }
        let _ = std::fs::create_dir_all(state_dir);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(state_dir, std::fs::Permissions::from_mode(0o700));
        }
        let child = runtime
            .command(state_dir)
            .args(["daemon", "run"])
            .spawn()
            .map_err(|err| {
                ShellError::Workbench(format!("failed to spawn managed Host daemon: {err}"))
            })?;
        *guard = Some(ManagedDaemon {
            child,
            state_dir: state_dir.to_path_buf(),
            replacement_pid: None,
        });
        Ok(())
    }

    /// Mounts an overlay pane (Peek or Scratch) beside the layout panes, without unmounting or
    /// resizing any of them (`DP-091`, `DP-112`). Its surface measures the grid.
    pub async fn mount_overlay_pane(
        &self,
        pane_id: String,
        terminal_id: String,
        visible: bool,
    ) -> Result<(), ShellError> {
        self.mount_pane_async(MountPaneArgs {
            pane_id,
            requested_terminal: Some(terminal_id),
            layout_core_id: None,
            grid: None,
            visible,
            focused: false,
        })
        .await?;
        let _ = self.sync_store_snapshot();
        Ok(())
    }

    pub(crate) async fn mount_layout_pane(
        &self,
        environment_id: &str,
        core_id: &str,
        pane_id: String,
        terminal_id: String,
        visible: bool,
    ) -> Result<(), ShellError> {
        if self
            .connected_core()
            .is_none_or(|handle| handle.environment_id != environment_id)
        {
            return Err(ShellError::Workbench(String::from(
                "The active computer changed.",
            )));
        }
        self.mount_pane_async(MountPaneArgs {
            pane_id,
            requested_terminal: Some(terminal_id),
            layout_core_id: Some(core_id.to_owned()),
            grid: None,
            visible,
            focused: false,
        })
        .await
    }

    async fn mount_pane_async(&self, args: MountPaneArgs) -> Result<(), ShellError> {
        let MountPaneArgs {
            pane_id,
            requested_terminal,
            layout_core_id,
            grid,
            visible,
            focused,
        } = args;
        let env = self.front_environment()?;
        let session = self.ensure_session_for_env(&env).await?;

        let (environment_id, core_id, terminal_id) = match (layout_core_id, requested_terminal) {
            (Some(core_id), Some(terminal_id)) => {
                (env.snapshot().environment_id, core_id, terminal_id)
            }
            (_, requested) => {
                self.resolve_terminal_target(&env, requested.as_deref())
                    .await?
            }
        };

        let is_remote_machine = self
            .connected_core()
            .is_some_and(|handle| handle.machine_target && handle.core_id == core_id);
        let persisted = self.inner.interactions.settings();
        let mut config = TerminalPaneConfig::new(
            pane_id.clone(),
            TerminalAddress {
                environment_id,
                core_id,
                terminal_id,
            },
            grid,
        );
        config.is_remote_machine = is_remote_machine;
        config.visible = visible;
        config.focused = focused;
        config.font = persisted.font_settings();

        let lane = if focused {
            TerminalStreamPriority::Interactive
        } else {
            TerminalStreamPriority::Background
        };
        let mounted = session
            .mount_pane(config, lane)
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        mounted.set_option_as_alt(persisted.option_as_alt_mode());
        let _ = self.render_metrics(&pane_id);
        let mut order = self
            .inner
            .pane_order
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if !order.contains(&pane_id) {
            order.push(pane_id);
        }
        Ok(())
    }

    /// Returns the latest shell store snapshot without mutating state.
    pub fn store_snapshot(&self) -> Result<ShellSnapshot, ShellError> {
        self.inner.store.snapshot()
    }

    /// Toggles visibility of a single overlay pane without touching other panes (`DP-112`).
    pub fn set_pane_visibility_quiet(
        &self,
        pane_id: &str,
        visible: bool,
    ) -> Result<(), ShellError> {
        let Some(pane) = self.terminal_pane(pane_id) else {
            return Ok(());
        };
        pane.set_visible(visible);
        let _ = self.sync_store_snapshot();
        Ok(())
    }

    /// Unmounts a pane if currently mounted (no-op if already unmounted).
    pub fn unmount_pane_if_present(&self, pane_id: &str) {
        let _ = self.unmount_pane(pane_id);
    }

    /// Focuses `pane_id` across all mounted panes if present.
    pub fn focus_pane_if_present(&self, pane_id: &str) {
        let _ = self.focus_pane(pane_id);
    }

    /// Updates visibility of `pane_id` if currently mounted.
    pub fn set_pane_visibility_if_present(&self, pane_id: &str, visible: bool) {
        if let Some(pane) = self.terminal_pane(pane_id) {
            pane.set_visible(visible);
        }
    }

    /// Covers or uncovers the screen of a pane that the layout shows, for example with Chat.
    pub fn set_pane_drawn(&self, pane_id: &str, drawn: bool) {
        if let Some(pane) = self.terminal_pane(pane_id) {
            pane.set_drawn(drawn);
        }
    }

    /// Explicitly takes write control of an `Observing` pane (`SIGO-1056`).
    pub fn take_control_pane(&self, pane_id: &str) -> Result<ShellSnapshot, ShellError> {
        let Some(pane) = self.terminal_pane(pane_id) else {
            return Err(ShellError::PaneNotFound(pane_id.to_owned()));
        };
        pane.take_control();
        self.sync_store_snapshot()
    }

    /// The user turned to this pane (opened, selected or focused it): it takes control. Restoring
    /// focus or showing a pane without the user is passive and does not come here (ADR-0095).
    pub fn attend_pane(&self, pane_id: &str) {
        if let Some(pane) = self.terminal_pane(pane_id) {
            pane.request_take();
        }
    }

    /// Releases every mounted terminal pane upon leaving the terminal view (`DP-075`), sending
    /// `UpstreamRecord::Unmount` so connected phones immediately drop `"This computer"` from
    /// viewer presence.
    pub fn leave_terminal_view(&self) -> Result<ShellSnapshot, ShellError> {
        let session = self.terminal_session();
        if let Some(session) = session {
            let _ = session.release_all_mounts();
        }
        self.inner
            .pane_order
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clear();
        self.sync_store_snapshot()
    }

    /// Returns the aggregated canonical viewer presence label across active panes (decision 0063).
    #[must_use]
    pub fn active_viewers_label(&self) -> Option<String> {
        self.terminal_session()
            .and_then(|session| session.active_viewers_label())
    }

    async fn resolve_terminal_target(
        &self,
        env: &EnvironmentClient,
        requested: Option<&str>,
    ) -> Result<(String, String, String), ShellError> {
        let cached = self
            .inner
            .catalog
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .as_ref()
            .map(|c| {
                (
                    c.environment_id.clone(),
                    c.core_id.clone(),
                    c.terminals.clone(),
                )
            });

        let (env_id, core_id, terminals) = match cached {
            Some(entry)
                if !entry.2.is_empty()
                    && match requested {
                        None => true,
                        Some(req) => entry.2.iter().any(|(tid, ..)| tid == req),
                    } =>
            {
                entry
            }
            _ => {
                let fresh = env
                    .get_catalog()
                    .await
                    .map_err(|err| ShellError::Workbench(err.to_string()))?;
                let selected = self.connected_core();
                let target = match selected {
                    Some(handle) => fresh
                        .targets
                        .iter()
                        .find(|target| target.id == handle.core_id),
                    None => fresh
                        .targets
                        .iter()
                        .find(|t| t.status == "ready")
                        .or_else(|| fresh.targets.first()),
                }
                .ok_or_else(|| {
                    ShellError::Workbench(String::from("no local herdr-core target available"))
                })?;
                let terms: Vec<(String, String, String, bool)> = target
                    .terminals
                    .iter()
                    .map(|t| {
                        (
                            t.terminal_id.clone(),
                            t.name.clone(),
                            t.state.clone(),
                            t.state == "live",
                        )
                    })
                    .collect();
                *self
                    .inner
                    .catalog
                    .write()
                    .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(ActiveCatalog {
                    environment_id: fresh.environment_id.clone(),
                    core_id: target.id.clone(),
                    terminals: terms.clone(),
                });
                (fresh.environment_id, target.id.clone(), terms)
            }
        };

        if let Some(wanted) = requested {
            if let Some((tid, _, _, _)) = terminals
                .iter()
                .find(|(tid, name, _, _)| tid == wanted || name == wanted)
            {
                return Ok((env_id, core_id, tid.clone()));
            }
            return Ok((env_id, core_id, wanted.to_owned()));
        }
        let (first_tid, _, _, _) = terminals
            .iter()
            .find(|(_, _, _, live)| *live)
            .or_else(|| terminals.first())
            .ok_or_else(|| {
                ShellError::Workbench(String::from("no terminals found in local core catalog"))
            })?;
        Ok((env_id, core_id, first_tid.clone()))
    }

    async fn create_local_terminal_async(
        &self,
        command: Option<String>,
        name: Option<String>,
    ) -> Result<(), ShellError> {
        let env = self.require_env()?;
        let catalog = env
            .get_catalog()
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        let target = catalog
            .targets
            .iter()
            .find(|t| t.status == "ready")
            .or_else(|| catalog.targets.first())
            .ok_or_else(|| {
                ShellError::Workbench(String::from(
                    "no ready local core target to create terminal",
                ))
            })?;
        let core_id = target.id.clone();
        let tab_space_id = target.spaces.first().map(|s| s.id.clone());
        let layout = env
            .read_layout(&core_id)
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        let spec = CreateTerminalSpec {
            intent_id: uuid::Uuid::new_v4().to_string(),
            space_name: if tab_space_id.is_none() {
                Some(String::from("Local"))
            } else {
                None
            },
            folder: None,
            tab_space_id,
            worktree: None,
            command,
            name,
        };
        match env
            .create_terminal(&core_id, layout.version, spec)
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?
        {
            LayoutEditOutcome::Settled { .. } => {
                // Refresh catalog and mount the newest terminal if not yet mounted.
                let updated = env
                    .get_catalog()
                    .await
                    .map_err(|err| ShellError::Workbench(err.to_string()))?;
                if let Some(updated_target) = updated.targets.iter().find(|t| t.id == core_id)
                    && let Some(newest) = updated_target.terminals.last()
                {
                    let pane_idx = self
                        .inner
                        .pane_order
                        .read()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .len();
                    let pane_id = format!("pane-{pane_idx}");
                    self.mount_pane_async(MountPaneArgs {
                        pane_id: pane_id.clone(),
                        requested_terminal: Some(newest.terminal_id.clone()),
                        layout_core_id: None,
                        grid: None,
                        visible: true,
                        focused: true,
                    })
                    .await?;
                    self.attend_pane(&pane_id);
                }
                Ok(())
            }
            LayoutEditOutcome::Conflict { current_version } => Err(ShellError::Workbench(format!(
                "layout edit conflict at version {current_version}"
            ))),
            LayoutEditOutcome::Rejected { code } => Err(ShellError::Workbench(format!(
                "layout edit rejected: {code}"
            ))),
        }
    }

    fn unmount_pane(&self, pane_id: &str) -> Result<(), ShellError> {
        let resolved = self.resolve_pane_id(pane_id);
        let session = self
            .terminal_session()
            .ok_or_else(|| ShellError::PaneNotFound(pane_id.to_owned()))?;
        session
            .unmount_pane(&resolved)
            .map_err(|_| ShellError::PaneNotFound(pane_id.to_owned()))?;
        if resolved != pane_id {
            let existing_metrics = self
                .inner
                .render_metrics
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .get(&resolved)
                .cloned();
            if let Some(existing_metrics) = existing_metrics {
                self.inner
                    .render_metrics
                    .write()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .insert(pane_id.to_owned(), existing_metrics);
            }
        }
        self.inner
            .pane_order
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .retain(|id| id != &resolved);
        Ok(())
    }

    fn focus_pane(&self, pane_id: &str) -> Result<(), ShellError> {
        let resolved = self.resolve_pane_id(pane_id);
        let session = self
            .terminal_session()
            .ok_or_else(|| ShellError::PaneNotFound(pane_id.to_owned()))?;
        if session.pane(&resolved).is_none() {
            return Err(ShellError::PaneNotFound(pane_id.to_owned()));
        }
        for pane in session.panes() {
            let is_target = pane.pane_id() == resolved;
            pane.set_focused(is_target);
            if is_target {
                let _ = self
                    .inner
                    .interactions
                    .sync_pane_security(true, pane.is_password_input());
            }
        }
        Ok(())
    }

    fn require_pane(&self, pane_id: &str) -> Result<Arc<TerminalPane>, ShellError> {
        self.terminal_pane(pane_id)
            .ok_or_else(|| ShellError::PaneNotFound(pane_id.to_owned()))
    }

    fn require_env(&self) -> Result<EnvironmentClient, ShellError> {
        self.inner
            .environment
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
            .ok_or_else(|| ShellError::Workbench(String::from("local environment not connected")))
    }

    /// Whether a visible pane refused input since the last call.
    pub(crate) fn take_input_refusal(&self, visible: &[String]) -> bool {
        visible.iter().any(|id| {
            self.terminal_pane(id)
                .is_some_and(|pane| pane.take_input_refusal())
        })
    }

    /// Publishes readiness and scroll-end changes that come from the stream or the wheel, even when
    /// the layout has not changed. Row counts change with every line, so they do not publish.
    pub(crate) fn sync_visible_pane_input(&self, visible: &[String]) {
        let snapshots = self.inner.store.subscribe_snapshots();
        let changed = {
            let shell = snapshots.borrow();
            visible.iter().any(|id| {
                self.terminal_pane(id).is_some_and(|pane| {
                    let views = pane.subscribe_view_model();
                    let live = views.borrow();
                    !shell.panes.iter().any(|published| {
                        &published.pane_id == id
                            && published.terminal_id == live.terminal_id
                            && published.control_state == live.control_state
                            && published.keyboard_access == live.keyboard_access
                            && published.input_gated == live.input_gated
                            && published.at_bottom == live.at_bottom
                            && published.history_boundary
                                == history_boundary_label(live.history_boundary)
                    })
                })
            })
        };
        if changed {
            let _ = self.sync_store_snapshot();
        }
    }

    /// Recomputes `ShellSnapshot.panes` and connection metadata from live Rust state.
    pub fn sync_store_snapshot(&self) -> Result<ShellSnapshot, ShellError> {
        let env_snap = self
            .inner
            .environment
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .as_ref()
            .map(EnvironmentClient::snapshot);
        let session = self.terminal_session();
        let order = self
            .inner
            .pane_order
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();

        let mut pane_summaries = Vec::new();
        if let Some(session) = session {
            for pane_id in order {
                if let Some(pane) = session.pane(&pane_id) {
                    let vm = pane.view_model();
                    pane_summaries.push(PaneSummarySnapshot {
                        pane_id: vm.pane_id,
                        terminal_id: vm.terminal_id,
                        mount_key: pane.mount_key(),
                        title: vm.title,
                        cols: vm.cols,
                        rows: vm.rows,
                        visible: vm.visible,
                        focused: vm.focused,
                        control_state: vm.control_state.to_owned(),
                        input_gated: vm.input_gated,
                        other_holder: vm.other_holder.unwrap_or_default(),
                        viewers: vm
                            .viewers
                            .iter()
                            .map(|v| v.display_name().to_owned())
                            .collect(),
                        viewer_presence_label: vm.viewer_presence_label.unwrap_or_default(),
                        scrollback_rows_from_bottom: vm.scrollback_rows_from_bottom,
                        at_bottom: vm.at_bottom,
                        history_boundary: history_boundary_label(vm.history_boundary).to_owned(),
                        search_open: vm.search.open,
                        search_query: vm.search.query,
                        search_case_sensitive: vm.search.case_sensitive,
                        search_match_total: u32::try_from(vm.search.total_matches)
                            .unwrap_or(u32::MAX),
                        search_active_index: u32::try_from(vm.search.active_index_1based)
                            .unwrap_or(u32::MAX),
                        font_family: vm.font_family,
                        font_size_px: vm.font_size_px,
                        password_input: vm.password_input,
                        keyboard_access: vm.keyboard_access.to_owned(),
                        is_remote_machine: vm.is_remote_machine,
                        kitty_placement_count: u32::try_from(vm.kitty_placement_count)
                            .unwrap_or(u32::MAX),
                    });
                }
            }
        }

        let settings = self.inner.interactions.settings();
        let secure = self.inner.interactions.secure_input_snapshot();

        self.inner.store.update_workbench(|snap| {
            if let Some(env_snap) = env_snap {
                env_snap.state_label.clone_into(&mut snap.connection_state);
                snap.environment_id = env_snap.environment_id;
                snap.daemon_pid = env_snap.daemon_pid;
            }
            snap.terminal_font_family = settings.font_family;
            snap.terminal_font_size_px = saturating_u16(settings.font_size_px.round());
            snap.terminal_option_as_alt = settings.option_as_alt;
            snap.terminal_color_scheme = settings.color_scheme;
            snap.terminal_copy_on_select = settings.copy_on_select;
            snap.secure_keyboard_entry_manual = settings.secure_keyboard_entry_manual;
            snap.secure_keyboard_entry = secure.os_active;
            snap.panes = pane_summaries;
        })
    }
}

/// Name of a Computer in a message; this one can still be without a name.
pub(crate) const fn computer_label(name: &str) -> &str {
    if name.is_empty() {
        "This computer"
    } else {
        name
    }
}

/// Why a Computer cannot be reached, and what to do next.
pub(crate) fn computer_offline(name: &str) -> String {
    let name = computer_label(name);
    format!("{name} is offline. Check that it is on and connected, then try again.")
}

fn target_offline(catalog: &EnvironmentCatalog, core_id: Option<&str>) -> String {
    match core_id.and_then(|id| catalog.targets.iter().find(|target| target.id == id)) {
        Some(target) if target.is_remote_machine() => format!(
            "{} is offline. Check that {} can reach it, then try again.",
            target.name, catalog.name
        ),
        None if core_id.is_some() => format!(
            "This remote machine is no longer reachable from {}. Reconnect it, then try again.",
            catalog.name
        ),
        _ => format!(
            "herdr-core is not running on {}. Start it there, then try again.",
            catalog.name
        ),
    }
}

fn should_manage_daemon() -> bool {
    std::env::var("SIGO_MANAGE_HOST_DAEMON").as_deref() != Ok("0")
        && std::env::var("SIGO_DESKTOP_DAEMON_MODE").as_deref() != Ok("external")
}

fn recover_registered_service(state_dir: &Path, refused: bool) -> Result<bool, ShellError> {
    let recover = || {
        let registration = daemon_registration(state_dir)?;
        if !has_service_definition(&registration)? {
            return Ok(false);
        }
        match query_service_status(&registration)?.state {
            ServiceState::Running if refused => {
                restart_service(&registration)?;
            }
            ServiceState::Stopped => {
                start_service(&registration)?;
            }
            _ => {}
        }
        Ok(true)
    };
    recover().map_err(|err: sigo_host_core::ServiceError| {
        tracing::warn!(error = %err, "could not recover registered Host daemon");
        ShellError::Workbench(String::from(
            "Could not start the computer service. Try again.",
        ))
    })
}

/// Bridge label for the top of local history; empty while the view is anywhere else.
fn history_boundary_label(boundary: Option<HistoryBoundary>) -> &'static str {
    boundary.map_or("", HistoryBoundary::label)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bundled_runtime::testing::FakeRuntime;

    #[cfg(target_os = "macos")]
    #[test]
    fn a_replaced_view_that_ends_late_does_not_report_the_pane_as_not_drawn() {
        let metrics = PaneRenderMetrics::default();
        metrics.record_thread_spawn();
        metrics.record_thread_spawn();
        metrics.record_thread_exit();
        assert!(metrics.render_thread_alive());
        metrics.record_thread_exit();
        assert!(!metrics.render_thread_alive());
    }

    #[tokio::test]
    async fn the_own_core_of_another_computer_opens_and_is_no_remote_machine() {
        let other = crate::fake_host::FakeHost::connect("env-remote").await;
        let computer = ReachableComputer {
            env: other.client,
            own_computer: false,
            name: String::from("vps-tokyo"),
        };
        let workbench = WorkbenchManager::new(ShellStore::new());
        let (core, _) = workbench.layout_target(computer, None).await.unwrap();
        assert_eq!(core.core_id, "core-1");
        assert!(!core.machine_target);
    }

    #[tokio::test]
    async fn connecting_never_starts_a_runtime_that_fails_verification() {
        let fake = FakeRuntime::new("exec sleep 30");
        let workbench = WorkbenchManager::with_runtime(
            ShellStore::new(),
            BundledRuntime::enforcing(fake.executable(), |_| false),
        );
        let result = workbench
            .start_managed_daemon(&fake.state_dir(), &CancellationToken::new())
            .await;
        assert!(
            matches!(&result, Err(ShellError::Workbench(message)) if message.contains("Reinstall Sigo")),
            "{result:?}"
        );
        assert!(workbench.managed_daemon_pid().is_none());
        assert!(workbench.bundled_runtime().is_rejected());
        assert_eq!(fake.recorded(), None);
    }

    #[tokio::test]
    async fn connecting_starts_a_runtime_that_passes_verification() {
        let fake = FakeRuntime::new("exec sleep 30");
        let workbench = WorkbenchManager::with_runtime(
            ShellStore::new(),
            BundledRuntime::enforcing(fake.executable(), |_| true),
        );
        workbench
            .start_managed_daemon(&fake.state_dir(), &CancellationToken::new())
            .await
            .expect("a trusted runtime starts");
        assert_eq!(fake.wait_recorded().await, "desktop daemon run");
        workbench.stop_managed_daemon_only().await;
    }

    #[tokio::test]
    async fn going_offline_supersedes_a_queued_connection() {
        let workbench = WorkbenchManager::new(ShellStore::new());
        let state_dir = std::env::temp_dir().join(format!("sigo-offline-{}", uuid::Uuid::new_v4()));
        let guard = workbench.inner.local_connect.lock().await;
        let connect = workbench.dispatch_intent_async(ShellIntent::ConnectLocal {
            state_dir: Some(state_dir.to_string_lossy().into_owned()),
        });
        let stop = workbench.stop_managed_daemon_only();
        tokio::pin!(connect, stop);
        tokio::select! {
            biased;
            _ = &mut connect => panic!("connection ran before obtaining the lock"),
            () = &mut stop => panic!("offline teardown ran before obtaining the lock"),
            () = tokio::task::yield_now() => {}
        }
        drop(guard);
        let (connection, ()) = tokio::join!(connect, stop);
        assert!(
            matches!(connection, Err(ShellError::Workbench(message)) if message == "Computer offline")
        );
        assert!(workbench.active_environment().is_none());
        assert!(workbench.managed_daemon_pid().is_none());
        assert!(!state_dir.exists());
    }
}
