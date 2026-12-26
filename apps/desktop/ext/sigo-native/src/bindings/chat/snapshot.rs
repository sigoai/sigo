use nsh_core::prelude::{JsObject, SharedString};
use serde::{Deserialize, Serialize};

/// Acyclic snapshot of per-pane Terminal <-> Chat view modes (`"terminal" | "chat"`).
///
/// Only updates when a user explicitly toggles a pane between Terminal and Chat — never during
/// Chat message streaming.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct ChatViewModesSnapshot {
    /// JSON map `{ "<paneId>": "terminal" | "chat", ... }` for active panes.
    pub pane_modes_json: String,
    /// JSON map `{ "<terminalId>": "terminal" | "chat", ... }` of persisted per-device preferences.
    pub terminal_prefs_json: String,
    /// Monotonic revision incremented only on explicit view-mode toggles.
    pub revision: u64,
}

/// One row of a Chat for a view: `json` is its `sigo.chat.v1.ChatRow`.
#[derive(Debug, Clone, PartialEq, JsObject)]
pub struct ChatRowVm {
    pub id: SharedString,
    pub json: SharedString,
}
