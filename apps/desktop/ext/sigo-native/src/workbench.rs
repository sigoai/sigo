//! NSH and AppKit adapters for the shell client's Workbench controller.

mod commands;
mod snapshot;
#[cfg(target_os = "macos")]
use crate::appkit::pane::viewport::PaneViewport;
use crate::binding_id::OptionalJsId;
use crate::bundled_runtime::BundledRuntime;
use crate::runtime::ShellRuntime;
use crate::state::{PaneGridSnapshot, PaneMetricsSnapshot, ShellError, ShellSnapshot, ShellStore};
use crate::terminal_interactions::{
    DropOutcome, LinkActivationOutcome, PasteOutcome, TerminalInteractionController,
};
#[cfg(feature = "automation")]
use serde_json::{Value, json};
use sigo_environment_client::{
    ChannelError, DaemonDiagnostics, DaemonStatus, EnvironmentCatalog, EnvironmentClient,
    EnvironmentClientError, FilesTarget, HelloInfo, SocketEndpoint, WindowDemand, WindowForeground,
    default_local_state_dir, resolve_local_socket_endpoint,
};
#[cfg(test)]
use sigo_environment_client::{ComputerOrigin, CoreLocation};
pub use sigo_environment_client::{ConnectedCoreHandle, ReachableComputer};
pub use sigo_shell_client::workbench::{ActiveCatalog, computer_label, computer_offline};
use sigo_shell_client::workbench::{MountPane, Workbench, WorkbenchError};
use sigo_terminal_client::{LinkTarget, TerminalAddress, TerminalPane};
use sigo_types::id::{CoreId, EnvironmentId, PaneId, TerminalId};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use tokio::sync::watch;

impl From<WorkbenchError> for ShellError {
    fn from(error: WorkbenchError) -> Self {
        match error {
            WorkbenchError::PaneNotFound(id) => Self::PaneNotFound(id.to_string()),
            WorkbenchError::Notice(message) | WorkbenchError::ComputerOffline { message, .. } => {
                Self::Notice(message)
            }
            WorkbenchError::InvalidCreation | WorkbenchError::InvalidPane => {
                Self::InvalidIntent(error.to_string())
            }
            error => Self::Workbench(error.to_string()),
        }
    }
}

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

type FilePeekListener = Arc<dyn Fn(&crate::terminal_interactions::FilePeekState) + Send + Sync>;

