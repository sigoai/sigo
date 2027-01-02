//! Narrow input and presentation ports. Factories retain only weak callback targets.

use super::pane::viewport::PaneViewport;
use super::webview::policy::WebOriginMode;
use sigo_command_client::TerminalKeyRoute;
use sigo_layout_client::{SolvedLayoutGeometry, SplitDirection, StageSize};
use sigo_shell_client::FileAnswer;
use sigo_shell_client::explainer_ready::CursorLine;
use sigo_terminal_client::{LinkTarget, TerminalPane};
use sigo_types::id::{AccountId, PaneId, SplitId};
use sigo_web_surface_client::{PageZoom, PageZoomLevel, WebHostFailure};
use std::sync::{Arc, Mutex, OnceLock, PoisonError, Weak};

pub(crate) trait FrameMetrics: Send + Sync {
    fn record_present(&self, elapsed_us: u32);
    fn record_cursor_line(&self, line: CursorLine);
    fn record_viewport(&self, viewport: PaneViewport);
    fn record_mount(&self);
    fn record_thread_spawn(&self);
    fn record_thread_exit(&self);
}

pub(crate) struct Attachment {
    pub pane: Arc<TerminalPane>,
    pub metrics: Arc<dyn FrameMetrics>,
    pub runtime: tokio::runtime::Handle,
}

pub(crate) trait PanePort: Send + Sync {
    fn pane(&self, id: &PaneId) -> Option<Arc<TerminalPane>>;
    fn attach(&self, id: &PaneId) -> Option<Attachment>;
    fn fit_locked(&self) -> bool;
    fn sync_security(&self, focused: bool, password: bool);
    fn sync_snapshot(&self);
    fn activate_link(&self, pane: &TerminalPane, target: LinkTarget);
    /// Asks the terminal's computer whether it has `file`. `answer` runs on any thread
    /// and gets `None` when the computer could not be asked.
    fn check_file(&self, pane: &TerminalPane, file: LinkTarget, answer: FileAnswer);
    fn drop_files(&self, pane: &TerminalPane, paths: &[std::path::PathBuf]) -> bool;
    fn copy(&self, pane: &TerminalPane, selection_changed: bool) -> bool;
    fn paste(&self, pane: &TerminalPane);
    fn step_font(&self, direction: i8);
    fn route_key(&self, stroke: &str, searching: bool) -> TerminalKeyRoute;
    fn command(&self, action: String);
}

pub(crate) trait ScratchPort: Send + Sync {
    fn native_focus(&self, pane: &PaneId);
    fn capture_current(&self, generation: u64) -> bool;
    fn text(&self, generation: u64, text: &str);
    fn paste(&self, generation: u64);
    fn wants_focus(&self, pane: &PaneId) -> bool;
    fn open_as_pane(&self, source: Option<&PaneId>) -> bool;
}

pub(crate) trait DividerDrag {
    fn update(&mut self, delta: f64) -> SolvedLayoutGeometry;
    fn finish(self: Box<Self>, done: Box<dyn FnOnce(Option<SolvedLayoutGeometry>) + Send>);
}

pub(crate) trait LayoutPort: Send + Sync {
    fn focus_terminal(&self, pane: &PaneId);
    fn selected_pane(&self) -> Option<PaneId>;
    fn pending_text_owner(&self, pane: &TerminalPane) -> Option<(PaneId, bool)>;
    fn commit_pending_text(&self, id: &PaneId, text: &str, pane: &TerminalPane, secure: bool);
    fn blocks_pending_input(&self, pane: &PaneId) -> bool;
    fn full_screen(&self, enabled: bool);
    fn record_resize(&self);
    fn equalize(&self, split: SplitId);
    fn begin_drag(
        &self,
        split: &SplitId,
        index: usize,
        size: StageSize,
    ) -> Option<Box<dyn DividerDrag>>;
    fn resizing(&self) -> bool;
    fn resize_geometry(&self, size: StageSize) -> Option<(PaneId, SolvedLayoutGeometry)>;
    fn step_resize(&self, direction: SplitDirection);
    fn finish_resize(&self);
    fn cancel_resize(&self);
}

pub(crate) struct WebConfiguration {
    pub origin: WebOriginMode,
    pub service: String,
    pub zoom: PageZoomLevel,
    pub store_uuid: Option<String>,
}

pub(crate) trait WebSession: Send + Sync {
    fn configuration(&self) -> Result<WebConfiguration, WebHostFailure>;
    fn current(&self, generation: u64) -> bool;
    fn mounted(&self, mounted: bool);
    fn unmounted(&self);
    fn failed(&self, generation: u64, reason: WebHostFailure);
    fn store_wiped(&self, account: AccountId, uuid: String);
    fn after(&self, delay: std::time::Duration, task: Box<dyn FnOnce() + Send>);
}

pub(crate) trait WebPort: Send + Sync {
    fn zoom(&self, zoom: PageZoom) -> bool;
    fn focus(&self, demand: bool);
    fn dialog_visible(&self) -> bool;
    /// The window has a place for the page now.
    fn mounted(&self);
    fn unmounted(&self);
    fn blocked_bridge(&self, origin: &str);
    fn bridge_frame(&self, generation: u64, frame: String);
    fn open_external(&self, url: &str);
    fn open_link(&self, url: &str);
    fn blocked_navigation(&self, url: &str);
    fn loaded(&self, url: &str, title: &str);
    fn terminated(&self, generation: u64);
    fn failed(&self, generation: u64, reason: WebHostFailure);
    fn submit_asset(&self, job: Box<dyn FnOnce() + Send>) -> bool;
}

pub(crate) struct Ports {
    pub pane: Weak<dyn PanePort>,
    pub scratch: Weak<dyn ScratchPort>,
    pub layout: Weak<dyn LayoutPort>,
    pub web: Weak<dyn WebPort>,
}

/// The macOS backend installs its factories before NSH enters the module runtime.
/// This one-shot rendezvous is consumed by the first owner, on whatever thread builds it: headless
/// tests build the owner while their main thread runs no queue, so it must not wait for that one.
#[derive(Clone, Default)]
pub(crate) struct Registration(Arc<OnceLock<Ports>>);

static WAITING: Mutex<Option<Weak<OnceLock<Ports>>>> = Mutex::new(None);

impl Registration {
    pub(crate) fn register() -> Self {
        let registration = Self::default();
        *WAITING.lock().unwrap_or_else(PoisonError::into_inner) =
            Some(Arc::downgrade(&registration.0));
        registration
    }

    pub(crate) fn pane(&self) -> Option<Arc<dyn PanePort>> {
        self.0.get()?.pane.upgrade()
    }

    pub(crate) fn layout(&self) -> Option<Arc<dyn LayoutPort>> {
        self.0.get()?.layout.upgrade()
    }

    pub(crate) fn scratch(&self) -> Option<Arc<dyn ScratchPort>> {
        self.0.get()?.scratch.upgrade()
    }

    pub(crate) fn web(&self) -> Option<Arc<dyn WebPort>> {
        self.0.get()?.web.upgrade()
    }
}

pub(crate) fn install(ports: Ports) {
    let slot = WAITING
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take()
        .and_then(|slot| slot.upgrade());
    if let Some(slot) = slot {
        let _ = slot.set(ports);
    }
}
