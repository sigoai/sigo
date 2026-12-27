use crate::{CommandOutcome, MenuItemId};
use crate::{
    palette::{Favorites, PaletteMemory},
    preferences::KeyboardPreferences,
};
use sigo_types::id::{PaletteItemId, PaneId, SpaceId};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum QuickSwitchPhase {
    #[default]
    Idle,
    Held,
    Open,
    Switching,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum ShortcutWhen {
    #[default]
    NotEditing,
    Always,
    Terminal,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum ShortcutScope {
    #[default]
    Application,
    Workbench,
    Terminal,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum ShortcutMenu {
    #[default]
    App,
    View,
    Terminal,
    Navigation,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum DiagnosticContext {
    #[default]
    TerminalInput,

    TerminalOutput,
    Workbench,
}

/// One live native macOS menu item synchronized from `@sigo/commands` + `@sigo/keymap`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NativeMenuItem {
    pub id: MenuItemId,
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
    pub target_space_id: Option<SpaceId>,
}

/// One live NSH `keymap.bind(...)` registration synchronized from `@sigo/commands` + `@sigo/keymap`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RegisteredKeyBinding {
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
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalCommandRequest {
    pub sequence: u64,
    pub action: String,
}

/// Commands waiting for TSX. A queue, because a `watch` signal keeps only its latest value and two
/// quick presses must both run.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TerminalCommandQueue {
    pub requests: Vec<TerminalCommandRequest>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PaletteVisibility {
    pub open: bool,
    pub actions_open: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DiagnosticCapture {
    pub open: bool,
    pub focused: bool,
    pub last_executable: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DialogVisibility {
    pub settings_open: bool,
    pub scratch_open: bool,
    pub new_terminal_dialog_open: bool,
}

/// Current command state, independent of terminal frame publication.
#[derive(Debug, Clone, PartialEq)]
pub struct ShortcutsSnapshot {
    pub palette: PaletteVisibility,
    pub diagnostic: DiagnosticCapture,
    pub dialogs: DialogVisibility,
    pub preferences: KeyboardPreferences,
    pub palette_memory: PaletteMemory,
    pub palette_favorites: Favorites,
    pub palette_initial_scope: String,
    pub palette_query: String,
    pub palette_scope_stack: Vec<String>,
    pub palette_selected_id: Option<PaletteItemId>,
    pub palette_quick_switch_phase: QuickSwitchPhase,
    pub palette_restore_pane_id: Option<PaneId>,
    pub settings_section: String,
    pub settings_request: u64,
    pub new_terminal_target_space_id: Option<SpaceId>,
    pub diagnostic_context: DiagnosticContext,
    pub diagnostic_last_chord: String,
    pub diagnostic_last_owner: String,
    pub diagnostic_last_action: String,
    pub menu_generation: u64,
    pub menu_target_space_id: Option<SpaceId>,
    pub menu_target_pane_id: Option<PaneId>,
    pub menu_items: Vec<NativeMenuItem>,
    pub keymap_revision: u64,
    pub registered_bindings: Vec<RegisteredKeyBinding>,
    pub terminal_pass_chords: Vec<String>,
    pub last_command_action: String,
    pub last_command_outcome: Option<CommandOutcome>,
    pub command_dispatch_count: u64,
}

/// Payload sent from TSX `DesktopShortcutsBootstrap` to sync live keymap + native menu tables.
#[derive(Debug, Clone)]
pub struct RuntimeSyncPayload {
    pub menu_items: Vec<NativeMenuItem>,
    pub registered_bindings: Vec<RegisteredKeyBinding>,
    pub terminal_pass_chords: Vec<String>,
    pub target_space_id: Option<SpaceId>,
    pub target_pane_id: Option<PaneId>,
}

/// Payload sent from TSX palette UI to mirror palette state into `ShortcutsSnapshot`.
#[derive(Debug, Clone)]
pub struct PaletteStateUpdate {
    pub open: bool,
    pub initial_scope: String,
    pub query: String,
    pub scope_stack: Vec<String>,
    pub selected_id: Option<PaletteItemId>,
    pub actions_open: bool,
    pub quick_switch_phase: QuickSwitchPhase,
    pub restore_pane_id: Option<PaneId>,
}

/// Payload sent from TSX Shortcut Diagnostic view to sync trial-press state.
#[derive(Debug, Clone)]
pub struct DiagnosticStateUpdate {
    pub open: bool,
    pub focused: bool,
    pub context: DiagnosticContext,
    pub last_chord: String,
    pub last_owner: String,
    pub last_action: String,
    pub last_executable: bool,
}

impl Default for ShortcutsSnapshot {
    fn default() -> Self {
        Self {
            palette: PaletteVisibility::default(),
            diagnostic: DiagnosticCapture::default(),
            dialogs: DialogVisibility::default(),
            preferences: KeyboardPreferences::default(),
            palette_memory: PaletteMemory::default(),
            palette_favorites: Favorites::default(),

            palette_initial_scope: String::new(),
            palette_query: String::new(),
            palette_scope_stack: Vec::new(),
            palette_selected_id: None,

            palette_quick_switch_phase: QuickSwitchPhase::Idle,
            palette_restore_pane_id: None,

            settings_section: String::from("general"),
            settings_request: 0,

            new_terminal_target_space_id: None,

            diagnostic_context: DiagnosticContext::TerminalInput,
            diagnostic_last_chord: String::new(),
            diagnostic_last_owner: String::new(),
            diagnostic_last_action: String::new(),

            menu_generation: 0,
            menu_target_space_id: None,
            menu_target_pane_id: None,
            menu_items: Vec::new(),
            keymap_revision: 0,
            registered_bindings: Vec::new(),
            terminal_pass_chords: Vec::new(),
            last_command_action: String::new(),
            last_command_outcome: None,
            command_dispatch_count: 0,
        }
    }
}
