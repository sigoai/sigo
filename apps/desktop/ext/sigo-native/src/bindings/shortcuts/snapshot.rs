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

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct PaletteVisibility {
    pub open: bool,
    pub actions_open: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticCapture {
    pub open: bool,
    pub focused: bool,
    pub last_executable: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct DialogVisibility {
    pub settings_open: bool,
    pub scratch_open: bool,
    pub new_terminal_dialog_open: bool,
}

/// Acyclic view-model snapshot exposed from Rust to NSH TSX as `SigoShortcuts.snapshot()`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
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
    pub palette_selected_id: OptionalJsId<PaletteItemId>,
    pub palette_quick_switch_phase: QuickSwitchPhase,
    pub palette_restore_pane_id: OptionalJsId<PaneId>,
    pub settings_section: String,
    pub settings_request: u64,
    pub new_terminal_target_space_id: OptionalJsId<SpaceId>,
    pub diagnostic_context: DiagnosticContext,
    pub diagnostic_last_chord: String,
    pub diagnostic_last_owner: String,
    pub diagnostic_last_action: String,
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

use sigo_command_client as client;

impl From<QuickSwitchPhase> for client::QuickSwitchPhase {
    fn from(value: QuickSwitchPhase) -> Self {
        match value {
            QuickSwitchPhase::Idle => Self::Idle,
            QuickSwitchPhase::Held => Self::Held,
            QuickSwitchPhase::Open => Self::Open,
            QuickSwitchPhase::Switching => Self::Switching,
        }
    }
}

impl From<client::QuickSwitchPhase> for QuickSwitchPhase {
    fn from(value: client::QuickSwitchPhase) -> Self {
        match value {
            client::QuickSwitchPhase::Idle => Self::Idle,
            client::QuickSwitchPhase::Held => Self::Held,
            client::QuickSwitchPhase::Open => Self::Open,
            client::QuickSwitchPhase::Switching => Self::Switching,
        }
    }
}

impl From<ShortcutWhen> for client::ShortcutWhen {
    fn from(value: ShortcutWhen) -> Self {
        match value {
            ShortcutWhen::NotEditing => Self::NotEditing,
            ShortcutWhen::Always => Self::Always,
            ShortcutWhen::Terminal => Self::Terminal,
        }
    }
}

impl From<client::ShortcutWhen> for ShortcutWhen {
    fn from(value: client::ShortcutWhen) -> Self {
        match value {
            client::ShortcutWhen::NotEditing => Self::NotEditing,
            client::ShortcutWhen::Always => Self::Always,
            client::ShortcutWhen::Terminal => Self::Terminal,
        }
    }
}

impl From<ShortcutScope> for client::ShortcutScope {
    fn from(value: ShortcutScope) -> Self {
        match value {
            ShortcutScope::Application => Self::Application,
            ShortcutScope::Workbench => Self::Workbench,
            ShortcutScope::Terminal => Self::Terminal,
        }
    }
}

impl From<client::ShortcutScope> for ShortcutScope {
    fn from(value: client::ShortcutScope) -> Self {
        match value {
            client::ShortcutScope::Application => Self::Application,
            client::ShortcutScope::Workbench => Self::Workbench,
            client::ShortcutScope::Terminal => Self::Terminal,
        }
    }
}

impl From<ShortcutMenu> for client::ShortcutMenu {
    fn from(value: ShortcutMenu) -> Self {
        match value {
            ShortcutMenu::App => Self::App,
            ShortcutMenu::View => Self::View,
            ShortcutMenu::Terminal => Self::Terminal,
            ShortcutMenu::Navigation => Self::Navigation,
        }
    }
}

impl From<client::ShortcutMenu> for ShortcutMenu {
    fn from(value: client::ShortcutMenu) -> Self {
        match value {
            client::ShortcutMenu::App => Self::App,
            client::ShortcutMenu::View => Self::View,
            client::ShortcutMenu::Terminal => Self::Terminal,
            client::ShortcutMenu::Navigation => Self::Navigation,
        }
    }
}

impl From<DiagnosticContext> for client::DiagnosticContext {
    fn from(value: DiagnosticContext) -> Self {
        match value {
            DiagnosticContext::TerminalInput => Self::TerminalInput,
            DiagnosticContext::TerminalOutput => Self::TerminalOutput,
            DiagnosticContext::Workbench => Self::Workbench,
        }
    }
}

impl From<client::DiagnosticContext> for DiagnosticContext {
    fn from(value: client::DiagnosticContext) -> Self {
        match value {
            client::DiagnosticContext::TerminalInput => Self::TerminalInput,
            client::DiagnosticContext::TerminalOutput => Self::TerminalOutput,
            client::DiagnosticContext::Workbench => Self::Workbench,
        }
    }
}

impl From<NativeMenuItemVm> for client::NativeMenuItem {
    fn from(value: NativeMenuItemVm) -> Self {
        Self {
            id: value.id.into_inner(),
            menu: value.menu.into(),
            title: value.title,
            shortcut_label: value.shortcut_label,
            display_label: value.display_label,
            accelerator: value.accelerator,
            enabled: value.enabled,
            status_dot: value.status_dot,
            generation: value.generation,
            target_space_id: value.target_space_id.into_inner(),
        }
    }
}

impl From<client::NativeMenuItem> for NativeMenuItemVm {
    fn from(value: client::NativeMenuItem) -> Self {
        Self {
            id: value.id.into(),
            menu: value.menu.into(),
            title: value.title,
            shortcut_label: value.shortcut_label,
            display_label: value.display_label,
            accelerator: value.accelerator,
            enabled: value.enabled,
            status_dot: value.status_dot,
            generation: value.generation,
            target_space_id: value.target_space_id.into(),
        }
    }
}

impl From<RegisteredKeyBindingVm> for client::RegisteredKeyBinding {
    fn from(value: RegisteredKeyBindingVm) -> Self {
        Self {
            action: value.action,
            keystroke: value.keystroke,
            when: value.when.into(),
            repeat: value.repeat,
            scope: value.scope.into(),
            label: value.label,
        }
    }
}

impl From<client::RegisteredKeyBinding> for RegisteredKeyBindingVm {
    fn from(value: client::RegisteredKeyBinding) -> Self {
        Self {
            action: value.action,
            keystroke: value.keystroke,
            when: value.when.into(),
            repeat: value.repeat,
            scope: value.scope.into(),
            label: value.label,
        }
    }
}

impl From<client::TerminalCommandRequest> for TerminalCommandRequest {
    fn from(value: client::TerminalCommandRequest) -> Self {
        Self {
            sequence: value.sequence,
            action: value.action,
        }
    }
}

impl From<client::TerminalCommandQueue> for TerminalCommandQueue {
    fn from(value: client::TerminalCommandQueue) -> Self {
        Self {
            requests: value.requests.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<client::PaletteVisibility> for PaletteVisibility {
    fn from(value: client::PaletteVisibility) -> Self {
        Self {
            open: value.open,
            actions_open: value.actions_open,
        }
    }
}

impl From<client::DiagnosticCapture> for DiagnosticCapture {
    fn from(value: client::DiagnosticCapture) -> Self {
        Self {
            open: value.open,
            focused: value.focused,
            last_executable: value.last_executable,
        }
    }
}

impl From<client::DialogVisibility> for DialogVisibility {
    fn from(value: client::DialogVisibility) -> Self {
        Self {
            settings_open: value.settings_open,
            scratch_open: value.scratch_open,
            new_terminal_dialog_open: value.new_terminal_dialog_open,
        }
    }
}

impl From<client::ShortcutsSnapshot> for ShortcutsSnapshot {
    fn from(value: client::ShortcutsSnapshot) -> Self {
        Self {
            palette: value.palette.into(),
            diagnostic: value.diagnostic.into(),
            dialogs: value.dialogs.into(),
            preferences: value.preferences.into(),
            palette_memory: value.palette_memory.into(),
            palette_favorites: value.palette_favorites.into(),
            palette_initial_scope: value.palette_initial_scope,
            palette_query: value.palette_query,
            palette_scope_stack: value.palette_scope_stack,
            palette_selected_id: value.palette_selected_id.into(),
            palette_quick_switch_phase: value.palette_quick_switch_phase.into(),
            palette_restore_pane_id: value.palette_restore_pane_id.into(),
            settings_section: value.settings_section,
            settings_request: value.settings_request,
            new_terminal_target_space_id: value.new_terminal_target_space_id.into(),
            diagnostic_context: value.diagnostic_context.into(),
            diagnostic_last_chord: value.diagnostic_last_chord,
            diagnostic_last_owner: value.diagnostic_last_owner,
            diagnostic_last_action: value.diagnostic_last_action,
            menu_generation: value.menu_generation,
            menu_target_space_id: value.menu_target_space_id.into(),
            menu_target_pane_id: value.menu_target_pane_id.into(),
            menu_items: value.menu_items.into_iter().map(Into::into).collect(),
            keymap_revision: value.keymap_revision,
            registered_bindings: value
                .registered_bindings
                .into_iter()
                .map(Into::into)
                .collect(),
            terminal_pass_chords: value.terminal_pass_chords,
            last_command_action: value.last_command_action,
            last_command_outcome: value
                .last_command_outcome
                .map_or("", client::CommandOutcome::as_str)
                .to_owned(),
            command_dispatch_count: value.command_dispatch_count,
        }
    }
}

impl From<RuntimeSyncPayload> for client::RuntimeSyncPayload {
    fn from(value: RuntimeSyncPayload) -> Self {
        Self {
            menu_items: value.menu_items.into_iter().map(Into::into).collect(),
            registered_bindings: value
                .registered_bindings
                .into_iter()
                .map(Into::into)
                .collect(),
            terminal_pass_chords: value.terminal_pass_chords,
            target_space_id: value.target_space_id.into_inner(),
            target_pane_id: value.target_pane_id.into_inner(),
        }
    }
}

impl From<PaletteStateUpdate> for client::PaletteStateUpdate {
    fn from(value: PaletteStateUpdate) -> Self {
        Self {
            open: value.open,
            initial_scope: value.initial_scope,
            query: value.query,
            scope_stack: value.scope_stack,
            selected_id: value.selected_id.into_inner(),
            actions_open: value.actions_open,
            quick_switch_phase: value.quick_switch_phase.into(),
            restore_pane_id: value.restore_pane_id.into_inner(),
        }
    }
}

impl From<DiagnosticStateUpdate> for client::DiagnosticStateUpdate {
    fn from(value: DiagnosticStateUpdate) -> Self {
        Self {
            open: value.open,
            focused: value.focused,
            context: value.context.into(),
            last_chord: value.last_chord,
            last_owner: value.last_owner,
            last_action: value.last_action,
            last_executable: value.last_executable,
        }
    }
}

impl Default for ShortcutsSnapshot {
    fn default() -> Self {
        client::ShortcutsSnapshot::default().into()
    }
}

/// Result returned when invoking a native menu item (`DP-108`, `DP-110`, `DP-111`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MenuInvokeResult {
    pub item_id: JsId<MenuItemId>,
    pub outcome: String,
    pub executed: bool,
    pub menu_generation: u64,
    pub target_space_id: OptionalJsId<SpaceId>,
}

/// Outcome of dispatching a shortcut key event.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyDispatchOutcome {
    pub handled_by: String,
    pub action: String,
    pub keystroke: String,
    pub consumed: bool,
    pub sent_to_pty: bool,
    pub snapshot: ShortcutsSnapshot,
}

impl From<client::MenuResult> for MenuInvokeResult {
    fn from(result: client::MenuResult) -> Self {
        Self {
            item_id: result.item_id.into(),
            outcome: result.outcome.as_str().to_owned(),
            executed: result.outcome.executed(),
            menu_generation: result.menu_generation,
            target_space_id: result.target_space_id.into(),
        }
    }
}

impl From<client::KeyOutcome> for KeyDispatchOutcome {
    fn from(outcome: client::KeyOutcome) -> Self {
        Self {
            handled_by: outcome.handled_by.to_owned(),
            action: outcome.action,
            keystroke: outcome.keystroke,
            consumed: outcome.consumed,
            sent_to_pty: outcome.sent_to_pty,
            snapshot: outcome.snapshot.into(),
        }
    }
}
