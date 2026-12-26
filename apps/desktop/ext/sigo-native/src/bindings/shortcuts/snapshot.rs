use super::{
    palette::{Favorites, PaletteMemory},
    preferences::KeyboardPreferences,
};
use crate::binding_id::{JsId, OptionalJsId};
use crate::menu_probe::MenuItemId;
use nsh_core::prelude::{JsObject, PropEnum};
use serde::{Deserialize, Serialize};
use sigo_types::id::{PaletteItemId, PaneId, SpaceId};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum QuickSwitchPhase {
    #[default]
    Idle,
    Held,
    Open,
    Switching,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum ShortcutWhen {
    #[default]
    NotEditing,
    Always,
    Terminal,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum ShortcutScope {
    #[default]
    Application,
    Workbench,
    Terminal,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum ShortcutMenu {
    #[default]
    App,
    View,
    Terminal,
    Navigation,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, PropEnum)]
#[serde(rename_all = "camelCase")]
pub enum DiagnosticContext {
    #[default]
    #[prop(rename = "terminal-input")]
    #[serde(rename = "terminal-input")]
    TerminalInput,
    #[prop(rename = "terminal-output")]
    #[serde(rename = "terminal-output")]
    TerminalOutput,
    Workbench,
}

/// One live native macOS menu item synchronized from `@sigo/commands` + `@sigo/keymap`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct NativeMenuItemVm {
    pub id: JsId<MenuItemId>,
    /// `"app"`, `"view"`, `"terminal"`, or `"navigation"`.
    pub menu: ShortcutMenu,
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
    pub when: ShortcutWhen,
    pub repeat: bool,
    /// `"application"`, `"workbench"`, or `"terminal"`.
    pub scope: ShortcutScope,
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
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct ShortcutsSnapshot {
    pub preferences: KeyboardPreferences,
    pub palette_memory: PaletteMemory,
    pub palette_favorites: Favorites,
    pub palette_open: bool,
    pub palette_initial_scope: String,
    pub palette_query: String,
    pub palette_scope_stack: Vec<String>,
    pub palette_selected_id: OptionalJsId<PaletteItemId>,
    pub palette_actions_open: bool,
    pub palette_quick_switch_phase: QuickSwitchPhase,
    pub palette_restore_pane_id: OptionalJsId<PaneId>,
    pub settings_open: bool,
    pub settings_section: String,
    pub settings_request: u64,
    pub scratch_open: bool,
    pub new_terminal_dialog_open: bool,
    pub new_terminal_target_space_id: OptionalJsId<SpaceId>,
    pub diagnostic_open: bool,
    pub diagnostic_focused: bool,
    pub diagnostic_context: DiagnosticContext,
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

/// Payload sent from TSX `DesktopShortcutsBootstrap` to sync live keymap + native menu tables.
#[derive(Debug, Clone, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeSyncPayload {
    pub menu_items: Vec<NativeMenuItemVm>,
    pub registered_bindings: Vec<RegisteredKeyBindingVm>,
    #[serde(default)]
    #[prop(default)]
    pub terminal_pass_chords: Vec<String>,
    #[serde(default)]
    #[prop(default)]
    pub target_space_id: OptionalJsId<SpaceId>,
    #[serde(default)]
    #[prop(default)]
    pub target_pane_id: OptionalJsId<PaneId>,
}

/// Payload sent from TSX palette UI to mirror palette state into `ShortcutsSnapshot`.
#[derive(Debug, Clone, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaletteStateUpdate {
    pub open: bool,
    #[serde(default)]
    #[prop(default)]
    pub initial_scope: String,
    #[serde(default)]
    #[prop(default)]
    pub query: String,
    #[serde(default)]
    #[prop(default)]
    pub scope_stack: Vec<String>,
    #[serde(default)]
    #[prop(default)]
    pub selected_id: OptionalJsId<PaletteItemId>,
    #[serde(default)]
    #[prop(default)]
    pub actions_open: bool,
    #[serde(default)]
    #[prop(default)]
    pub quick_switch_phase: QuickSwitchPhase,
    #[serde(default)]
    #[prop(default)]
    pub restore_pane_id: OptionalJsId<PaneId>,
}

/// Payload sent from TSX Shortcut Diagnostic view to sync trial-press state.
#[derive(Debug, Clone, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticStateUpdate {
    pub open: bool,
    pub focused: bool,
    #[serde(default)]
    #[prop(default)]
    pub context: DiagnosticContext,
    #[serde(default)]
    #[prop(default)]
    pub last_chord: String,
    #[serde(default)]
    #[prop(default)]
    pub last_owner: String,
    #[serde(default)]
    #[prop(default)]
    pub last_action: String,
    #[serde(default)]
    #[prop(default)]
    pub last_executable: bool,
}
