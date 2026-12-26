//! The native adapter supplies the active connection and layout to the shared root rule.

use crate::layout::LayoutController;
use crate::workbench::WorkbenchManager;
use sigo_layout_client::fallback_retained;
pub use sigo_layout_client::{
    FilesRootTarget, FilesRootTargetKind, TerminalCwdIndex, canonical_local_root_hint,
    resolve_target_from_scene, target_root_hint, workspace_space_target,
};

/// Resolves the current Files root target from the live Workbench connection and layout scene,
/// falling back to the window's retained Workbench target for Workspace pages.
#[must_use]
pub fn resolve_files_root_target(
    workbench: &WorkbenchManager,
    layout: &LayoutController,
    retained: Option<&FilesRootTarget>,
) -> Option<FilesRootTarget> {
    let connected = workbench.connected_core()?;
    let environment_id = connected.environment_id;
    let scene = layout.current_scene();
    match scene {
        Some(scene) => {
            resolve_target_from_scene(&scene, &environment_id, &connected.core_id, retained)
        }
        None => fallback_retained(retained, &environment_id, &connected.core_id),
    }
}
