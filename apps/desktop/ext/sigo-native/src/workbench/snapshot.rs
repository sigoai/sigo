//! Publish the native shell slices from a single workbench observation.

use super::WorkbenchManager;
use crate::bindings::shell::snapshot::{
    PaneInputSnapshot, PaneSearchSnapshot, PaneViewportSnapshot,
};
use crate::numeric::saturating_u16;
use crate::state::{PaneSummarySnapshot, ShellError, ShellSnapshot};
use sigo_environment_client::EnvironmentClient;
use sigo_types::id::PaneId;

impl WorkbenchManager {
    /// Publishes readiness and scroll-end changes that come from the stream or the wheel, even when
    /// the layout has not changed. Row counts change with every line, so they do not publish.
    pub(crate) fn sync_visible_pane_input(&self, visible: &[PaneId]) {
        let snapshots = self.inner.store.subscribe_panes();
        let changed = {
            let shell = snapshots.borrow();
            visible.iter().any(|id| {
                self.terminal_pane(id).is_some_and(|pane| {
                    let views = pane.subscribe_view_model();
                    let live = views.borrow();
                    !shell.iter().any(|published| {
                        published.pane_id.as_ref() == id
                            && published.terminal_id.as_ref() == &live.terminal_id
                            && published.control_state == live.control_state.into()
                            && published.input.keyboard_access == live.keyboard_access.into()
                            && published.input.input_gated == live.input_gated
                            && published.viewport.at_bottom == live.at_bottom
                            && published.viewport.history_boundary == live.history_boundary.into()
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
                        pane_id: vm.pane_id.into(),
                        terminal_id: vm.terminal_id.into(),
                        mount_key: pane.mount_key(),
                        title: vm.title,
                        cols: vm.cols,
                        rows: vm.rows,
                        visible: vm.drawn,
                        focused: vm.focused,
                        control_state: vm.control_state.into(),
                        other_holder: vm.other_holder.unwrap_or_default(),
                        viewers: vm
                            .viewers
                            .iter()
                            .map(|v| v.display_name().to_owned())
                            .collect(),
                        viewer_presence_label: vm.viewer_presence_label.unwrap_or_default(),
                        font_family: vm.font_family,
                        font_size_px: vm.font_size_px,
                        is_remote_machine: vm.is_remote_machine,
                        kitty_placement_count: u32::try_from(vm.kitty_placement_count)
                            .unwrap_or(u32::MAX),
                        input: PaneInputSnapshot {
                            input_gated: vm.input_gated,
                            keyboard_access: vm.keyboard_access.into(),
                            password_input: vm.password_input,
                        },
                        viewport: PaneViewportSnapshot {
                            at_bottom: vm.at_bottom,
                            history_boundary: vm.history_boundary.into(),
                            scrollback_rows_from_bottom: vm.scrollback_rows_from_bottom,
                        },
                        search: PaneSearchSnapshot {
                            open: vm.search.open,
                            case_sensitive: vm.search.case_sensitive,
                            query: vm.search.query,
                            match_total: u32::try_from(vm.search.total_matches).unwrap_or(u32::MAX),
                            active_index: u32::try_from(vm.search.active_index_1based)
                                .unwrap_or(u32::MAX),
                        },
                    });
                }
            }
        }

        let settings = self.inner.interactions.settings();
        let secure = self.inner.interactions.secure_input_snapshot();

        self.inner.store.update_workbench(|snap| {
            if let Some(env_snap) = env_snap {
                snap.connection.connection_state = env_snap.state_label.into();
                snap.connection.environment_id = env_snap.environment_id.into();
                snap.connection.daemon_pid = env_snap.daemon_pid;
            }
            snap.terminal.terminal_font_family = settings.font_family;
            snap.terminal.terminal_font_size_px =
                saturating_u16(settings.font_size_px.round().clamp(10.0, 20.0));
            snap.terminal.terminal_option_as_alt = settings.option_as_alt.as_str().into();
            snap.terminal.terminal_color_scheme = settings.color_scheme.as_str().into();
            snap.terminal.terminal_copy_on_select = settings.copy_on_select;
            snap.terminal.secure_keyboard_entry_manual = settings.secure_keyboard_entry_manual;
            snap.terminal.secure_keyboard_entry = secure.os_active();
            snap.panes = pane_summaries;
        })
    }
}
