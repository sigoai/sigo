pub(crate) mod snapshot;

use super::labels::{DisplayDensity, PreferredScheme};
use super::signals::mapped_signal;
use crate::binding_id::{JsId, OptionalJsId};
use crate::composition::root;
use crate::{ShellError, WebSurfaceSnapshot};
use nsh_core::prelude::{ModuleCx, PropEnum, Signal, module};
use sigo_types::id::{PaneId, TabId};

#[derive(PropEnum)]
pub enum PageZoom {
    In,
    Out,
    Reset,
}

/// Native Web surface controller exposed to TSX via `import { SigoWebSurface } from "sigo-native"`.
///
/// Manages the single long-lived `sigo.webview` tab visibility, bounded mounted tab pool,
/// Explainer Peek overlay, appearance sync, and bidirectional focus handoff (ADR-0087 §5).
#[module]
pub struct SigoWebSurface;

#[module]
#[expect(clippy::needless_pass_by_value, reason = "NSH by value")]
impl SigoWebSurface {
    /// Returns a read-only reactive signal of the Web surface view-model snapshot.
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<WebSurfaceSnapshot> {
        mapped_signal(|active| active.web_surface.subscribe())
    }

    /// Sends a `PaletteSearchRequest` to the embedded Web SPA when ready; returns `false` when
    /// the SPA is not yet ready.
    pub fn request_palette_search(query: String, limit: u32) -> Result<bool, ShellError> {
        Ok(root()?.web_surface.request_palette_search(&query, limit))
    }

    /// Loads the Web surface host again after a slow or failed load.
    pub fn retry_load() -> Result<(), ShellError> {
        root()?.web_surface.retry_load();
        Ok(())
    }

    /// Zooms the visible Web content; `action` is `"in"`, `"out"` or `"reset"`.
    pub fn zoom_page(action: PageZoom) -> Result<(), ShellError> {
        use sigo_web_surface_client::PageZoom as Zoom;
        root()?.web_surface.zoom_page(match action {
            PageZoom::In => Zoom::In,
            PageZoom::Out => Zoom::Out,
            PageZoom::Reset => Zoom::Reset,
        });
        Ok(())
    }

    /// Shows or hides the right panel of the page in front. Does nothing when it has none.
    pub fn toggle_right_panel() -> Result<(), ShellError> {
        root()?.web_surface.toggle_right_panel();
        Ok(())
    }

    /// Opens `Find in view` of the page in front and gives that page the keyboard.
    pub async fn find_in_view() -> Result<(), ShellError> {
        root()?.web_surface.find_in_view().await;
        Ok(())
    }

    /// Opens or activates a Web tab inside the long-lived `sigo.webview`.
    pub fn open_tab(
        tab_id: OptionalJsId<TabId>,
        route: String,
        title: String,
        _cx: &mut ModuleCx,
    ) -> Result<WebSurfaceSnapshot, ShellError> {
        let tid = tab_id.into_inner();
        let ttl = (!title.trim().is_empty()).then_some(title);
        Ok(root()?.web_surface.open_tab(tid, &route, ttl))
    }

    /// Activates an existing Web tab without unmounting other tabs.
    pub fn select_tab(
        tab_id: JsId<TabId>,
        _cx: &mut ModuleCx,
    ) -> Result<WebSurfaceSnapshot, ShellError> {
        Ok(root()?.web_surface.select_tab(tab_id.as_ref()))
    }

    /// Closes a Web tab and evicts its mounted subtree from the Web SPA tab pool.
    pub fn close_tab(
        tab_id: JsId<TabId>,
        _cx: &mut ModuleCx,
    ) -> Result<WebSurfaceSnapshot, ShellError> {
        Ok(root()?.web_surface.close_tab(tab_id.as_ref()))
    }

    /// Hides `sigo.webview` (never unmounting it) when switching back to native terminal tabs.
    pub fn hide(_cx: &mut ModuleCx) -> Result<WebSurfaceSnapshot, ShellError> {
        Ok(root()?.web_surface.hide())
    }

    /// Opens an Explainer Peek floating above the native terminal pane grid (`DP-132`).
    pub fn open_explainer_peek(
        route: String,
        title: String,
        _cx: &mut ModuleCx,
    ) -> Result<WebSurfaceSnapshot, ShellError> {
        let ttl = (!title.trim().is_empty()).then_some(title);
        Ok(root()?.web_surface.open_explainer_peek(&route, ttl))
    }

    /// Pins the currently open Explainer Peek into a full Web tab (`DP-132`).
    pub fn pin_explainer_peek(_cx: &mut ModuleCx) -> Result<WebSurfaceSnapshot, ShellError> {
        Ok(root()?.web_surface.pin_explainer_peek())
    }

    /// Closes the floating Explainer Peek without disturbing underlying terminal panes.
    pub fn close_explainer_peek(_cx: &mut ModuleCx) -> Result<WebSurfaceSnapshot, ShellError> {
        Ok(root()?.web_surface.close_explainer_peek())
    }

    /// Moves AppKit first responder to `sigo.webview` and requests caret restoration.
    pub fn focus_web(
        restore_caret: bool,
        _cx: &mut ModuleCx,
    ) -> Result<WebSurfaceSnapshot, ShellError> {
        Ok(root()?.focus_web(restore_caret))
    }

    /// Moves AppKit first responder explicitly back to a native `sigo.pane`.
    pub fn focus_pane(
        pane_id: OptionalJsId<PaneId>,
        _cx: &mut ModuleCx,
    ) -> Result<WebSurfaceSnapshot, ShellError> {
        Ok(root()?.focus_pane(pane_id.into_inner()))
    }

    /// Updates theme and/or density across native shell and Web surface (`DP-118`).
    pub async fn set_appearance(
        theme: PreferredScheme,
        density: DisplayDensity,
    ) -> Result<WebSurfaceSnapshot, ShellError> {
        let parsed_theme = sigo_account_client::BridgeThemePreference::parse(theme.js_name());
        let parsed_density = sigo_account_client::BridgeDensityPreference::parse(density.js_name());
        super::run(|active| async move {
            active
                .web_surface
                .set_appearance(Some(parsed_theme), Some(parsed_density), None)
                .await
        })
        .await
    }
}
