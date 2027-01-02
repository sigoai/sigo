//! Adapts narrow AppKit callbacks to the current application owner.

use super::CompositionRoot;
use crate::appkit::pane::viewport::PaneViewport;
use crate::appkit::ports::{
    self, Attachment, DividerDrag, FrameMetrics, LayoutPort, PanePort, Ports, ScratchPort, WebPort,
};
use crate::layout::{LayoutController, NativeDividerDrag};
use crate::runtime::RuntimeSpawner;
use crate::workbench::PaneRenderMetrics;
use sigo_command_client::TerminalKeyRoute;
use sigo_layout_client::{SolvedLayoutGeometry, SplitDirection, StageSize};
use sigo_shell_client::{FileAnswer, explainer_ready::CursorLine};
use sigo_terminal_client::{LinkTarget, TerminalPane};
use sigo_types::id::{PaneId, SplitId};
use sigo_web_surface_client::{PageZoom, WebHostFailure};
use std::sync::{Arc, Weak};

pub(super) fn install(root: &Arc<CompositionRoot>) {
    let owner = Arc::downgrade(root);
    ports::install(Ports {
        pane: Weak::<CompositionRoot>::clone(&owner),
        layout: Weak::<CompositionRoot>::clone(&owner),
        scratch: Weak::<CompositionRoot>::clone(&owner),
        web: owner,
    });
}

impl FrameMetrics for PaneRenderMetrics {
    fn record_present(&self, elapsed_us: u32) {
        self.record_present(elapsed_us);
    }
    fn record_cursor_line(&self, line: CursorLine) {
        self.record_cursor_line(line);
    }
    fn record_viewport(&self, viewport: PaneViewport) {
        self.record_viewport(viewport);
    }
    fn record_mount(&self) {
        self.record_mount();
    }
    fn record_thread_spawn(&self) {
        self.record_thread_spawn();
    }
    fn record_thread_exit(&self) {
        self.record_thread_exit();
    }
}

impl PanePort for CompositionRoot {
    fn pane(&self, id: &PaneId) -> Option<Arc<TerminalPane>> {
        self.workbench.terminal_pane(id)
    }

    fn attach(&self, id: &PaneId) -> Option<Attachment> {
        Some(Attachment {
            pane: self.pane(id)?,
            metrics: self.workbench.render_metrics(id),
            runtime: self.runtime.handle(),
        })
    }

    fn fit_locked(&self) -> bool {
        self.workbench.is_viewer_fit_locked()
    }

    fn sync_security(&self, focused: bool, password: bool) {
        let _ = self
            .workbench
            .interactions()
            .sync_pane_security(focused, password);
    }

    fn sync_snapshot(&self) {
        let _ = self.workbench.sync_snapshot();
    }

    fn activate_link(&self, pane: &TerminalPane, target: LinkTarget) {
        let _ = self.workbench.activate_pane_link(pane, target);
    }

    fn check_file(&self, pane: &TerminalPane, file: LinkTarget, answer: FileAnswer) {
        let terminal = pane.address().clone();
        self.files
            .projection()
            .check_terminal_file(terminal, file, answer);
    }

    fn drop_files(&self, pane: &TerminalPane, paths: &[std::path::PathBuf]) -> bool {
        self.workbench.drop_files_onto_pane(pane, paths).is_ok()
    }

    fn copy(&self, pane: &TerminalPane, selection_changed: bool) -> bool {
        let interactions = self.workbench.interactions();
        (!selection_changed || interactions.settings().copy_on_select)
            && interactions.copy_selection(pane).is_some()
    }

    fn paste(&self, pane: &TerminalPane) {
        if let Err(error) = self.workbench.paste_into_pane(pane) {
            tracing::warn!(%error, "terminal paste failed");
        }
    }

    fn step_font(&self, direction: i8) {
        let _ = self.workbench.step_terminal_font_size(direction);
    }

    fn route_key(&self, stroke: &str, searching: bool) -> TerminalKeyRoute {
        self.shortcuts.terminal_key_route(stroke, searching)
    }

    fn command(&self, action: String) {
        self.shortcuts.request_terminal_command(action);
    }
}

impl ScratchPort for CompositionRoot {
    fn native_focus(&self, pane: &PaneId) {
        self.scratch.owner.native_focus(pane);
    }

    fn capture_current(&self, generation: u64) -> bool {
        self.scratch.owner.snapshot().capture_current(generation)
    }

    fn text(&self, generation: u64, text: &str) {
        if let Some(target) = self.scratch.owner.capture_target(generation) {
            let _ = self.scratch.owner.native_input(target, text.to_owned());
        }
    }

    fn paste(&self, generation: u64) {
        if let Some(target) = self.scratch.owner.capture_target(generation) {
            let owner = self.scratch.owner.clone();
            self.runtime.spawn_tracked(async move {
                let _ = owner.paste(Some(target)).await;
            });
        }
    }

    fn wants_focus(&self, pane: &PaneId) -> bool {
        let snapshot = self.scratch.owner.snapshot();
        snapshot.pane_id == *pane && snapshot.owns_focus()
    }

