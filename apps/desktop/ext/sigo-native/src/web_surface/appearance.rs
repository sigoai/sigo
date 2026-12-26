use super::{Arc, MutexGuard, PageZoom, WebSurfaceController, WebSurfaceInner, persist_appearance};

use super::{
    BridgeDensityPreference, BridgeOutgoing, BridgeThemePreference, LayoutShellIntent, ShellIntent,
    ThemeMode, WebSurfaceSnapshot, resolve_theme,
};

impl WebSurfaceController {
    pub(super) fn save_web_shortcuts(&self, preferences_json: &str) {
        let result = serde_json::from_str(preferences_json)
            .map_err(|err| crate::ShortcutError::InvalidPreferences(err.to_string()))
            .and_then(|preferences| self.shortcuts.save_preferences(preferences));
        if let Err(err) = result {
            tracing::warn!(error = %err, "rejected shortcut update from Web surface");
        }
    }

    /// Updates theme, density, and/or reduced motion from either native shell or Web surface,
    /// persists to disk (`DP-118`), updates native `LayoutController` theme, and broadcasts
    /// `SyncPreferences` to the embedded Web surface.
    pub async fn set_appearance(
        &self,
        theme: Option<BridgeThemePreference>,
        density: Option<BridgeDensityPreference>,
        reduced_motion: Option<bool>,
    ) -> WebSurfaceSnapshot {
        let (next_theme, next_density, next_reduced, resolved, snap, projection) = {
            let Ok(mut guard) = self.inner.lock() else {
                return self.snapshot();
            };
            if let Some(t) = theme
                && t != BridgeThemePreference::Unspecified
            {
                t.as_str().clone_into(&mut guard.snapshot.theme);
                resolve_theme(&guard.snapshot.theme).clone_into(&mut guard.snapshot.resolved_theme);
            }
            if let Some(d) = density
                && d != BridgeDensityPreference::Unspecified
            {
                d.as_str().clone_into(&mut guard.snapshot.density);
            }
            if let Some(rm) = reduced_motion {
                guard.snapshot.reduced_motion = rm;
            }
            let next_theme = BridgeThemePreference::parse(&guard.snapshot.theme);
            let next_density = BridgeDensityPreference::parse(&guard.snapshot.density);
            let next_reduced = guard.snapshot.reduced_motion;
            let resolved = guard.snapshot.resolved_theme.clone();
            let snap = self.publish_locked(&mut guard);
            let projection = guard.projection.clone();
            self.save_appearance(guard);
            (
                next_theme,
                next_density,
                next_reduced,
                resolved,
                snap,
                projection,
            )
        };
        if let Some(proj) = projection {
            proj.set_appearance(&snap.theme, &snap.resolved_theme, &snap.density);
        }

        if let Some(rm) = reduced_motion {
            let _ = self
                .store
                .dispatch(ShellIntent::SetReducedMotion { enabled: rm });
        }
        let layout_theme = if resolved == "light" {
            ThemeMode::Light
        } else {
            ThemeMode::Dark
        };
        let _ = self
            .layout
            .dispatch_intent_async(LayoutShellIntent::SetTheme {
                theme: layout_theme,
            })
            .await;

        self.push_outgoing(&BridgeOutgoing::SyncPreferences {
            request_id: None,
            theme: next_theme,
            density: next_density,
            reduced_motion: next_reduced,
        });
        snap
    }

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
    pub(crate) fn page_zoom(&self) -> super::PageZoomLevel {
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .page_zoom
    }
}
