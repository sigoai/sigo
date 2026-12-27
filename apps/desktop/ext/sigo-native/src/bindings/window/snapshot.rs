use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};

/// Snapshot of workbench window demand and currently active window-only work labels.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct WindowLifecycleSnapshot {
    /// Whether the workbench window currently demands window-only work.
    pub open: bool,
    /// Number of transitions from open to closed.
    pub releases: u64,
    /// Number of transitions from closed to open.
    pub reopens: u64,
    /// Stable labels of window-only resources currently held.
    pub active_work: Vec<String>,
}

impl From<sigo_environment_client::WindowLifecycleState> for WindowLifecycleSnapshot {
    fn from(state: sigo_environment_client::WindowLifecycleState) -> Self {
        Self {
            open: state.open,
            releases: state.releases,
            reopens: state.reopens,
            active_work: state.active_work,
        }
    }
}
