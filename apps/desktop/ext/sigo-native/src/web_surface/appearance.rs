use super::{Command, PageZoom, WebSurfaceController};
use super::{LayoutShellIntent, PropEnum, ShellIntent, WebSurfaceSnapshot};
use sigo_account_client::{BridgeDensityPreference, BridgeThemePreference};

impl WebSurfaceController {
    pub(super) async fn save_web_shortcuts(&self, preferences_json: &str) {
        let result = match serde_json::from_str(preferences_json) {
            Ok(preferences) => {
                self.shortcuts
                    .apply(sigo_command_client::Command::SavePreferences(preferences))
                    .await
            }
            Err(err) => Err(crate::ShortcutError::InvalidPreferences(err.to_string())),
        };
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
        let outcome = self.surface.apply(Command::Appearance {
            theme,
            density,
            reduced_motion,
        });
        let snap = WebSurfaceSnapshot::from(outcome.snapshot);
        if !outcome.accepted {
            return snap;
        }
        self.projection.set_appearance(
            snap.theme.js_name(),
            snap.resolved_theme.js_name(),
            snap.density.js_name(),
        );

        if let Some(rm) = reduced_motion {
            let _ = self
                .store
                .dispatch(ShellIntent::SetReducedMotion { enabled: rm });
        }
        let layout_theme = snap.resolved_theme.into();
        let _ = self
            .layout
            .dispatch_intent_async(LayoutShellIntent::SetTheme {
                theme: layout_theme,
            })
            .await;

        snap
    }

    /// AppKit reads visibility from the latest snapshot and never waits on the worker.
    pub fn zoom_page(&self, zoom: PageZoom) -> bool {
        self.surface.snapshot().presentation.shows_web() && self.surface.post(Command::Zoom(zoom))
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn page_zoom(&self) -> super::PageZoomLevel {
        self.surface.snapshot().page_zoom
    }
}