    fn open_as_pane(&self, source: Option<&PaneId>) -> bool {
        if !self.scratch.owner.snapshot().can_open_as_pane(source) {
            return false;
        }
        let owner = self.scratch.owner.clone();
        self.runtime.spawn_tracked(async move {
            let _ = owner.open_as_pane().await;
        });
        true
    }
}

struct DividerSession {
    layout: LayoutController,
    spawner: RuntimeSpawner,
    drag: NativeDividerDrag,
}

impl DividerDrag for DividerSession {
    fn update(&mut self, delta: f64) -> SolvedLayoutGeometry {
        self.drag.update(delta)
    }

    fn finish(self: Box<Self>, done: Box<dyn FnOnce(Option<SolvedLayoutGeometry>) + Send>) {
        let Self {
            layout,
            spawner,
            drag,
        } = *self;
        spawner.spawn_tracked(async move {
            layout.finish_native_divider_drag(&drag).await;
            done(layout.settled_divider_geometry(&drag));
        });
    }
}

impl LayoutPort for CompositionRoot {
    fn focus_terminal(&self, pane: &PaneId) {
        self.layout.focus_native_terminal(pane);
    }

    fn selected_pane(&self) -> Option<PaneId> {
        let scratch = self.scratch.snapshot();
        if scratch.open
            && (scratch.phase == crate::bindings::scratch::snapshot::ScratchPhase::Opening
                || crate::scratch::owns_scratch_focus(&scratch.focus_target))
            || self.web_surface.snapshot().presentation
                != crate::web_surface::WebSurfacePresentation::Workbench
        {
            return None;
        }
        self.layout.selected_pane()
    }

    fn pending_text_owner(&self, pane: &TerminalPane) -> Option<(PaneId, bool)> {
        let id = self.layout.pending_text_owner(pane.pane_id())?;
        Some((id, self.layout.pending_text_is_secure(pane)))
    }

    fn commit_pending_text(&self, id: &PaneId, text: &str, pane: &TerminalPane, secure: bool) {
        self.layout.commit_pending_text(id, text, pane, secure);
    }

    fn blocks_pending_input(&self, pane: &PaneId) -> bool {
        self.layout.blocks_pending_pane_input(pane)
    }

    fn full_screen(&self, enabled: bool) {
        self.layout.set_full_screen_from_window(enabled);
    }

    fn record_resize(&self) {
        let _ = self.layout.record_live_resize_present();
    }

    fn equalize(&self, split: SplitId) {
        self.layout
            .handle_native_divider_double_click(split, &self.runtime.spawner());
    }

    fn begin_drag(
        &self,
        split: &SplitId,
        index: usize,
        size: StageSize,
    ) -> Option<Box<dyn DividerDrag>> {
        Some(Box::new(DividerSession {
            layout: self.layout.clone(),
            spawner: self.runtime.spawner(),
            drag: self.layout.begin_native_divider_drag(split, index, size)?,
        }))
    }

    fn resizing(&self) -> bool {
        self.layout.is_resizing_pane()
    }

    fn resize_geometry(&self, size: StageSize) -> Option<(PaneId, SolvedLayoutGeometry)> {
        self.layout.pane_resize_geometry(size)
    }

    fn step_resize(&self, direction: SplitDirection) {
        self.layout.step_pane_resize(direction);
    }

    fn finish_resize(&self) {
        self.layout.finish_pane_resize(&self.runtime.spawner());
    }

    fn cancel_resize(&self) {
        self.layout.cancel_pane_resize();
    }
}

impl WebPort for CompositionRoot {
    fn zoom(&self, zoom: PageZoom) -> bool {
        self.shortcuts.snapshot().diagnostic.focused || self.web_surface.zoom_page(zoom)
    }

    fn focus(&self, demand: bool) {
        if demand {
            self.web_surface.demand_host();
        }
        let surface = self.web_surface.clone();
        self.runtime.spawn_tracked(async move {
            surface.focus_reported_page().await;
        });
    }

    fn dialog_visible(&self) -> bool {
        self.web_surface.snapshot().dialog
    }
    fn mounted(&self) {
        self.web_surface.send_kept_messages();
    }
    fn unmounted(&self) {
        self.web_surface.on_host_unmounted();
    }
    fn blocked_bridge(&self, origin: &str) {
        self.web_surface.record_blocked_bridge(origin);
    }

    fn bridge_frame(&self, generation: u64, frame: String) {
        self.web_surface.handle_incoming_bridge_frame_b64(
            &self.runtime.spawner(),
            generation,
            frame,
        );
    }

    fn open_external(&self, url: &str) {
        let _ = self.web_surface.handle_external_navigation(url);
    }
    fn open_link(&self, url: &str) {
        let _ = self.web_surface.handle_link_click(url);
    }
    fn blocked_navigation(&self, url: &str) {
        self.web_surface.record_blocked_navigation(url);
    }
    fn loaded(&self, url: &str, title: &str) {
        self.web_surface.on_navigation_finished(url, title);
    }
    fn terminated(&self, generation: u64) {
        self.web_surface.on_content_process_terminated(generation);
    }
    fn failed(&self, generation: u64, reason: WebHostFailure) {
        self.web_surface.on_load_failed(generation, reason);
    }

    fn submit_asset(&self, job: Box<dyn FnOnce() + Send>) -> bool {
        self.web_surface.assets.try_submit(job).is_ok()
    }
}