struct WorkbenchInner {
    store: ShellStore,
    client: Workbench,
    render_metrics: RwLock<BTreeMap<PaneId, Arc<PaneRenderMetrics>>>,
    bundled_runtime: BundledRuntime,
    viewer_fit_locked: AtomicBool,
    file_peek_listener: RwLock<Option<FilePeekListener>>,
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
        Self::with_runtime(store, crate::bundled_runtime::from_build())
    }

    pub(crate) fn with_runtime(store: ShellStore, bundled_runtime: BundledRuntime) -> Self {
        let initial_dir = default_local_state_dir();
        let interactions = crate::terminal_interactions::controller(&initial_dir, store.clone());
        let client = Workbench::new(
            initial_dir,
            interactions,
            !crate::login_item::detect_started_hidden(),
            |id| {
                id.as_str() == crate::layout::PEEK_PANE_ID || crate::scratch::is_scratch_pane_id(id)
            },
        );
        let wb = Self {
            inner: Arc::new(WorkbenchInner {
                store,
                client,
                render_metrics: RwLock::new(BTreeMap::new()),
                bundled_runtime,
                viewer_fit_locked: AtomicBool::new(false),
                file_peek_listener: RwLock::new(None),
            }),
        };
        let _ = wb.sync_store_snapshot();
        wb
    }

    /// The bundled `sigo` runtime. Every process Desktop starts from it goes through this handle.
    pub(crate) fn bundled_runtime(&self) -> &BundledRuntime {
        &self.inner.bundled_runtime
    }

    /// Returns the terminal interaction controller (clipboard, settings, File Peek, Secure Input).
    #[must_use]
    pub fn interactions(&self) -> &TerminalInteractionController {
        self.inner.client.interactions()
    }

    /// Returns the shared workbench window demand owner (`ADR-0093`, `SIGO-1146`).
    #[must_use]
    pub fn window_demand(&self) -> WindowDemand {
        self.inner.client.window_demand()
    }

    /// Returns whether the workbench window is in front of the user (SIGO-1202).
    #[must_use]
    pub fn window_foreground(&self) -> WindowForeground {
        self.inner.client.window_foreground()
    }

    pub async fn pause_window_work(&self) {
        self.inner.client.pause_window_work().await;
    }

    pub async fn resume_window_work(&self) -> Result<(), ShellError> {
        Ok(self.inner.client.resume_window_work().await?)
    }

    pub fn start_window_work_watcher(&self, runtime: &ShellRuntime) {
        let client = self.inner.client.clone();
        let shutdown = runtime.shutdown_token();
        runtime.spawn_tracked(async move { client.watch_window(shutdown).await });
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
        let outcome = self
            .interactions()
            .paste_into_pane(pane)
            .map_err(WorkbenchError::from)?;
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
        let outcome = self
            .interactions()
            .handle_file_drop(pane, paths)
            .map_err(WorkbenchError::from)?;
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
            let state = self.interactions().file_peek();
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
            .interactions()
            .activate_link(pane, target)
            .map_err(WorkbenchError::from)?;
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
        let font = self.interactions().set_font(family, size_px);
        self.inner.client.apply_font(&font);
        self.sync_store_snapshot()
    }

    /// Steps terminal font size across every mounted pane (`+1` zoom in, `-1` zoom out, `0` reset).
    pub fn step_terminal_font_size(&self, direction: i8) -> Result<ShellSnapshot, ShellError> {
        let font = self.interactions().step_font_size(direction);
        self.inner.client.apply_font(&font);
        self.sync_store_snapshot()
    }

    /// Updates macOS Option-as-Alt mode across every mounted pane (`DP-102`).
    pub fn set_terminal_option_as_alt(&self, raw_mode: &str) -> Result<ShellSnapshot, ShellError> {
        let mode = self.interactions().set_option_as_alt(raw_mode);
        self.inner.client.apply_option_as_alt(mode);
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
        self.inner.client.subscribe_connected_core()
    }

    /// Subscribes to active Environment bindings (initial connect, replacement, or offline teardown).
    #[must_use]
    pub fn subscribe_environment(&self) -> watch::Receiver<Option<EnvironmentClient>> {
        self.inner.client.subscribe_environment()
    }

    /// Changes when another Sigo takes the place of this Computer in the Account, or it gets it back.
    pub(crate) fn subscribe_superseded(&self) -> watch::Receiver<bool> {
        self.inner.client.subscribe_superseded()
    }

    pub(crate) fn observe_superseded(&self, superseded: bool) {
        self.inner.client.observe_superseded(superseded);
    }

    /// Returns the currently connected Environment + core handle, if any.
    #[must_use]
    pub fn connected_core(&self) -> Option<ConnectedCoreHandle> {
        self.inner.client.connected_core()
    }

    /// Environment and core of the current layout scene, for Files requests started by the window.
    pub fn files_target(&self) -> Result<FilesTarget, EnvironmentClientError> {
        let handle = self
            .connected_core()
            .ok_or(EnvironmentClientError::Channel(ChannelError::NotConnected))?;
        FilesTarget::new(handle.environment_id, handle.core_id)
    }

    /// Whether `core_id` is known to run on this Mac and not on a Remote machine reached from it.
    #[must_use]
    pub fn is_local_core(&self, core_id: &CoreId) -> bool {
        self.connected_core().is_some_and(|handle| {
            handle.origin.is_local() && !handle.location.is_machine() && &handle.core_id == core_id
        })
    }

    /// Installs a connected Environment and selected core without a Host daemon.
    #[cfg(test)]
    pub(crate) fn connect_core_for_test(
        &self,
        env: EnvironmentClient,
        core_id: &CoreId,
        machine_target: bool,
    ) {
        self.bind_environment(env.clone());
        let handle = ConnectedCoreHandle {
            environment_id: env.snapshot().environment_id.unwrap(),
            origin: ComputerOrigin::Local,
            computer_name: String::from("Test computer"),
            env,
            core_id: core_id.clone(),
            location: if machine_target {
                CoreLocation::Machine {
                    name: String::from("box"),
                }
            } else {
                CoreLocation::Own
            },
            state_dir: self.state_dir(),
            epoch: 1,
        };
        self.inner.client.activate_layout_target(handle, None);
    }

    /// Finds a core of `env` that a layout can open now: `core_id`, or its own core when `None`.
    pub(crate) async fn layout_target(
        &self,
        computer: ReachableComputer,
        core_id: Option<&CoreId>,
    ) -> Result<(ConnectedCoreHandle, ActiveCatalog), ShellError> {
        Ok(self.inner.client.layout_target(computer, core_id).await?)
    }

    pub(crate) fn activate_layout_target(
        &self,
        handle: ConnectedCoreHandle,
        catalog: ActiveCatalog,
    ) {
        self.inner
            .client
            .activate_layout_target(handle, Some(catalog));
    }

    pub(crate) fn release_front(&self) {
        self.inner.client.release_front();
    }

    #[must_use]
    pub fn catalog_terminals(&self) -> Vec<(TerminalId, String, String, bool)> {
        self.inner.client.catalog_terminals()
    }

    #[must_use]
    pub fn state_dir(&self) -> PathBuf {
        self.inner.client.state_dir()
    }

    #[must_use]
    pub fn active_environment(&self) -> Option<EnvironmentClient> {
        self.inner.client.local_environment()
    }

    #[cfg(test)]
    pub(crate) fn bind_environment(&self, env: EnvironmentClient) {
        self.inner.client.bind_environment(env);
    }

    #[must_use]
    pub fn local_environment(&self) -> Option<EnvironmentClient> {
        self.inner.client.local_environment()
    }

    pub fn allow_local_connection(&self, allowed: bool) {
        self.inner.client.allow_local_connection(allowed);
    }

    pub fn set_all_pane_input_gated(&self, gated: bool) {
        self.inner.client.set_all_pane_input_gated(gated);
    }

    pub async fn recover_terminal_session(&self) -> Result<(), ShellError> {
        self.inner.client.recover_terminal_session(false).await?;
        let _ = self.sync_store_snapshot();
        Ok(())
    }

    pub async fn remount_terminal_session(&self) -> Result<(), ShellError> {
        self.inner.client.recover_terminal_session(true).await?;
        let _ = self.sync_store_snapshot();
        Ok(())
    }

    pub async fn disconnect_local(&self) {
        self.inner.client.disconnect_local().await;
    }

    pub async fn ensure_local_environment(&self) -> Result<EnvironmentClient, ShellError> {
        let env = self.inner.client.ensure_local_environment().await?;
        let _ = self.sync_store_snapshot();
        Ok(env)
    }

    #[must_use]
    pub fn terminal_pane(&self, pane_id: &PaneId) -> Option<Arc<TerminalPane>> {
        self.inner.client.terminal_pane(pane_id)
    }

    pub(crate) fn pane_showing(&self, address: &TerminalAddress) -> Option<Arc<TerminalPane>> {
        self.inner.client.pane_showing(address)
    }

    pub fn unmount_fallback_panes_for_terminal(&self, terminal_id: &TerminalId) {
        self.inner
            .client
            .unmount_fallback_panes_for_terminal(terminal_id);
    }

    /// Returns (or creates) the shared render metrics record for `pane_id`.
    #[must_use]
    pub fn render_metrics(&self, pane_id: &PaneId) -> Arc<PaneRenderMetrics> {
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

    /// Reads live visible grid text from a mounted terminal pane (or falls back to test hook store).
    pub fn pane_grid_text(&self, pane_id: &PaneId) -> Result<PaneGridSnapshot, ShellError> {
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
    pub fn pane_metrics(&self, pane_id: &PaneId) -> Result<PaneMetricsSnapshot, ShellError> {
        let resolved = self.inner.client.resolve_pane_id(pane_id);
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
                terminal_id: vm.terminal_id.into(),
                cols: vm.cols,
                rows: vm.rows,
                visible: vm.drawn,
                focused: vm.focused,
                control_state: vm.control_state.label().to_owned(),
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
                terminal_id: OptionalJsId::default(),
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
        Err(ShellError::PaneNotFound(pane_id.to_string()))
    }

    /// Executes `EnvironmentService/Hello` via the active `EnvironmentClient`.
    pub async fn daemon_hello(&self) -> Result<HelloInfo, ShellError> {
        let env = self.inner.client.require_env()?;
        env.hello()
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))
    }

    /// Executes `EnvironmentService/Status` via the active `EnvironmentClient`.
    pub async fn daemon_status(&self) -> Result<DaemonStatus, ShellError> {
        let env = self.inner.client.require_env()?;
        let status = env
            .status()
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))?;
        let _ = self.sync_store_snapshot();
        Ok(status)
    }

    /// Executes `EnvironmentService/Diagnostics` via the active `EnvironmentClient`.
    pub async fn daemon_diagnostics(&self) -> Result<DaemonDiagnostics, ShellError> {
        let env = self.inner.client.require_env()?;
        env.diagnostics()
            .await
            .map_err(|err| ShellError::Workbench(err.to_string()))
    }

    /// Executes `WorkbenchService/GetCatalog` via the active `EnvironmentClient`.
    pub async fn daemon_catalog(&self) -> Result<EnvironmentCatalog, ShellError> {
        let env = self.inner.client.require_env()?;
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

    /// Gracefully shuts down terminal streams and the environment connection.
    pub async fn shutdown_async(&self) {
        self.inner.client.shutdown().await;
    }

    pub(crate) async fn has_unopened_connection(&self) -> bool {
        self.inner.client.has_unopened_connection().await
    }

    pub async fn mount_overlay_pane(
        &self,
        pane_id: PaneId,
        terminal_id: TerminalId,
        visible: bool,
    ) -> Result<(), ShellError> {
        self.inner
            .client
            .mount(MountPane {
                pane_id,
                requested_terminal: Some(terminal_id),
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
        environment_id: &EnvironmentId,
        core_id: &CoreId,
        pane_id: PaneId,
        terminal_id: TerminalId,
        visible: bool,
    ) -> Result<(), ShellError> {
        Ok(self
            .inner
            .client
            .mount_layout_pane(environment_id, core_id, pane_id, terminal_id, visible)
            .await?)
    }

    /// Returns the latest shell store snapshot without mutating state.
    pub fn store_snapshot(&self) -> Result<ShellSnapshot, ShellError> {
        self.inner.store.snapshot()
    }

    /// Toggles visibility of a single overlay pane without touching other panes (`DP-112`).
    pub fn set_pane_visibility_quiet(
        &self,
        pane_id: &PaneId,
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
    pub fn unmount_pane_if_present(&self, pane_id: &PaneId) {
        let _ = self.unmount_pane(pane_id);
    }

    /// Focuses `pane_id` across all mounted panes if present.
    pub fn focus_pane_if_present(&self, pane_id: &PaneId) {
        let _ = self.inner.client.focus_pane(pane_id);
    }

    /// Updates visibility of `pane_id` if currently mounted.
    pub fn set_pane_visibility_if_present(&self, pane_id: &PaneId, visible: bool) {
        if let Some(pane) = self.terminal_pane(pane_id) {
            pane.set_visible(visible);
        }
    }

    /// Covers or uncovers the screen of a pane that the layout shows, for example with Chat.
    pub fn set_pane_drawn(&self, pane_id: &PaneId, drawn: bool) {
        if let Some(pane) = self.terminal_pane(pane_id) {
            pane.set_drawn(drawn);
        }
    }

    /// Explicitly takes write control of an `Observing` pane (`SIGO-1056`).
    pub fn take_control_pane(&self, pane_id: &PaneId) -> Result<ShellSnapshot, ShellError> {
        let Some(pane) = self.terminal_pane(pane_id) else {
            return Err(ShellError::PaneNotFound(pane_id.to_string()));
        };
        pane.take_control();
        self.sync_store_snapshot()
    }

    /// The user turned to this pane (opened, selected or focused it): it takes control. Restoring
    /// focus or showing a pane without the user is passive and does not come here (ADR-0095).
    pub fn attend_pane(&self, pane_id: &PaneId) {
        self.inner.client.attend_pane(pane_id);
    }

    /// Releases every mounted terminal pane upon leaving the terminal view (`DP-075`), sending
    /// `UpstreamRecord::Unmount` so connected phones immediately drop `"This computer"` from
    /// viewer presence.
    pub fn leave_terminal_view(&self) -> Result<ShellSnapshot, ShellError> {
        self.inner.client.leave_terminal_view();
        self.sync_store_snapshot()
    }

    /// Returns the aggregated canonical viewer presence label across active panes (decision 0063).
    #[must_use]
    pub fn active_viewers_label(&self) -> Option<String> {
        self.inner.client.active_viewers_label()
    }

    fn unmount_pane(&self, pane_id: &PaneId) -> Result<(), ShellError> {
        let resolved = self.inner.client.unmount_pane(pane_id)?;
        if &resolved != pane_id {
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
        Ok(())
    }

    pub(crate) fn take_input_refusal(&self, visible: &[PaneId]) -> bool {
        self.inner.client.take_input_refusal(visible)
    }
}

/// Bridge label for the top of local history; empty while the view is anywhere else.
#[cfg(test)]
mod tests {
    use super::*;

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
            origin: ComputerOrigin::Remote,
            name: String::from("vps-tokyo"),
        };
        let workbench = WorkbenchManager::new(ShellStore::new());
        let (core, _) = workbench.layout_target(computer, None).await.unwrap();
        assert_eq!(core.core_id.as_str(), "core-1");
        assert!(!core.location.is_machine());
    }
}
