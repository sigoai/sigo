use crate::binding_id::{JsId, OptionalJsId};
use crate::menu_probe::MenuItemId;
use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_types::id::{PaletteItemId, PaneId, SpaceId};

/// One live native macOS menu item synchronized from `@sigo/commands` + `@sigo/keymap`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct NativeMenuItemVm {
    pub id: JsId<MenuItemId>,
    /// `"app"`, `"view"`, `"terminal"`, or `"navigation"`.
    pub menu: String,
    pub title: String,
    pub shortcut_label: String,
    /// Full display label shown in native menus (e.g. `"Collapse sidebar  ⌘B"`).
    pub display_label: String,
    /// Display-only accelerator string (`""` when handled via `keymap.bind`).
    pub accelerator: String,
    pub enabled: bool,
    /// Hidden Scratch has an active foreground process (Create/View menu status).
    pub status_dot: bool,
    pub generation: u64,
    pub target_space_id: OptionalJsId<SpaceId>,
}

/// One live NSH `keymap.bind(...)` registration synchronized from `@sigo/commands` + `@sigo/keymap`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct RegisteredKeyBindingVm {
    pub action: String,
    /// Canonical NSH keystroke string (e.g. `"cmd+k"`, `"ctrl+shift+y"`).
    pub keystroke: String,
    /// `"always"`, `"notEditing"`, or `"terminal"` (never an NSH binding; only a focused native
    /// terminal takes it).
    pub when: String,
    pub repeat: bool,
    /// `"application"`, `"workbench"`, or `"terminal"`.
    pub scope: String,
    /// Human-readable macOS shortcut label (e.g. `"⌘K"`, `"⌃⇧Y"`).
    pub label: String,
}

/// One workbench command pressed while a native terminal owned the keyboard.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct TerminalCommandRequest {
    pub sequence: u64,
    pub action: String,
}

/// Commands waiting for TSX. A queue, because a `watch` signal keeps only its latest value and two
/// quick presses must both run.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct TerminalCommandQueue {
    pub requests: Vec<TerminalCommandRequest>,
}

/// Acyclic view-model snapshot exposed from Rust to NSH TSX as `SigoShortcuts.snapshot()`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct ShortcutsSnapshot {
    pub preferences_json: String,
    pub palette_memory_json: String,
    pub palette_favorites_json: String,
    pub palette_open: bool,
    pub palette_initial_scope: String,
    pub palette_query: String,
    pub palette_scope_stack: Vec<String>,
    pub palette_selected_id: OptionalJsId<PaletteItemId>,
    pub palette_actions_open: bool,
    pub palette_quick_switch_phase: String,
    pub palette_restore_pane_id: OptionalJsId<PaneId>,
    pub settings_open: bool,
    pub settings_section: String,
    pub settings_request: u64,
    pub scratch_open: bool,
    pub new_terminal_dialog_open: bool,
    pub new_terminal_target_space_id: OptionalJsId<SpaceId>,
    pub diagnostic_open: bool,
    pub diagnostic_focused: bool,
    pub diagnostic_context: String,
    pub diagnostic_last_chord: String,
    pub diagnostic_last_owner: String,
    pub diagnostic_last_action: String,
    pub diagnostic_last_executable: bool,
    pub menu_generation: u64,
    pub menu_target_space_id: OptionalJsId<SpaceId>,
    pub menu_target_pane_id: OptionalJsId<PaneId>,
    pub menu_items: Vec<NativeMenuItemVm>,
    pub keymap_revision: u64,
    pub registered_bindings: Vec<RegisteredKeyBindingVm>,
    pub terminal_pass_chords: Vec<String>,
    pub last_command_action: String,
    pub last_command_outcome: String,
    pub command_dispatch_count: u64,
    pub revision: u64,
}
