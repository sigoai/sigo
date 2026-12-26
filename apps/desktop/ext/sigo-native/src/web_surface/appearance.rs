use super::{
    Arc, MutexGuard, PageZoom, PageZoomLevel, WebSurfaceController, WebSurfaceInner,
    persist_appearance,
};

impl WebSurfaceController {
    /// Zooms the Web content a page or Peek shows. Returns `false` when none is visible.
    pub fn zoom_page(&self, zoom: PageZoom) -> bool {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if !guard.snapshot.presentation.shows_web() {
            return false;
        }
        let next = guard.page_zoom.after(zoom);
        if next != guard.page_zoom {
            guard.page_zoom = next;
            self.publish_locked(&mut guard);
            // Queued under the lock, so the view receives the levels in order.
            #[cfg(target_os = "macos")]
            crate::appkit::webview::set_page_zoom(next);
            self.save_appearance(guard);
        }
        true
    }

    /// Writes `appearance.json` off the calling thread, which can be AppKit's (ADR-0087 section 9).
    /// Each write takes the values of its own time, so the last one on disk is the newest.
    pub(super) fn save_appearance(&self, guard: MutexGuard<'_, WebSurfaceInner>) {
        let spawner = guard.spawner.clone();
        drop(guard);
        let inner = Arc::clone(&self.inner);
        let writing = Arc::clone(&self.appearance_write);
        let write = move || {
            let _writing = writing
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let (data_dir, theme, density, page_zoom) = {
                let inner = inner
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                (
                    inner.data_dir.clone(),
                    inner.snapshot.theme.clone(),
                    inner.snapshot.density.clone(),
                    inner.page_zoom,
                )
            };
            persist_appearance(&data_dir, &theme, &density, page_zoom);
        };
        match spawner {
            Some(_) => {
                if let Err(err) = self.appearance.try_submit(write)
                    && err.kind() != std::io::ErrorKind::WouldBlock
                {
                    tracing::warn!(%err, "could not save appearance");
                }
            }
            // Before `start_watchers`, when no window is open yet.
            None => write(),
        }
    }

    /// The current zoom, for a Web view that is being built.
    #[cfg(target_os = "macos")]
    pub(crate) fn page_zoom(&self) -> PageZoomLevel {
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .page_zoom
    }
}
