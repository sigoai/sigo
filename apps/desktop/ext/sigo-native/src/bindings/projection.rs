mod palette;
pub(crate) mod snapshot;
use palette::{PaletteQuery, PaletteResult};

use super::signals::slice_signal;
use crate::binding_id::JsId;
use crate::composition::root;
use crate::{
    FilePeekSliceVm, FilesRailSliceVm, PaletteIndexSliceVm, PaneChromeSliceVm, PaneOverviewSliceVm,
    ShellError, SidebarBotsSliceVm, SidebarInboxSliceVm, SidebarSpacesSliceVm, TabBarSliceVm,
    WindowChromeSliceVm,
};
use nsh_core::prelude::{ModuleCx, Signal, module};
use sigo_shell_client::{WorkbenchProjection, read_pane_words};
use sigo_types::id::PaneId;
use snapshot::PaneWordsVm;

/// Fine-grained, equality-checked workbench projection slices exposed to TSX via
/// `import { SigoProjection } from "sigo-native"` (ADR-0087, SIGO-1116).
///
/// Every accessor uses `signal<T: PartialEq>` with `set` (never `global::<T>()` or `update`) so
/// unchanged slices emit zero QuickJS notifications.
#[module]
pub struct SigoProjection;

#[module]
impl SigoProjection {
    /// Returns a read-only equality-checked accessor for the window chrome slice.
    pub fn window_chrome(_cx: &mut ModuleCx) -> Signal<WindowChromeSliceVm> {
        slice_signal(
            projection()
                .as_ref()
                .map(WorkbenchProjection::subscribe_window_chrome),
        )
    }

    /// Returns a read-only equality-checked accessor for the sidebar Spaces slice.
    pub fn sidebar_spaces(_cx: &mut ModuleCx) -> Signal<SidebarSpacesSliceVm> {
        slice_signal(
            projection()
                .as_ref()
                .map(WorkbenchProjection::subscribe_sidebar_spaces),
        )
    }

    /// Returns a read-only equality-checked accessor for the sidebar Bots, Explainers, and Footer slice.
    pub fn sidebar_bots(_cx: &mut ModuleCx) -> Signal<SidebarBotsSliceVm> {
        slice_signal(
            projection()
                .as_ref()
                .map(WorkbenchProjection::subscribe_sidebar_bots),
        )
    }

    /// `Try again` of `Bots unavailable`.
    pub fn retry_bots() -> Result<(), ShellError> {
        root()?.projection.retry_bots();
        Ok(())
    }

    /// `Try again` of `Inbox unavailable`.
    pub fn retry_inbox() -> Result<(), ShellError> {
        root()?.projection.retry_inbox();
        Ok(())
    }

    /// Returns a read-only equality-checked accessor for the unified sidebar Inbox slice.
    pub fn sidebar_inbox(_cx: &mut ModuleCx) -> Signal<SidebarInboxSliceVm> {
        slice_signal(
            projection()
                .as_ref()
                .map(WorkbenchProjection::subscribe_sidebar_inbox),
        )
    }

    /// Returns a read-only equality-checked accessor for the tabs of the active Space.
    pub fn tab_bar(_cx: &mut ModuleCx) -> Signal<TabBarSliceVm> {
        slice_signal(
            projection()
                .as_ref()
                .map(WorkbenchProjection::subscribe_tab_bar),
        )
    }

    /// Returns a read-only equality-checked accessor for every pane of the active Space.
    pub fn pane_overview(_cx: &mut ModuleCx) -> Signal<PaneOverviewSliceVm> {
        slice_signal(
            projection()
                .as_ref()
                .map(WorkbenchProjection::subscribe_pane_overview),
        )
    }

    /// Reads what was said last in the panes of the active Space, for the Pane overview. Only panes that have words are
    /// in it, and none while the Computer is offline.
    pub async fn read_pane_words() -> Result<Vec<PaneWordsVm>, ShellError> {
        let active = root()?;
        let Some(overview) = projection().map(|shown| shown.pane_overview()) else {
            return Ok(Vec::new());
        };
        let front = active.workbench.connected_core();
        let Some(core) =
            front.filter(|core| Some(&core.environment_id) == overview.environment_id.as_ref())
        else {
            return Ok(Vec::new());
        };
        let words = active
            .runtime
            .run_tracked(async move {
                read_pane_words(&core.env, &core.environment_id, &overview).await
            })
            .await?;
        Ok(words.into_iter().map(Into::into).collect())
    }

    /// Returns a read-only equality-checked accessor for one pane's chrome slice keyed by `pane_id`.
    pub fn pane_chrome(pane_id: JsId<PaneId>, _cx: &mut ModuleCx) -> Signal<PaneChromeSliceVm> {
        let slices = projection().map(|p| p.subscribe_pane_chrome(pane_id.as_ref()));
        if slices.is_none() {
            return nsh_core::prelude::signal(PaneChromeSliceVm {
                pane_id: pane_id.into_inner().into(),
                ..PaneChromeSliceVm::default()
            });
        }
        slice_signal(slices)
    }

    /// Returns a read-only equality-checked accessor for the Command palette index slice.
    pub fn palette_index(_cx: &mut ModuleCx) -> Signal<PaletteIndexSliceVm> {
        slice_signal(
            projection()
                .as_ref()
                .map(WorkbenchProjection::subscribe_palette_index),
        )
    }

    /// Executes a cross-type Command palette query against the Rust `sigo-shell-client` index.
    pub fn query_palette(request: PaletteQuery) -> Result<PaletteResult, ShellError> {
        root()?
            .projection
            .workbench()
            .query_palette(&request.into())
            .try_into()
    }

    /// Returns a read-only equality-checked accessor for the on-demand `Files` right rail slice.
    pub fn files_rail(_cx: &mut ModuleCx) -> Signal<FilesRailSliceVm> {
        slice_signal(root().ok().map(|r| r.files.subscribe_files_rail()))
    }

    /// Returns a read-only equality-checked accessor for the `FilePeek` floating viewer slice.
    pub fn file_peek(_cx: &mut ModuleCx) -> Signal<FilePeekSliceVm> {
        slice_signal(root().ok().map(|r| r.files.subscribe_file_peek()))
    }
}

fn projection() -> Option<WorkbenchProjection> {
    root().ok().map(|r| r.projection.workbench().clone())
}
