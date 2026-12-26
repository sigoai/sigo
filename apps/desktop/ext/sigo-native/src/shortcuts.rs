//! Native keyboard shortcuts, Command palette state, macOS menu accelerator sync, and
//! `0600` persisted keyboard preferences for Sigo Desktop (`SIGO-1057`, ADR-0087).
//!
//! Kept completely separate from `ShellSnapshot` so palette/shortcut updates never trigger
//! terminal pane re-renders. Contains zero `unsafe` code and zero `sigo-protocol` types.

use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock, RwLock};

use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_layout_client::{CloseDisposition, SplitDirection};
use sigo_terminal_client::{KeyAction, KeyInput, KeyMods, keys};
use sigo_types::id::{PaletteItemId, PaneId, SpaceId};
use thiserror::Error;
use tokio::sync::watch;

use crate::binding_id::{JsId, OptionalJsId};
use crate::layout::{LayoutController, LayoutShellIntent};
use crate::menu_probe::MenuItemId;
use crate::page_zoom::PageZoom;
use crate::scratch::ScratchController;
use crate::sidebar_chrome::SidebarChromeController;
use crate::terminal_keys::{TERMINAL_ONLY_WHEN, TerminalKeyRoute, resolve_terminal_key};
use crate::workbench::WorkbenchManager;

const PREFERENCES_FILE: &str = "keyboard-preferences.json";
const PALETTE_MEMORY_FILE: &str = "palette-memory.json";
const PALETTE_FAVORITES_FILE: &str = "palette-favorites.json";
const MAX_KEYBOARD_BACKUP_BYTES: usize = 32_768;

const DEFAULT_PREFERENCES_JSON: &str =
    r#"{"version":3,"host":"desktop","platform":"macos","autoCopy":false,"bindings":[]}"#;
const DEFAULT_PALETTE_MEMORY_JSON: &str = r#"{"version":1,"visits":[],"choices":[]}"#;
const DEFAULT_PALETTE_FAVORITES_JSON: &str = r#"{"version":1,"items":[]}"#;

/// Editor keystrokes that MUST NEVER be registered with `when: "always"` so TipTap / native text
/// fields keep formatting and editing shortcuts (ADR-0087 Gate 4, SIGO-1057, SIGO-1059).
const EDITOR_PROTECTED_KEYSTROKES: &[&str] = &[
    "cmd+b",
    "cmd+i",
    "cmd+u",
    "cmd+z",
    "shift+cmd+z",
    "cmd+a",
    "cmd+c",
    "cmd+v",
    "cmd+x",
];

/// macOS platform-reserved keystrokes that NSH `keymap.bind` rejects and cannot be configured.
const MACOS_RESERVED_KEYSTROKES: &[&str] = &["cmd+q", "cmd+h", "alt+cmd+h", "cmd+m", "ctrl+cmd+f"];

/// Typed errors returned by `ShortcutsController` and `SigoShortcuts`.
#[derive(Debug, Error)]
pub enum ShortcutError {
    /// Keyboard preferences payload failed schema or size validation.
    #[error("invalid keyboard preferences: {0}")]
    InvalidPreferences(String),
    /// Palette memory or favorites payload failed validation.
    #[error("invalid palette storage payload: {0}")]
    InvalidPaletteData(String),
    /// Attempted to register an editor-protected key with `when: "always"` or a platform-reserved key.
    #[error("forbidden shortcut registration: {0}")]
    ForbiddenBinding(String),
    /// Failed to persist `0600` preferences to disk.
    #[error("failed to persist keyboard preferences: {0}")]
    Persistence(String),
    /// Downstream layout or terminal dispatch failed.
    #[error("shortcut action dispatch failed: {0}")]
    Dispatch(String),
}

impl From<std::io::Error> for ShortcutError {
    fn from(err: std::io::Error) -> Self {
        Self::Persistence(err.to_string())
    }
}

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

impl Default for ShortcutsSnapshot {
    fn default() -> Self {
        Self {
            preferences_json: String::from(DEFAULT_PREFERENCES_JSON),
            palette_memory_json: String::from(DEFAULT_PALETTE_MEMORY_JSON),
            palette_favorites_json: String::from(DEFAULT_PALETTE_FAVORITES_JSON),
            palette_open: false,
            palette_initial_scope: String::new(),
            palette_query: String::new(),
            palette_scope_stack: Vec::new(),
            palette_selected_id: Default::default(),
            palette_actions_open: false,
            palette_quick_switch_phase: String::from("idle"),
            palette_restore_pane_id: Default::default(),
            settings_open: false,
            settings_section: String::from("general"),
            settings_request: 0,
            scratch_open: false,
            new_terminal_dialog_open: false,
            new_terminal_target_space_id: Default::default(),
            diagnostic_open: false,
            diagnostic_focused: false,
            diagnostic_context: String::from("terminal-input"),
            diagnostic_last_chord: String::new(),
            diagnostic_last_owner: String::new(),
            diagnostic_last_action: String::new(),
            diagnostic_last_executable: false,
            menu_generation: 0,
            menu_target_space_id: Default::default(),
            menu_target_pane_id: Default::default(),
            menu_items: Vec::new(),
            keymap_revision: 0,
            registered_bindings: Vec::new(),
            terminal_pass_chords: Vec::new(),
            last_command_action: String::new(),
            last_command_outcome: String::new(),
            command_dispatch_count: 0,
            revision: 0,
        }
    }
}

/// Payload sent from TSX `DesktopShortcutsBootstrap` to sync live keymap + native menu tables.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeSyncPayload {
    pub menu_items: Vec<NativeMenuItemVm>,
    pub registered_bindings: Vec<RegisteredKeyBindingVm>,
    #[serde(default)]
    pub terminal_pass_chords: Vec<String>,
    #[serde(default)]
    pub target_space_id: OptionalJsId<SpaceId>,
    #[serde(default)]
    pub target_pane_id: OptionalJsId<PaneId>,
}

/// Payload sent from TSX palette UI to mirror palette state into `ShortcutsSnapshot`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteStateUpdate {
    pub open: bool,
    #[serde(default)]
    pub initial_scope: String,
    #[serde(default)]
    pub query: String,
    #[serde(default)]
    pub scope_stack: Vec<String>,
    #[serde(default)]
    pub selected_id: OptionalJsId<PaletteItemId>,
    #[serde(default)]
    pub actions_open: bool,
    #[serde(default)]
    pub quick_switch_phase: String,
    #[serde(default)]
    pub restore_pane_id: OptionalJsId<PaneId>,
}

/// Payload sent from TSX Shortcut Diagnostic view to sync trial-press state.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticStateUpdate {
    pub open: bool,
    pub focused: bool,
    #[serde(default)]
    pub context: String,
    #[serde(default)]
    pub last_chord: String,
    #[serde(default)]
    pub last_owner: String,
    #[serde(default)]
    pub last_action: String,
    #[serde(default)]
    pub last_executable: bool,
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

/// Key transition dispatched over the automation seam (`shortcuts.dispatchKey`).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "TSX key event payload: each flag is one modifier or IME fact reported by the browser engine (SIGO-1176 follow-up)"
)]
pub struct ShortcutKeyEvent {
    /// `"keyDown"` or `"keyUp"`.
    #[serde(default = "default_event_phase")]
    pub phase: String,
    /// Key name (`"k"`, `"p"`, `"b"`, `"n"`, `"t"`, `"d"`, `"y"`, `"j"`, `"="`, `"Tab"`, `"Escape"`, `"Enter"`, `"Meta"`, etc.).
    pub key: String,
    #[serde(default)]
    pub code: String,
    #[serde(default)]
    pub ctrl: bool,
    #[serde(default)]
    pub alt: bool,
    #[serde(default)]
    pub shift: bool,
    #[serde(default)]
    pub meta: bool,
    #[serde(default)]
    pub repeat: bool,
    #[serde(default)]
    pub composing: bool,
    /// Focus surface: `"terminal"`, `"workbench"`, `"editor"`, `"paletteSearch"`, `"diagnostic"`, or `"settings"`.
    #[serde(default = "default_focus_surface")]
    pub focus: String,
    /// Optional pane ID for terminal pass-through key encoding.
    #[serde(default)]
    pub pane_id: Option<PaneId>,
}

fn default_event_phase() -> String {
    String::from("keyDown")
}

fn default_focus_surface() -> String {
    String::from("terminal")
}

/// Outcome of dispatching a shortcut key event.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyDispatchOutcome {
    pub handled_by: String,
    pub action: String,
    pub keystroke: String,
    pub consumed: bool,
    pub sent_to_pty: bool,
    pub snapshot: ShortcutsSnapshot,
}

struct ShortcutsInner {
    data_dir: PathBuf,
    snapshot: ShortcutsSnapshot,
    space_visit_order: Vec<SpaceId>,
    scratch_enabled: bool,
    terminal_command_sequence: u64,
}

/// Thread-safe native controller managing shortcuts, persisted `0600` preferences, and menu state.
#[derive(Clone)]
pub struct ShortcutsController {
    inner: Arc<RwLock<ShortcutsInner>>,
    tx: watch::Sender<ShortcutsSnapshot>,
    scratch: Arc<RwLock<Option<ScratchController>>>,
    sidebar_chrome: Arc<OnceLock<SidebarChromeController>>,
    terminal_commands_tx: watch::Sender<TerminalCommandQueue>,
}

impl ShortcutsController {
    /// Creates a controller backed by `SIGO_TEST_DATA_DIR` / `SIGO_STATE_DIR` / user config dir.
    #[must_use]
    pub fn from_env() -> Self {
        Self::new(resolve_data_dir())
    }

    /// Creates a controller rooted at an explicit directory (used in unit tests).
    #[must_use]
    pub fn new(data_dir: PathBuf) -> Self {
        let mut snapshot = ShortcutsSnapshot::default();
        if let Some(raw) = load_validated_preferences(&data_dir.join(PREFERENCES_FILE)) {
            snapshot.preferences_json = raw;
        }
        if let Some(raw) = load_json_object(&data_dir.join(PALETTE_MEMORY_FILE)) {
            snapshot.palette_memory_json = raw;
        }
        if let Some(raw) = load_json_object(&data_dir.join(PALETTE_FAVORITES_FILE)) {
            snapshot.palette_favorites_json = raw;
        }
        let (tx, _rx) = watch::channel(snapshot.clone());
        Self {
            inner: Arc::new(RwLock::new(ShortcutsInner {
                data_dir,
                snapshot,
                space_visit_order: Vec::new(),
                scratch_enabled: true,
                terminal_command_sequence: 0,
            })),
            tx,
            scratch: Arc::new(RwLock::new(None)),
            sidebar_chrome: Arc::new(OnceLock::new()),
            terminal_commands_tx: watch::Sender::new(TerminalCommandQueue::default()),
        }
    }

    /// Attaches the desktop Scratch controller so `toggle-pane-zoom` routes to the Scratch sheet
    /// whenever Scratch owns logical focus (`Decision 0113`, `SIGO-1190`).
    pub fn attach_scratch(&self, scratch: ScratchController) {
        if let Ok(mut guard) = self.scratch.write() {
            *guard = Some(scratch);
        }
    }

    /// Attaches the owner of the sidebar, which `toggle-sidebar` changes.
    pub fn attach_sidebar_chrome(&self, sidebar_chrome: SidebarChromeController) {
        let _ = self.sidebar_chrome.set(sidebar_chrome);
    }

    fn scratch_owns_focus(&self) -> Option<ScratchController> {
        let scratch = self
            .scratch
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()?;
        let snap = scratch.snapshot();
        let owns = snap.open && crate::scratch::owns_scratch_focus(&snap.focus_target);
        owns.then_some(scratch)
    }

    /// Returns the current acyclic snapshot.
    #[must_use]
    pub fn snapshot(&self) -> ShortcutsSnapshot {
        self.inner
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .snapshot
            .clone()
    }

    /// Subscribes to reactive `ShortcutsSnapshot` changes.
    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<ShortcutsSnapshot> {
        self.tx.subscribe()
    }

    /// Decides what a focused native terminal does with `keystroke` (canonical NSH order).
    /// `search_open`: that terminal's search is open.
    #[must_use]
    pub fn terminal_key_route(&self, keystroke: &str, search_open: bool) -> TerminalKeyRoute {
        let guard = self
            .inner
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        resolve_terminal_key(
            keystroke,
            search_open,
            &guard.snapshot.registered_bindings,
            &guard.snapshot.terminal_pass_chords,
        )
    }

    /// Queues a workbench command for TSX, which owns workbench command execution.
    pub fn request_terminal_command(&self, action: String) {
        let sequence = {
            let mut guard = self
                .inner
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            guard.terminal_command_sequence = guard.terminal_command_sequence.saturating_add(1);
            guard.terminal_command_sequence
        };
        self.terminal_commands_tx.send_modify(|queue| {
            queue
                .requests
                .push(TerminalCommandRequest { sequence, action });
        });
    }

    /// Returns workbench commands TSX has not run yet.
    #[must_use]
    pub fn terminal_commands(&self) -> TerminalCommandQueue {
        self.terminal_commands_tx.borrow().clone()
    }

    /// Subscribes to queued workbench commands.
    #[must_use]
    pub fn subscribe_terminal_commands(&self) -> watch::Receiver<TerminalCommandQueue> {
        self.terminal_commands_tx.subscribe()
    }

    /// Drops commands up to `sequence`.
    pub fn ack_terminal_commands(&self, sequence: u64) {
        self.terminal_commands_tx.send_if_modified(|queue| {
            let before = queue.requests.len();
            queue.requests.retain(|request| request.sequence > sequence);
            queue.requests.len() != before
        });
    }

    /// Returns the file path of the persisted `0600` keyboard preferences JSON file.
    #[must_use]
    pub fn preferences_path(&self) -> PathBuf {
        self.inner
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .data_dir
            .join(PREFERENCES_FILE)
    }

    fn commit(&self, mutate: impl FnOnce(&mut ShortcutsInner)) -> ShortcutsSnapshot {
        let updated = {
            let mut guard = self
                .inner
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            mutate(&mut guard);
            guard.snapshot.revision = guard.snapshot.revision.saturating_add(1);
            guard.snapshot.clone()
        };
        let _ = self.tx.send(updated.clone());
        updated
    }

    /// Validates and persists keyboard preferences JSON with `0600` permissions on Unix.
    pub fn save_preferences(&self, raw_json: &str) -> Result<ShortcutsSnapshot, ShortcutError> {
        let normalized = validate_preferences_json(raw_json)?;
        let path = self.preferences_path();
        write_private_file(&path, &normalized)?;
        Ok(self.commit(|inner| {
            inner.snapshot.preferences_json = normalized;
        }))
    }

    /// Writes the current keyboard preferences to a file the user chose.
    pub fn export_preferences(&self, path: &Path) -> Result<(), ShortcutError> {
        Ok(write_private_file(path, &self.snapshot().preferences_json)?)
    }

    /// Resets all keyboard preferences to macOS desktop defaults while preserving `Shift+Escape` exit.
    pub fn reset_all_preferences(&self) -> Result<ShortcutsSnapshot, ShortcutError> {
        self.save_preferences(DEFAULT_PREFERENCES_JSON)
    }

    /// Persists `@sigo/commands` palette memory JSON (`0600`).
    pub fn save_palette_memory(&self, raw_json: &str) -> Result<ShortcutsSnapshot, ShortcutError> {
        let normalized = validate_json_object(raw_json, "palette memory")?;
        let path = self
            .inner
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .data_dir
            .join(PALETTE_MEMORY_FILE);
        write_private_file(&path, &normalized)?;
        Ok(self.commit(|inner| {
            inner.snapshot.palette_memory_json = normalized;
        }))
    }

    /// Persists `@sigo/commands` favorites JSON (`0600`).
    pub fn save_palette_favorites(
        &self,
        raw_json: &str,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        let normalized = validate_json_object(raw_json, "palette favorites")?;
        let path = self
            .inner
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .data_dir
            .join(PALETTE_FAVORITES_FILE);
        write_private_file(&path, &normalized)?;
        Ok(self.commit(|inner| {
            inner.snapshot.palette_favorites_json = normalized;
        }))
    }

    /// Synchronizes live NSH `keymap.bind(...)` registrations and native macOS menu items from TSX.
    ///
    /// Enforces both the editor-key exclusion guardrail (ADR-0087 Gate 4) and the macOS reserved
    /// keystroke guardrail before accepting the synced table.
    pub fn sync_runtime_bindings(
        &self,
        payload: RuntimeSyncPayload,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        for binding in &payload.registered_bindings {
            let canonical = normalize_keystroke(&binding.keystroke);
            if is_macos_reserved_keystroke(&canonical) {
                return Err(ShortcutError::ForbiddenBinding(format!(
                    "{canonical} is reserved by macOS and NSH"
                )));
            }
            if is_editor_protected_keystroke(&canonical) && binding.when == "always" {
                return Err(ShortcutError::ForbiddenBinding(format!(
                    "editor key {canonical} must never be bound with when=\"always\""
                )));
            }
        }

        Ok(self.commit(|inner| {
            let bindings_changed = inner.snapshot.registered_bindings
                != payload.registered_bindings
                || inner.snapshot.terminal_pass_chords != payload.terminal_pass_chords;
            let menu_changed = inner.snapshot.menu_items.len() != payload.menu_items.len()
                || inner.snapshot.menu_target_space_id != payload.target_space_id
                || inner.snapshot.menu_target_pane_id != payload.target_pane_id
                || inner
                    .snapshot
                    .menu_items
                    .iter()
                    .zip(&payload.menu_items)
                    .any(|(a, b)| {
                        a.id != b.id
                            || a.title != b.title
                            || a.shortcut_label != b.shortcut_label
                            || a.display_label != b.display_label
                            || a.enabled != b.enabled
                    });

            if bindings_changed {
                inner.snapshot.keymap_revision = inner.snapshot.keymap_revision.saturating_add(1);
                inner.snapshot.registered_bindings = payload.registered_bindings;
                inner.snapshot.terminal_pass_chords = payload.terminal_pass_chords;
            }
            if menu_changed || inner.snapshot.menu_generation == 0 {
                inner.snapshot.menu_generation = inner.snapshot.menu_generation.saturating_add(1);
                inner
                    .snapshot
                    .menu_target_space_id
                    .clone_from(&payload.target_space_id);
                inner
                    .snapshot
                    .menu_target_pane_id
                    .clone_from(&payload.target_pane_id);
                let next_gen = inner.snapshot.menu_generation;
                let scratch_available = inner.scratch_enabled || inner.snapshot.scratch_open;
                let scratch_open = inner.snapshot.scratch_open;
                inner.snapshot.menu_items = payload
                    .menu_items
                    .into_iter()
                    .map(|mut item| {
                        item.generation = next_gen;
                        item.target_space_id.clone_from(&payload.target_space_id);
                        if item.id.as_str() == "toggle-scratch" {
                            let enabled = item.enabled && scratch_available;
                            let status_dot = item.status_dot && !scratch_open && scratch_available;
                            apply_scratch_item_state(
                                &mut item,
                                scratch_open,
                                enabled,
                                status_dot,
                                next_gen,
                            );
                        }
                        item
                    })
                    .collect();
            }
        }))
    }

    /// Mirrors TSX Command palette UI state into `ShortcutsSnapshot`.
    pub fn sync_palette_state(&self, update: PaletteStateUpdate) -> ShortcutsSnapshot {
        self.commit(|inner| {
            inner.snapshot.palette_open = update.open;
            inner.snapshot.palette_initial_scope = update.initial_scope;
            inner.snapshot.palette_query = update.query;
            inner.snapshot.palette_scope_stack = update.scope_stack;
            inner.snapshot.palette_selected_id = update.selected_id;
            inner.snapshot.palette_actions_open = update.actions_open;
            inner.snapshot.palette_quick_switch_phase = if update.quick_switch_phase.is_empty() {
                String::from("idle")
            } else {
                update.quick_switch_phase
            };
            inner.snapshot.palette_restore_pane_id = update.restore_pane_id;
        })
    }

    /// Opens or closes the Settings window. An empty section retains the last selection.
    pub fn set_settings_state(&self, open: bool, section: String) -> ShortcutsSnapshot {
        self.commit(|inner| {
            inner.snapshot.settings_open = open;
            if open {
                if !section.is_empty() {
                    inner.snapshot.settings_section = section;
                }
                inner.snapshot.settings_request = inner.snapshot.settings_request.saturating_add(1);
            }
            if !open {
                inner.snapshot.diagnostic_open = false;
                inner.snapshot.diagnostic_focused = false;
                clear_diagnostic_result(&mut inner.snapshot);
            }
        })
    }

    /// Updates Shortcut Diagnostic capture field state (`DP-117`).
    /// Blurring or closing immediately clears the last diagnostic result.
    pub fn sync_diagnostic_state(&self, update: DiagnosticStateUpdate) -> ShortcutsSnapshot {
        self.commit(|inner| {
            inner.snapshot.diagnostic_open = update.open;
            inner.snapshot.diagnostic_focused = update.open && update.focused;
            if !update.context.is_empty() {
                inner.snapshot.diagnostic_context = update.context;
            }
            if !update.open || !update.focused {
                clear_diagnostic_result(&mut inner.snapshot);
            } else {
                inner.snapshot.diagnostic_last_chord = update.last_chord;
                inner.snapshot.diagnostic_last_owner = update.last_owner;
                inner.snapshot.diagnostic_last_action = update.last_action;
                inner.snapshot.diagnostic_last_executable = update.last_executable;
            }
        })
    }

    /// Opens the native Command palette with an optional initial scope (`""`, `"commands"`, `"spaces"`).
    pub fn open_palette(
        &self,
        scope: &str,
        restore_pane_id: OptionalJsId<PaneId>,
    ) -> ShortcutsSnapshot {
        self.commit(|inner| {
            inner.snapshot.palette_open = true;
            inner.snapshot.palette_initial_scope = scope.to_owned();
            inner.snapshot.palette_query.clear();
            inner.snapshot.palette_actions_open = false;
            inner.snapshot.palette_scope_stack = if scope.is_empty() {
                Vec::new()
            } else {
                vec![scope.to_owned()]
            };
            inner.snapshot.palette_quick_switch_phase = if scope == "spaces" {
                String::from("held")
            } else {
                String::from("idle")
            };
            if !restore_pane_id.is_empty() {
                inner.snapshot.palette_restore_pane_id = restore_pane_id;
            }
        })
    }

    /// Closes the native Command palette and returns the pane ID that should reclaim focus.
    pub fn close_palette(&self) -> ShortcutsSnapshot {
        self.commit(|inner| {
            inner.snapshot.palette_open = false;
            inner.snapshot.palette_initial_scope.clear();
            inner.snapshot.palette_query.clear();
            inner.snapshot.palette_scope_stack.clear();
            inner.snapshot.palette_selected_id = Default::default();
            inner.snapshot.palette_actions_open = false;
            inner.snapshot.palette_quick_switch_phase = String::from("idle");
        })
    }

    /// Records a Space visit in most-recently-used order (used for Spaces quick-switch ordering).
    pub fn record_space_visit(&self, space_id: &SpaceId) {
        let mut guard = self
            .inner
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.space_visit_order.retain(|id| id != space_id);
        guard.space_visit_order.insert(0, space_id.to_owned());
    }

    /// Toggles the Scratch visibility state without disturbing active pane PTY sizing (`DP-107`).
    pub fn toggle_scratch(&self) -> ShortcutsSnapshot {
        self.commit(|inner| {
            let open = !inner.snapshot.scratch_open;
            inner.snapshot.scratch_open = open;
            inner.snapshot.menu_generation = inner.snapshot.menu_generation.saturating_add(1);
            let generation = inner.snapshot.menu_generation;
            let enabled = inner.scratch_enabled || open;
            for item in &mut inner.snapshot.menu_items {
                if item.id.as_str() == "toggle-scratch" {
                    apply_scratch_item_state(item, open, enabled, false, generation);
                }
            }
        })
    }

    /// Synchronizes Scratch open state and native `"toggle-scratch"` menu generation (`DP-112`).
    pub fn set_scratch_open(&self, open: bool) -> ShortcutsSnapshot {
        self.set_scratch_menu_state(open, true, false)
    }

    /// Synchronizes Scratch sheet visibility, runtime availability, and hidden foreground activity
    /// (offline/core-lost/no root disable the native `"toggle-scratch"` item) for the macOS menu
    /// (`Decision 0113`).
    pub fn set_scratch_menu_state(
        &self,
        open: bool,
        can_open: bool,
        foreground_busy: bool,
    ) -> ShortcutsSnapshot {
        self.commit(|inner| {
            inner.snapshot.scratch_open = open;
            inner.scratch_enabled = can_open;
            inner.snapshot.menu_generation = inner.snapshot.menu_generation.saturating_add(1);
            let generation = inner.snapshot.menu_generation;
            let status_dot = !open && can_open && foreground_busy;
            for item in &mut inner.snapshot.menu_items {
                if item.id.as_str() == "toggle-scratch" {
                    apply_scratch_item_state(item, open, can_open || open, status_dot, generation);
                }
            }
        })
    }

    /// Dismisses the New Terminal dialog state.
    pub fn close_new_terminal_dialog(&self) -> ShortcutsSnapshot {
        self.set_new_terminal_dialog_state(false, None)
    }

    /// Opens or closes the `DeskNewTerminal` dialog for `target_space_id`.
    ///
    /// Opening without a target Space is a no-op so the sidebar `+`, native menu, and Command
    /// palette `New terminal` entries never open a dialog that cannot create a terminal.
    pub fn set_new_terminal_dialog_state(
        &self,
        open: bool,
        target_space_id: Option<&SpaceId>,
    ) -> ShortcutsSnapshot {
        if open && target_space_id.is_none() {
            return self.snapshot();
        }
        self.commit(|inner| {
            inner.snapshot.new_terminal_dialog_open = open;
            if open {
                inner.snapshot.new_terminal_target_space_id = target_space_id.cloned().into();
            } else {
                inner.snapshot.new_terminal_target_space_id = Default::default();
            }
        })
    }

    /// Handles window blur: cancels armed Spaces quick-switch without committing (`DP-105`) and
    /// clears diagnostic trial state (`DP-117`).
    pub fn handle_window_blur(&self) -> ShortcutsSnapshot {
        self.commit(|inner| {
            if matches!(
                inner.snapshot.palette_quick_switch_phase.as_str(),
                "held" | "switching"
            ) {
                inner.snapshot.palette_quick_switch_phase = String::from("open");
            }
            if inner.snapshot.diagnostic_focused {
                inner.snapshot.diagnostic_focused = false;
                clear_diagnostic_result(&mut inner.snapshot);
            }
        })
    }

    /// Invokes a native menu item by ID with stale-handle generation and target-Space guards
    /// (`DP-108`, `DP-110`, `DP-111`).
    pub async fn invoke_menu_item(
        &self,
        item_id: &MenuItemId,
        expected_generation: Option<u64>,
        expected_space_id: Option<&SpaceId>,
        layout: &LayoutController,
        workbench: &WorkbenchManager,
    ) -> Result<MenuInvokeResult, ShortcutError> {
        let current = self.snapshot();
        let live_layout = layout.snapshot();
        let current_space_id = if live_layout.active_space_id.is_empty() {
            current.menu_target_space_id.clone()
        } else {
            live_layout.active_space_id.clone()
        };

        // Stale menu handle guard: reject if generation OR target Space moved on (`DP-108`, `DP-110`, `DP-111`).
        let stale_gen =
            expected_generation.is_some_and(|expected| expected != current.menu_generation);
        let stale_space =
            expected_space_id.is_some_and(|expected| Some(expected) != current_space_id.as_ref());
        if stale_gen || stale_space {
            let _ = self.commit(|inner| {
                item_id
                    .as_ref()
                    .clone_into(&mut inner.snapshot.last_command_action);
                inner.snapshot.last_command_outcome = String::from("stale");
            });
            return Ok(MenuInvokeResult {
                item_id: item_id.clone().into(),
                outcome: String::from("stale"),
                executed: false,
                menu_generation: current.menu_generation,
                target_space_id: current_space_id,
            });
        }

        // Disabled item check (e.g. `toggle-sidebar` is disabled while Command palette is open, `DP-110`).
        let menu_entry = current
            .menu_items
            .iter()
            .find(|item| item.id.as_ref() == item_id);
        let disabled_by_palette = current.palette_open
            && !matches!(
                item_id.as_ref(),
                "command-palette" | "search-commands" | "search-spaces" | "keyboard-settings"
            );
        if disabled_by_palette || menu_entry.is_some_and(|entry| !entry.enabled) {
            let _ = self.commit(|inner| {
                item_id
                    .as_ref()
                    .clone_into(&mut inner.snapshot.last_command_action);
                inner.snapshot.last_command_outcome = String::from("unavailable");
            });
            return Ok(MenuInvokeResult {
                item_id: item_id.clone().into(),
                outcome: String::from("unavailable"),
                executed: false,
                menu_generation: current.menu_generation,
                target_space_id: current_space_id,
            });
        }

        let executed = self
            .execute_command_action(item_id.as_ref(), layout, workbench)
            .await?;
        let outcome = if executed { "executed" } else { "unavailable" };
        let updated = self.commit(|inner| {
            item_id
                .as_ref()
                .clone_into(&mut inner.snapshot.last_command_action);
            outcome.clone_into(&mut inner.snapshot.last_command_outcome);
            if executed {
                inner.snapshot.command_dispatch_count =
                    inner.snapshot.command_dispatch_count.saturating_add(1);
            }
        });
        Ok(MenuInvokeResult {
            item_id: item_id.clone().into(),
            outcome: outcome.to_owned(),
            executed,
            menu_generation: updated.menu_generation,
            target_space_id: current_space_id,
        })
    }

    /// Dispatches a keyboard event through the live registered NSH keymap, diagnostic capture,
    /// Command palette key grammar, and enhanced terminal pass-through (`DP-104..111`, `DP-113..117`).
    pub async fn dispatch_key_event(
        &self,
        event: ShortcutKeyEvent,
        layout: &LayoutController,
        workbench: &WorkbenchManager,
    ) -> Result<KeyDispatchOutcome, ShortcutError> {
        let keystroke = event_to_canonical_keystroke(&event);
        let snap = self.snapshot();

        // 1. IME composition always owns keys; cancels armed quick-switch without committing (`DP-105`).
        if event.composing {
            let updated = if matches!(
                snap.palette_quick_switch_phase.as_str(),
                "held" | "switching"
            ) {
                self.commit(|inner| {
                    inner.snapshot.palette_quick_switch_phase = String::from("open");
                })
            } else {
                snap
            };
            return Ok(KeyDispatchOutcome {
                handled_by: String::from("ime"),
                action: String::new(),
                keystroke,
                consumed: false,
                sent_to_pty: false,
                snapshot: updated,
            });
        }

        // 2. Meta keyUp completes or relaxes macOS `Cmd+P` Spaces quick-switch (`DP-105`).
        if event.phase == "keyUp" {
            if matches!(event.key.as_str(), "Meta" | "Command" | "Super")
                && snap.palette_open
                && snap.palette_scope_stack.last().map(String::as_str) == Some("spaces")
            {
                return self.handle_quick_switch_release(layout).await;
            }
            return Ok(KeyDispatchOutcome {
                handled_by: String::from("none"),
                action: String::new(),
                keystroke,
                consumed: false,
                sent_to_pty: false,
                snapshot: snap,
            });
        }

        // 3. Shortcut Diagnostic capture field records the chord WITHOUT executing actions or zoom (`DP-117`).
        if event.focus == "diagnostic" || snap.diagnostic_focused {
            return Ok(self.record_diagnostic_press(&event, &keystroke, &snap));
        }

        // 4. Open Command palette key grammar (`DP-104`, `DP-105`, `DP-106`, `DP-110`, `DP-116`).
        if snap.palette_open {
            if let Some(outcome) = self
                .handle_palette_key(&event, &keystroke, layout, workbench)
                .await?
            {
                return Ok(outcome);
            }
            // Any unhandled key while inside palette search input belongs to the search input
            // (e.g. `Cmd+B` inside palette search is delivered to the input, `DP-110`).
            if event.focus == "paletteSearch" {
                return Ok(KeyDispatchOutcome {
                    handled_by: String::from("palette-input"),
                    action: String::new(),
                    keystroke,
                    consumed: false,
                    sent_to_pty: false,
                    snapshot: self.snapshot(),
                });
            }
        }

        // 5. Match against live registered NSH `keymap.bind(...)` entries.
        let is_editing = matches!(
            event.focus.as_str(),
            "editor" | "textInput" | "webviewEditor" | "paletteSearch"
        );
        if let Some(binding) = find_matching_binding(&snap, &keystroke, &event.focus, is_editing) {
            // Respect NSH `repeat: false` (`DP-108` held New Space creates only one Space;
            // `DP-110` held `Cmd+B` toggles sidebar once).
            if event.repeat && !binding.repeat {
                return Ok(KeyDispatchOutcome {
                    handled_by: String::from("keymap-repeat-ignored"),
                    action: binding.action.clone(),
                    keystroke,
                    consumed: true,
                    sent_to_pty: false,
                    snapshot: snap,
                });
            }
            let executed = self
                .execute_command_action(&binding.action, layout, workbench)
                .await?;
            let updated = self.commit(|inner| {
                inner
                    .snapshot
                    .last_command_action
                    .clone_from(&binding.action);
                inner.snapshot.last_command_outcome = if executed {
                    String::from("executed")
                } else {
                    String::from("unavailable")
                };
                if executed {
                    inner.snapshot.command_dispatch_count =
                        inner.snapshot.command_dispatch_count.saturating_add(1);
                }
            });
            return Ok(KeyDispatchOutcome {
                handled_by: String::from("keymap"),
                action: binding.action,
                keystroke,
                consumed: true,
                sent_to_pty: false,
                snapshot: updated,
            });
        }

        // 6. Editor focus keeps non-matching / `notEditing` keys (e.g. TipTap `Cmd+B` bold, Gate 4).
        if is_editing {
            return Ok(KeyDispatchOutcome {
                handled_by: String::from("editor"),
                action: String::new(),
                keystroke,
                consumed: false,
                sent_to_pty: false,
                snapshot: snap,
            });
        }

        // 7. Terminal focus: pass unbound or explicitly passed-to-terminal chords straight through
        //    canonical `sigo-vt::KeyEncoder` into the real `herdr-core` PTY (`DP-114`).
        if event.focus == "terminal" {
            let target_pane = event
                .pane_id
                .clone()
                .or_else(|| layout.snapshot().focused_pane_id.into_option());
            if let Some(pane_id) = target_pane
                && let Some(pane) = workbench.terminal_pane(&pane_id)
            {
                let sent = encode_and_send_terminal_key(&pane, &event);
                return Ok(KeyDispatchOutcome {
                    handled_by: String::from("terminal"),
                    action: String::new(),
                    keystroke,
                    consumed: sent,
                    sent_to_pty: sent,
                    snapshot: self.snapshot(),
                });
            }
        }

        Ok(KeyDispatchOutcome {
            handled_by: String::from("none"),
            action: String::new(),
            keystroke,
            consumed: false,
            sent_to_pty: false,
            snapshot: self.snapshot(),
        })
    }

    async fn handle_quick_switch_release(
        &self,
        layout: &LayoutController,
    ) -> Result<KeyDispatchOutcome, ShortcutError> {
        let snap = self.snapshot();
        match snap.palette_quick_switch_phase.as_str() {
            "held" => {
                // Releasing Cmd after a single Cmd+P keeps the Spaces scope open for typing/Enter (`DP-105`).
                let updated = self.commit(|inner| {
                    inner.snapshot.palette_quick_switch_phase = String::from("open");
                });
                Ok(KeyDispatchOutcome {
                    handled_by: String::from("palette-quick-switch"),
                    action: String::from("keep-open"),
                    keystroke: String::from("meta"),
                    consumed: true,
                    sent_to_pty: false,
                    snapshot: updated,
                })
            }
            "switching" => {
                if let Some(target_space) = layout.snapshot().spaces.into_iter().find_map(|space| {
                    (space.id.as_str() == snap.palette_selected_id.as_str())
                        .then(|| space.id.into_inner())
                }) {
                    let _ = layout
                        .dispatch_intent_async(LayoutShellIntent::SelectSpace {
                            target: None,
                            space_id: target_space.clone(),
                        })
                        .await
                        .map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
                    self.record_space_visit(&target_space);
                }
                let updated = self.close_palette();
                Ok(KeyDispatchOutcome {
                    handled_by: String::from("palette-quick-switch"),
                    action: String::from("commit-space"),
                    keystroke: String::from("meta"),
                    consumed: true,
                    sent_to_pty: false,
                    snapshot: updated,
                })
            }
            _ => Ok(KeyDispatchOutcome {
                handled_by: String::from("none"),
                action: String::new(),
                keystroke: String::from("meta"),
                consumed: false,
                sent_to_pty: false,
                snapshot: snap,
            }),
        }
    }

    async fn handle_palette_key(
        &self,
        event: &ShortcutKeyEvent,
        keystroke: &str,
        layout: &LayoutController,
        workbench: &WorkbenchManager,
    ) -> Result<Option<KeyDispatchOutcome>, ShortcutError> {
        let snap = self.snapshot();

        // DP-116: Inside palette search input, `Ctrl+J` / `Ctrl+K` / `Ctrl+N` / `Ctrl+P` always
        // navigate results and MUST NOT re-trigger `command-palette` or close the palette.
        if event.ctrl
            && !event.meta
            && !event.alt
            && !event.shift
            && matches!(
                event.key.to_ascii_lowercase().as_str(),
                "j" | "k" | "n" | "p"
            )
        {
            let delta: isize = if matches!(event.key.to_ascii_lowercase().as_str(), "j" | "n") {
                1
            } else {
                -1
            };
            let candidates = self.palette_navigable_ids(layout);
            let next = step_selection(&candidates, snap.palette_selected_id.as_str(), delta);
            let updated = self.commit(|inner| {
                if let Some(sel) = next {
                    inner.snapshot.palette_selected_id = sel.into();
                }
            });
            return Ok(Some(KeyDispatchOutcome {
                handled_by: String::from("palette-navigation"),
                action: if delta > 0 {
                    String::from("palette-next-item")
                } else {
                    String::from("palette-prev-item")
                },
                keystroke: keystroke.to_owned(),
                consumed: true,
                sent_to_pty: false,
                snapshot: updated,
            }));
        }

        // DP-105: `Cmd+P` inside Spaces scope advances quick-switch on non-repeat press.
        let search_spaces_keystroke = snap
            .registered_bindings
            .iter()
            .find(|b| b.action == "search-spaces")
            .map_or_else(
                || String::from("cmd+p"),
                |b| normalize_keystroke(&b.keystroke),
            );
        if keystroke == search_spaces_keystroke
            && snap.palette_scope_stack.last().map(String::as_str) == Some("spaces")
        {
            if event.repeat {
                // Repeat NEVER arms quick-switch (`DP-105`).
                return Ok(Some(KeyDispatchOutcome {
                    handled_by: String::from("palette-quick-switch"),
                    action: String::from("repeat-ignored"),
                    keystroke: keystroke.to_owned(),
                    consumed: true,
                    sent_to_pty: false,
                    snapshot: snap,
                }));
            }
            let ordered = self.ordered_spaces(layout);
            let next = step_selection(&ordered, snap.palette_selected_id.as_str(), 1);
            let updated = self.commit(|inner| {
                inner.snapshot.palette_quick_switch_phase = String::from("switching");
                if let Some(sel) = next {
                    inner.snapshot.palette_selected_id = palette_key(&sel);
                }
            });
            return Ok(Some(KeyDispatchOutcome {
                handled_by: String::from("palette-quick-switch"),
                action: String::from("advance-space"),
                keystroke: keystroke.to_owned(),
                consumed: true,
                sent_to_pty: false,
                snapshot: updated,
            }));
        }

        // DP-106 / SIGO-741: `Cmd+K` inside the palette toggles the selected item's Actions panel
        // instead of closing the palette.
        if keystroke == "cmd+k" && !event.repeat {
            let updated = self.commit(|inner| {
                inner.snapshot.palette_actions_open = !inner.snapshot.palette_actions_open;
            });
            return Ok(Some(KeyDispatchOutcome {
                handled_by: String::from("palette-actions"),
                action: String::from("toggle-actions"),
                keystroke: keystroke.to_owned(),
                consumed: true,
                sent_to_pty: false,
                snapshot: updated,
            }));
        }

        // DP-104: `Tab` drills into the selected Space (`inside:<spaceId>`).
        if event.key == "Tab" && !event.ctrl && !event.alt && !event.meta && !event.shift {
            let layout_snap = layout.snapshot();
            let target_space = layout_snap
                .spaces
                .iter()
                .find(|space| space.id.as_str() == snap.palette_selected_id.as_str())
                .map(|space| space.id.as_ref())
                .or_else(|| layout_snap.active_space_id.as_ref());
            if let Some(space_id) = target_space {
                let first_tab = layout_snap
                    .tabs
                    .first()
                    .map(|tab| palette_key(tab.id.as_ref()))
                    .unwrap_or_default();
                let updated = self.commit(|inner| {
                    inner.snapshot.palette_query.clear();
                    inner
                        .snapshot
                        .palette_scope_stack
                        .push(format!("inside:{space_id}"));
                    inner.snapshot.palette_selected_id = first_tab;
                    inner.snapshot.palette_quick_switch_phase = String::from("idle");
                });
                return Ok(Some(KeyDispatchOutcome {
                    handled_by: String::from("palette-grammar"),
                    action: String::from("push-scope"),
                    keystroke: keystroke.to_owned(),
                    consumed: true,
                    sent_to_pty: false,
                    snapshot: updated,
                }));
            }
        }

        // DP-104 / DP-105 / DP-106: `Escape` cancels armed quick-switch (closing palette),
        // closes Actions panel, clears query, pops scope, or closes palette restoring terminal focus.
        if event.key == "Escape" && !event.ctrl && !event.alt && !event.shift {
            if snap.palette_quick_switch_phase == "switching" {
                let restore = snap.palette_restore_pane_id.clone();
                let updated = self.close_palette();
                if let Some(pane) = restore.as_ref() {
                    workbench.focus_pane_if_present(pane);
                }
                return Ok(Some(KeyDispatchOutcome {
                    handled_by: String::from("palette-quick-switch"),
                    action: String::from("cancel-quick-switch"),
                    keystroke: keystroke.to_owned(),
                    consumed: true,
                    sent_to_pty: false,
                    snapshot: updated,
                }));
            }
            if snap.palette_actions_open {
                let updated = self.commit(|inner| {
                    inner.snapshot.palette_actions_open = false;
                });
                return Ok(Some(KeyDispatchOutcome {
                    handled_by: String::from("palette-grammar"),
                    action: String::from("close-actions"),
                    keystroke: keystroke.to_owned(),
                    consumed: true,
                    sent_to_pty: false,
                    snapshot: updated,
                }));
            }
            if !snap.palette_query.is_empty() {
                let updated = self.commit(|inner| {
                    inner.snapshot.palette_query.clear();
                });
                return Ok(Some(KeyDispatchOutcome {
                    handled_by: String::from("palette-grammar"),
                    action: String::from("clear-query"),
                    keystroke: keystroke.to_owned(),
                    consumed: true,
                    sent_to_pty: false,
                    snapshot: updated,
                }));
            }
            if !snap.palette_scope_stack.is_empty() {
                let updated = self.commit(|inner| {
                    inner.snapshot.palette_scope_stack.pop();
                    inner.snapshot.palette_quick_switch_phase = String::from("idle");
                });
                return Ok(Some(KeyDispatchOutcome {
                    handled_by: String::from("palette-grammar"),
                    action: String::from("pop-scope"),
                    keystroke: keystroke.to_owned(),
                    consumed: true,
                    sent_to_pty: false,
                    snapshot: updated,
                }));
            }
            let restore = snap.palette_restore_pane_id.clone();
            let updated = self.close_palette();
            if let Some(pane) = restore.as_ref() {
                workbench.focus_pane_if_present(pane);
            }
            return Ok(Some(KeyDispatchOutcome {
                handled_by: String::from("palette-grammar"),
                action: String::from("close-palette"),
                keystroke: keystroke.to_owned(),
                consumed: true,
                sent_to_pty: false,
                snapshot: updated,
            }));
        }

        // `Enter`: commit currently selected Space or Tab and close palette.
        if event.key == "Enter" && !event.ctrl && !event.alt && !event.meta && !event.shift {
            let layout_snap = layout.snapshot();
            let selected = snap.palette_selected_id.as_str();
            if let Some(space) = layout_snap
                .spaces
                .iter()
                .find(|space| space.id.as_str() == selected)
            {
                let selected = space.id.as_ref();
                let _ = layout
                    .dispatch_intent_async(LayoutShellIntent::SelectSpace {
                        target: None,
                        space_id: selected.clone(),
                    })
                    .await
                    .map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
                self.record_space_visit(selected);
                let updated = self.close_palette();
                return Ok(Some(KeyDispatchOutcome {
                    handled_by: String::from("palette-commit"),
                    action: String::from("select-space"),
                    keystroke: keystroke.to_owned(),
                    consumed: true,
                    sent_to_pty: false,
                    snapshot: updated,
                }));
            }
            if let Some(tab) = layout_snap
                .tabs
                .iter()
                .find(|tab| tab.id.as_str() == selected)
            {
                let _ = layout
                    .dispatch_intent_async(LayoutShellIntent::SelectTab {
                        space_id: None,
                        tab_id: tab.id.as_ref().clone(),
                        restored: false,
                    })
                    .await
                    .map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
                let updated = self.close_palette();
                return Ok(Some(KeyDispatchOutcome {
                    handled_by: String::from("palette-commit"),
                    action: String::from("select-tab"),
                    keystroke: keystroke.to_owned(),
                    consumed: true,
                    sent_to_pty: false,
                    snapshot: updated,
                }));
            }
        }

        Ok(None)
    }

    fn record_diagnostic_press(
        &self,
        event: &ShortcutKeyEvent,
        keystroke: &str,
        snap: &ShortcutsSnapshot,
    ) -> KeyDispatchOutcome {
        let (owner, action, executable) =
            if event.key == "Escape" && event.shift && !event.ctrl && !event.alt && !event.meta {
                (
                    String::from("app"),
                    String::from("Back to output area"),
                    snap.diagnostic_context == "terminal-input",
                )
            } else if is_macos_reserved_keystroke(keystroke)
                || (snap.diagnostic_context != "terminal-input"
                    && PageZoom::from_keystroke(keystroke).is_some())
            {
                (String::from("host"), String::from("Handled by host"), false)
            } else if let Some(binding) = snap
                .registered_bindings
                .iter()
                .find(|b| normalize_keystroke(&b.keystroke) == keystroke)
            {
                let scope_matches = binding.scope == "application"
                    || (binding.scope == "workbench" && snap.diagnostic_context == "workbench")
                    || (binding.scope == "terminal" && snap.diagnostic_context == "terminal-input");
                (String::from("app"), binding.action.clone(), scope_matches)
            } else {
                (
                    String::from("terminal"),
                    String::from("Passed to terminal"),
                    snap.diagnostic_context == "terminal-input",
                )
            };

        let updated = self.commit(|inner| {
            keystroke.clone_into(&mut inner.snapshot.diagnostic_last_chord);
            inner.snapshot.diagnostic_last_owner.clone_from(&owner);
            inner.snapshot.diagnostic_last_action.clone_from(&action);
            inner.snapshot.diagnostic_last_executable = executable;
        });
        KeyDispatchOutcome {
            handled_by: String::from("diagnostic"),
            action,
            keystroke: keystroke.to_owned(),
            consumed: true,
            sent_to_pty: false,
            snapshot: updated,
        }
    }

    async fn execute_command_action(
        &self,
        action: &str,
        layout: &LayoutController,
        workbench: &WorkbenchManager,
    ) -> Result<bool, ShortcutError> {
        let layout_snap = layout.snapshot();
        match action {
            "command-palette" => {
                let _ = self.open_palette("", layout_snap.focused_pane_id);
                Ok(true)
            }
            "search-commands" => {
                let _ = self.open_palette("commands", layout_snap.focused_pane_id);
                Ok(true)
            }
            "search-spaces" => {
                let ordered = self.ordered_spaces(layout);
                let first = ordered.first().map(palette_key).unwrap_or_default();
                let _ = self.open_palette("spaces", layout_snap.focused_pane_id);
                let _ = self.commit(|inner| {
                    inner.snapshot.palette_selected_id = first;
                });
                Ok(true)
            }
            "keyboard-settings" => {
                let _ = self.set_settings_state(true, String::from("keyboard"));
                Ok(true)
            }
            "settings" => {
                let _ = self.set_settings_state(true, String::new());
                Ok(true)
            }
            "toggle-sidebar" => {
                if let Some(sidebar_chrome) = self.sidebar_chrome.get() {
                    sidebar_chrome.toggle_sidebar();
                }
                Ok(true)
            }
            "toggle-scratch" => {
                let _ = self.toggle_scratch();
                Ok(true)
            }
            "new-space" => {
                let before_ids: std::collections::HashSet<SpaceId> = layout_snap
                    .spaces
                    .iter()
                    .map(|space| space.id.as_ref().clone())
                    .collect();
                let mut next = layout
                    .dispatch_intent_async(LayoutShellIntent::CreateSpace {
                        name: None,
                        folder: None,
                        command: None,
                        environment_id: None,
                        machine_id: None,
                    })
                    .await
                    .map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
                if let Some(created) = next
                    .spaces
                    .iter()
                    .find(|space| !before_ids.contains(space.id.as_ref()))
                    .map(|space| space.id.as_ref().clone())
                    && next.active_space_id.as_ref() != Some(&created)
                {
                    next = layout
                        .dispatch_intent_async(LayoutShellIntent::SelectSpace {
                            target: None,
                            space_id: created,
                        })
                        .await
                        .map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
                }
                if let Some(space) = next.active_space_id.as_ref() {
                    self.record_space_visit(space);
                }
                Ok(true)
            }
            "new-tab" => {
                let _ = layout
                    .dispatch_intent_async(LayoutShellIntent::CreateTab {
                        target: None,
                        space_id: None,
                        command: None,
                        name: None,
                    })
                    .await
                    .map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
                Ok(true)
            }
            "new-terminal" => {
                let target_space = layout_snap.active_space_id;
                if target_space.is_empty() {
                    return Ok(false);
                }
                let _ = self.set_new_terminal_dialog_state(true, target_space.as_ref());
                Ok(true)
            }
            "split-right" | "split-down" | "split-left" | "split-up" => {
                if !layout.can_split_focused_terminal() {
                    return Ok(false);
                }
                let direction = match action {
                    "split-right" => SplitDirection::Right,
                    "split-down" => SplitDirection::Down,
                    "split-left" => SplitDirection::Left,
                    _ => SplitDirection::Up,
                };
                let _ = layout
                    .dispatch_intent_async(LayoutShellIntent::CreateSplit {
                        pane_id: None,
                        direction,
                        command: None,
                        name: None,
                    })
                    .await
                    .map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
                Ok(true)
            }
            "toggle-pane-zoom" => {
                if let Some(scratch) = self.scratch_owns_focus() {
                    let _ = scratch.toggle_zoom();
                    return Ok(true);
                }
                let _ = layout
                    .dispatch_intent_async(LayoutShellIntent::ToggleZoomPane)
                    .await
                    .map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
                Ok(true)
            }
            "close-pane" => {
                let _ = layout
                    .dispatch_intent_async(LayoutShellIntent::ClosePane {
                        space_id: None,
                        tab_id: None,
                        pane_id: None,
                        disposition: Some(CloseDisposition::Keep),
                    })
                    .await
                    .map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
                Ok(true)
            }
            "close-tab" => {
                let _ = layout
                    .dispatch_intent_async(LayoutShellIntent::CloseTab {
                        space_id: None,
                        tab_id: None,
                        disposition: Some(CloseDisposition::Keep),
                    })
                    .await
                    .map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
                Ok(true)
            }
            "reopen-closed" => {
                let _ = layout
                    .dispatch_intent_async(LayoutShellIntent::ReopenClosed)
                    .await
                    .map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
                Ok(true)
            }
            "previous-tab" => {
                let _ = layout
                    .dispatch_intent_async(LayoutShellIntent::StepTab { delta: -1 })
                    .await
                    .map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
                Ok(true)
            }
            "next-tab" => {
                let _ = layout
                    .dispatch_intent_async(LayoutShellIntent::StepTab { delta: 1 })
                    .await
                    .map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
                Ok(true)
            }
            "previous-pane" => {
                let _ = layout
                    .dispatch_intent_async(LayoutShellIntent::StepPaneFocus { delta: -1 })
                    .await
                    .map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
                Ok(true)
            }
            "next-pane" => {
                let _ = layout
                    .dispatch_intent_async(LayoutShellIntent::StepPaneFocus { delta: 1 })
                    .await
                    .map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
                Ok(true)
            }
            "insert-file" => {
                let _ = layout
                    .dispatch_intent_async(LayoutShellIntent::InsertFile { pane_id: None })
                    .await
                    .map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
                Ok(true)
            }
            "copy-terminal-id" => {
                let _ = layout
                    .dispatch_intent_async(LayoutShellIntent::CopyTerminalId { terminal_id: None })
                    .await
                    .map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
                Ok(true)
            }
            "font-increase" => {
                let _ = workbench
                    .step_terminal_font_size(1)
                    .map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
                Ok(true)
            }
            "font-decrease" => {
                let _ = workbench
                    .step_terminal_font_size(-1)
                    .map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
                Ok(true)
            }
            "font-reset" => {
                let _ = workbench
                    .step_terminal_font_size(0)
                    .map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
                Ok(true)
            }
            select_tab
                if select_tab.starts_with("select-tab-") || select_tab == "select-last-tab" =>
            {
                let tabs = layout.snapshot().tabs;
                let target = match select_tab.strip_prefix("select-tab-") {
                    None => tabs.last(),
                    Some(position) => position
                        .parse::<usize>()
                        .ok()
                        .and_then(|position| tabs.get(position.checked_sub(1)?)),
                };
                let Some(tab) = target else {
                    return Ok(false);
                };
                let _ = layout
                    .dispatch_intent_async(LayoutShellIntent::SelectTab {
                        space_id: None,
                        tab_id: tab.id.as_ref().clone(),
                        restored: false,
                    })
                    .await
                    .map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
                Ok(true)
            }
            _ => Ok(false),
        }
    }

    fn ordered_spaces(&self, layout: &LayoutController) -> Vec<SpaceId> {
        let layout_snap = layout.snapshot();
        let active = layout_snap.active_space_id.as_ref();
        let visit_order = self
            .inner
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .space_visit_order
            .clone();
        let mut non_current = Vec::new();
        for visited in visit_order {
            if Some(&visited) != active
                && layout_snap.spaces.iter().any(|s| s.id.as_ref() == &visited)
            {
                non_current.push(visited);
            }
        }
        for space in &layout_snap.spaces {
            let id = space.id.as_ref();
            if Some(id) != active && !non_current.contains(id) {
                non_current.push(id.clone());
            }
        }
        if let Some(active) = active
            && layout_snap.spaces.iter().any(|s| s.id.as_ref() == active)
        {
            non_current.push(active.clone());
        }
        non_current
    }

    fn palette_navigable_ids(&self, layout: &LayoutController) -> Vec<PaletteItemId> {
        let snap = self.snapshot();
        if snap.palette_scope_stack.last().map(String::as_str) == Some("spaces") {
            return self
                .ordered_spaces(layout)
                .iter()
                .filter_map(|id| id.as_str().parse().ok())
                .collect();
        }
        let layout_snap = layout.snapshot();
        if snap
            .palette_scope_stack
            .last()
            .is_some_and(|s| s.starts_with("inside:"))
        {
            return layout_snap
                .tabs
                .iter()
                .filter_map(|tab| tab.id.as_str().parse().ok())
                .collect();
        }
        layout_snap
            .spaces
            .iter()
            .map(|space| space.id.as_str())
            .chain(
                layout_snap
                    .panes
                    .iter()
                    .map(|pane| pane.terminal_id.as_str()),
            )
            .filter_map(|id| id.parse().ok())
            .collect()
    }
}

fn palette_key(id: &impl AsRef<str>) -> OptionalJsId<PaletteItemId> {
    id.as_ref().parse().ok().into()
}

fn step_selection<T: Clone + AsRef<str>>(ids: &[T], current: &str, delta: isize) -> Option<T> {
    if ids.is_empty() {
        return None;
    }
    let len = isize::try_from(ids.len()).ok()?;
    let index = ids
        .iter()
        .position(|id| id.as_ref() == current)
        .map_or(Some(if delta > 0 { -1 } else { 0 }), |i| {
            isize::try_from(i).ok()
        })?;
    let next = (index + delta).rem_euclid(len) as usize;
    ids.get(next).cloned()
}

fn clear_diagnostic_result(snapshot: &mut ShortcutsSnapshot) {
    snapshot.diagnostic_last_chord.clear();
    snapshot.diagnostic_last_owner.clear();
    snapshot.diagnostic_last_action.clear();
    snapshot.diagnostic_last_executable = false;
}

/// Checks whether a canonical NSH keystroke is an editor-protected shortcut that must NEVER be
/// registered with `when: "always"` (ADR-0087 Gate 4).
#[must_use]
pub fn is_editor_protected_keystroke(keystroke: &str) -> bool {
    let normalized = normalize_keystroke(keystroke);
    EDITOR_PROTECTED_KEYSTROKES.contains(&normalized.as_str())
}

/// Checks whether a canonical NSH keystroke is platform-reserved by macOS and NSH (`keymap.bind` throws).
#[must_use]
pub fn is_macos_reserved_keystroke(keystroke: &str) -> bool {
    let normalized = normalize_keystroke(keystroke);
    MACOS_RESERVED_KEYSTROKES.contains(&normalized.as_str())
}

/// Normalizes an NSH keystroke into canonical `ctrl+alt+shift+cmd+<key>` order.
#[must_use]
pub fn normalize_keystroke(raw: &str) -> String {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return String::new();
    }
    let parts: Vec<&str> = lower.split('+').collect();
    let Some((&key_part, mod_parts)) = parts.split_last() else {
        return String::new();
    };
    let mut ctrl = false;
    let mut alt = false;
    let mut shift = false;
    let mut cmd = false;
    for part in mod_parts {
        match *part {
            "ctrl" | "control" => ctrl = true,
            "alt" | "option" | "opt" => alt = true,
            "shift" => shift = true,
            "cmd" | "command" | "meta" | "super" | "mod" | "cmdorctrl" => cmd = true,
            _ => {}
        }
    }
    let mut out = String::new();
    if ctrl {
        out.push_str("ctrl+");
    }
    if alt {
        out.push_str("alt+");
    }
    if shift {
        out.push_str("shift+");
    }
    if cmd {
        out.push_str("cmd+");
    }
    let normalized_key = match key_part {
        "plus" => "=",
        "return" => "enter",
        "esc" => "escape",
        "arrowup" => "up",
        "arrowdown" => "down",
        "arrowleft" => "left",
        "arrowright" => "right",
        other => other,
    };
    out.push_str(normalized_key);
    out
}

fn event_to_canonical_keystroke(event: &ShortcutKeyEvent) -> String {
    let mut out = String::new();
    if event.ctrl {
        out.push_str("ctrl+");
    }
    if event.alt {
        out.push_str("alt+");
    }
    if event.shift {
        out.push_str("shift+");
    }
    if event.meta {
        out.push_str("cmd+");
    }
    let key = match event.key.as_str() {
        " " => String::from("space"),
        "+" => String::from("="),
        "ArrowUp" => String::from("up"),
        "ArrowDown" => String::from("down"),
        "ArrowLeft" => String::from("left"),
        "ArrowRight" => String::from("right"),
        other => other.to_ascii_lowercase(),
    };
    out.push_str(&key);
    normalize_keystroke(&out)
}

fn find_matching_binding(
    snap: &ShortcutsSnapshot,
    keystroke: &str,
    focus: &str,
    is_editing: bool,
) -> Option<RegisteredKeyBindingVm> {
    snap.registered_bindings.iter().find_map(|binding| {
        if normalize_keystroke(&binding.keystroke) != keystroke {
            return None;
        }
        if binding.when == TERMINAL_ONLY_WHEN || (is_editing && binding.when == "notEditing") {
            return None;
        }
        let scope_ok = match binding.scope.as_str() {
            "workbench" => focus != "terminal",
            "terminal" => focus == "terminal",
            // "application" and unknown scopes.
            _ => true,
        };
        if !scope_ok {
            return None;
        }
        Some(binding.clone())
    })
}

fn encode_and_send_terminal_key(
    pane: &sigo_terminal_client::TerminalPane,
    event: &ShortcutKeyEvent,
) -> bool {
    let mut mods = KeyMods::NONE;
    if event.ctrl {
        mods = mods.union(KeyMods::CTRL);
    }
    if event.alt {
        mods = mods.union(KeyMods::ALT);
    }
    if event.shift {
        mods = mods.union(KeyMods::SHIFT);
    }
    if event.meta {
        mods = mods.union(KeyMods::SUPER);
    }
    let code_str = if event.code.is_empty() {
        event.key.as_str()
    } else {
        event.code.as_str()
    };
    let (key, unshifted) = key_from_dom_code_or_key(code_str, &event.key);
    let action = if event.repeat {
        KeyAction::Repeat
    } else {
        KeyAction::Press
    };
    let press_bytes = pane.send_key_with_pane_option(&KeyInput {
        action,
        key,
        mods,
        consumed_mods: KeyMods::NONE,
        composing: false,
        text: if event.ctrl || event.meta {
            ""
        } else {
            event.key.as_str()
        },
        unshifted_codepoint: unshifted,
    });
    // Emit matching key release for Kitty enhanced keyboard mode (`DP-114`).
    let release_bytes = pane.send_key_with_pane_option(&KeyInput {
        action: KeyAction::Release,
        key,
        mods,
        consumed_mods: KeyMods::NONE,
        composing: false,
        text: "",
        unshifted_codepoint: unshifted,
    });
    press_bytes > 0 || release_bytes > 0
}

fn key_from_dom_code_or_key(code: &str, key: &str) -> (i32, u32) {
    let macos_code = match code {
        "KeyA" | "a" | "A" => Some(0_u16),
        "KeyB" | "b" | "B" => Some(11),
        "KeyC" | "c" | "C" => Some(8),
        "KeyD" | "d" | "D" => Some(2),
        "KeyE" | "e" | "E" => Some(14),
        "KeyF" | "f" | "F" => Some(3),
        "KeyG" | "g" | "G" => Some(5),
        "KeyH" | "h" | "H" => Some(4),
        "KeyI" | "i" | "I" => Some(34),
        "KeyJ" | "j" | "J" => Some(38),
        "KeyK" | "k" | "K" => Some(40),
        "KeyL" | "l" | "L" => Some(37),
        "KeyM" | "m" | "M" => Some(46),
        "KeyN" | "n" | "N" => Some(45),
        "KeyO" | "o" | "O" => Some(31),
        "KeyP" | "p" | "P" => Some(35),
        "KeyQ" | "q" | "Q" => Some(12),
        "KeyR" | "r" | "R" => Some(15),
        "KeyS" | "s" | "S" => Some(1),
        "KeyT" | "t" | "T" => Some(17),
        "KeyU" | "u" | "U" => Some(32),
        "KeyV" | "v" | "V" => Some(9),
        "KeyW" | "w" | "W" => Some(13),
        "KeyX" | "x" | "X" => Some(7),
        "KeyY" | "y" | "Y" => Some(16),
        "KeyZ" | "z" | "Z" => Some(6),
        "Enter" => Some(36),
        "Escape" => Some(53),
        "Tab" => Some(48),
        "Space" | " " => Some(49),
        _ => None,
    };
    if let Some(kc) = macos_code {
        return keys::from_macos_keycode(kc);
    }
    let ch = key.chars().next().unwrap_or('\0') as u32;
    (0, ch)
}

pub(crate) fn resolve_data_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("SIGO_TEST_DATA_DIR")
        && !dir.is_empty()
    {
        return PathBuf::from(dir);
    }
    if let Some(dir) = std::env::var_os("SIGO_STATE_DIR")
        && !dir.is_empty()
    {
        return PathBuf::from(dir);
    }
    if let Some(dir) = std::env::var_os("XDG_CONFIG_HOME")
        && !dir.is_empty()
    {
        return PathBuf::from(dir).join("sigo");
    }
    if let Some(home) = std::env::var_os("HOME")
        && !home.is_empty()
    {
        return PathBuf::from(home).join(".config").join("sigo");
    }
    std::env::temp_dir().join("sigo-shortcuts")
}

fn apply_scratch_item_state(
    item: &mut NativeMenuItemVm,
    open: bool,
    enabled: bool,
    status_dot: bool,
    generation: u64,
) {
    item.title = String::from(if open {
        "Hide Scratch"
    } else {
        "Toggle Scratch"
    });
    item.display_label = if item.shortcut_label.is_empty() {
        item.title.clone()
    } else {
        format!("{}  {}", item.title, item.shortcut_label)
    };
    item.enabled = enabled;
    item.status_dot = status_dot && !open;
    item.generation = generation;
}

fn validate_preferences_json(raw: &str) -> Result<String, ShortcutError> {
    if raw.len() > MAX_KEYBOARD_BACKUP_BYTES {
        return Err(ShortcutError::InvalidPreferences(String::from(
            "payload exceeds 32768 byte limit",
        )));
    }
    let value: serde_json::Value = serde_json::from_str(raw)
        .map_err(|err| ShortcutError::InvalidPreferences(err.to_string()))?;
    let Some(obj) = value.as_object() else {
        return Err(ShortcutError::InvalidPreferences(String::from(
            "expected JSON object",
        )));
    };
    if obj.get("version").and_then(serde_json::Value::as_u64) != Some(3) {
        return Err(ShortcutError::InvalidPreferences(String::from(
            "version must be 3",
        )));
    }
    if obj.get("host").and_then(serde_json::Value::as_str) != Some("desktop") {
        return Err(ShortcutError::InvalidPreferences(String::from(
            "host must be \"desktop\"",
        )));
    }
    if !obj
        .get("platform")
        .and_then(serde_json::Value::as_str)
        .is_some_and(|p| matches!(p, "macos" | "windows" | "linux" | "other"))
    {
        return Err(ShortcutError::InvalidPreferences(String::from(
            "invalid platform",
        )));
    }
    if obj
        .get("autoCopy")
        .and_then(serde_json::Value::as_bool)
        .is_none()
    {
        return Err(ShortcutError::InvalidPreferences(String::from(
            "autoCopy must be boolean",
        )));
    }
    let Some(bindings) = obj.get("bindings").and_then(serde_json::Value::as_array) else {
        return Err(ShortcutError::InvalidPreferences(String::from(
            "bindings must be array",
        )));
    };
    if bindings.len() > 64 {
        return Err(ShortcutError::InvalidPreferences(String::from(
            "bindings exceeds 64 entries",
        )));
    }
    serde_json::to_string(&value).map_err(|err| ShortcutError::InvalidPreferences(err.to_string()))
}

fn validate_json_object(raw: &str, label: &str) -> Result<String, ShortcutError> {
    if raw.len() > 262_144 {
        return Err(ShortcutError::InvalidPaletteData(format!(
            "{label} exceeds size limit"
        )));
    }
    let value: serde_json::Value = serde_json::from_str(raw)
        .map_err(|err| ShortcutError::InvalidPaletteData(format!("{label}: {err}")))?;
    if !value.is_object() {
        return Err(ShortcutError::InvalidPaletteData(format!(
            "{label} must be a JSON object"
        )));
    }
    serde_json::to_string(&value)
        .map_err(|err| ShortcutError::InvalidPaletteData(format!("{label}: {err}")))
}

fn load_validated_preferences(path: &Path) -> Option<String> {
    let raw = std::fs::read_to_string(path).ok()?;
    validate_preferences_json(&raw).ok()
}

fn load_json_object(path: &Path) -> Option<String> {
    let raw = std::fs::read_to_string(path).ok()?;
    validate_json_object(&raw, "persisted palette data").ok()
}

/// Replaces a `0600` file in one step, so a reader never sees half of it.
pub(crate) fn write_private_file(path: &Path, content: &str) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, content)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600))?;
    }
    std::fs::rename(&tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::ShellStore;

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "sigo-shortcuts-test-{label}-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn settings_reopen_remembers_section_and_directed_entry_takes_precedence() {
        let dir = temp_dir("settings-window");
        let controller = ShortcutsController::new(dir.clone());
        let first = controller.set_settings_state(true, String::new());
        assert_eq!(first.settings_section, "general");

        let selected = controller.set_settings_state(true, String::from("terminal"));
        assert_eq!(selected.settings_section, "terminal");
        controller.set_settings_state(false, String::new());
        let reopened = controller.set_settings_state(true, String::new());
        assert_eq!(reopened.settings_section, "terminal");
        let directed = controller.set_settings_state(true, String::from("computer"));
        assert_eq!(directed.settings_section, "computer");
        let repeated = controller.set_settings_state(true, String::new());
        assert!(repeated.settings_request > directed.settings_request);
        assert_eq!(repeated.settings_section, "computer");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn new_terminal_dialog_state_opens_for_target_space_and_ignores_missing_space() {
        let dir = temp_dir("new-terminal-dialog");
        let controller = ShortcutsController::new(dir.clone());

        let ignored = controller.set_new_terminal_dialog_state(true, None);
        assert!(!ignored.new_terminal_dialog_open);
        assert_eq!(ignored.new_terminal_target_space_id.as_str(), "");

        let opened =
            controller.set_new_terminal_dialog_state(true, Some(&SpaceId::from_static("sp-1")));
        assert!(opened.new_terminal_dialog_open);
        assert_eq!(opened.new_terminal_target_space_id.as_str(), "sp-1");

        let closed = controller.close_new_terminal_dialog();
        assert!(!closed.new_terminal_dialog_open);
        assert_eq!(closed.new_terminal_target_space_id.as_str(), "");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn persists_preferences_with_0600_permissions_and_reloads_across_restart() {
        let dir = temp_dir("persist");
        let controller = ShortcutsController::new(dir.clone());
        let custom = r#"{"version":3,"host":"desktop","platform":"macos","autoCopy":true,"bindings":[{"action":"toggle-sidebar","scope":"terminal","kind":"bind","trigger":{"kind":"physical","code":"KeyY","modifiers":["Control","Shift"]}}]}"#;
        let saved = controller.save_preferences(custom).unwrap();
        assert!(saved.preferences_json.contains("\"autoCopy\":true"));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(controller.preferences_path())
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }

        let reloaded = ShortcutsController::new(dir.clone());
        assert_eq!(reloaded.snapshot().preferences_json, saved.preferences_json);

        let backup = dir.join("backup.json");
        reloaded.export_preferences(&backup).unwrap();
        assert_eq!(
            std::fs::read_to_string(&backup).unwrap(),
            saved.preferences_json
        );

        let reset = reloaded.reset_all_preferences().unwrap();
        assert!(reset.preferences_json.contains("\"autoCopy\":false"));
        assert!(reset.preferences_json.contains("\"bindings\":[]"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_editor_keys_with_always_and_macos_reserved_keystrokes() {
        let dir = temp_dir("guardrails");
        let controller = ShortcutsController::new(dir.clone());

        for editor_key in EDITOR_PROTECTED_KEYSTROKES {
            let err = controller
                .sync_runtime_bindings(RuntimeSyncPayload {
                    menu_items: Vec::new(),
                    registered_bindings: vec![RegisteredKeyBindingVm {
                        action: String::from("toggle-sidebar"),
                        keystroke: (*editor_key).to_owned(),
                        when: String::from("always"),
                        repeat: false,
                        scope: String::from("application"),
                        label: String::from("⌘B"),
                    }],
                    terminal_pass_chords: Vec::new(),
                    target_space_id: Default::default(),
                    target_pane_id: Default::default(),
                })
                .unwrap_err();
            assert!(matches!(err, ShortcutError::ForbiddenBinding(_)));
        }

        // `cmd+b` with `when: "notEditing"` is allowed!
        let ok = controller
            .sync_runtime_bindings(RuntimeSyncPayload {
                menu_items: Vec::new(),
                registered_bindings: vec![RegisteredKeyBindingVm {
                    action: String::from("toggle-sidebar"),
                    keystroke: String::from("cmd+b"),
                    when: String::from("notEditing"),
                    repeat: false,
                    scope: String::from("application"),
                    label: String::from("⌘B"),
                }],
                terminal_pass_chords: Vec::new(),
                target_space_id: Default::default(),
                target_pane_id: Default::default(),
            })
            .unwrap();
        assert_eq!(ok.keymap_revision, 1);

        for reserved in MACOS_RESERVED_KEYSTROKES {
            let err = controller
                .sync_runtime_bindings(RuntimeSyncPayload {
                    menu_items: Vec::new(),
                    registered_bindings: vec![RegisteredKeyBindingVm {
                        action: String::from("toggle-sidebar"),
                        keystroke: (*reserved).to_owned(),
                        when: String::from("notEditing"),
                        repeat: false,
                        scope: String::from("workbench"),
                        label: String::new(),
                    }],
                    terminal_pass_chords: Vec::new(),
                    target_space_id: Default::default(),
                    target_pane_id: Default::default(),
                })
                .unwrap_err();
            assert!(matches!(err, ShortcutError::ForbiddenBinding(_)));
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn stale_menu_handle_rejected_and_diagnostic_suppresses_zoom() {
        let dir = temp_dir("menu-diag");
        let controller = ShortcutsController::new(dir.clone());
        let store = ShellStore::new();
        let workbench = WorkbenchManager::new(store);
        let layout = LayoutController::new(workbench.clone());
        let rt = tokio::runtime::Runtime::new().unwrap();

        let synced = controller
            .sync_runtime_bindings(RuntimeSyncPayload {
                menu_items: vec![NativeMenuItemVm {
                    id: "new-terminal".parse().unwrap(),
                    menu: String::from("terminal"),
                    title: String::from("New terminal"),
                    shortcut_label: String::new(),
                    display_label: String::from("New terminal"),
                    accelerator: String::new(),
                    enabled: true,
                    status_dot: false,
                    generation: 0,
                    target_space_id: SpaceId::from_static("sp-old").into(),
                }],
                registered_bindings: Vec::new(),
                terminal_pass_chords: Vec::new(),
                target_space_id: SpaceId::from_static("sp-old").into(),
                target_pane_id: PaneId::from_static("p-1").into(),
            })
            .unwrap();
        let old_gen = synced.menu_generation;

        // Moving target Space bumps menu generation.
        let _ = controller
            .sync_runtime_bindings(RuntimeSyncPayload {
                menu_items: synced.menu_items,
                registered_bindings: Vec::new(),
                terminal_pass_chords: Vec::new(),
                target_space_id: SpaceId::from_static("sp-new").into(),
                target_pane_id: PaneId::from_static("p-1").into(),
            })
            .unwrap();

        let stale = rt
            .block_on(controller.invoke_menu_item(
                &"new-terminal".parse().unwrap(),
                Some(old_gen),
                Some(&SpaceId::from_static("sp-old")),
                &layout,
                &workbench,
            ))
            .unwrap();
        assert_eq!(stale.outcome, "stale");
        assert!(!stale.executed);
        assert!(!controller.snapshot().new_terminal_dialog_open);

        // Diagnostic focus records `Cmd+=` and clears the record on blur.
        let _ = controller.sync_diagnostic_state(DiagnosticStateUpdate {
            open: true,
            focused: true,
            context: String::from("workbench"),
            last_chord: String::new(),
            last_owner: String::new(),
            last_action: String::new(),
            last_executable: false,
        });
        let diag_outcome = rt
            .block_on(controller.dispatch_key_event(
                ShortcutKeyEvent {
                    phase: String::from("keyDown"),
                    key: String::from("="),
                    code: String::from("Equal"),
                    ctrl: false,
                    alt: false,
                    shift: false,
                    meta: true,
                    repeat: false,
                    composing: false,
                    focus: String::from("diagnostic"),
                    pane_id: None,
                },
                &layout,
                &workbench,
            ))
            .unwrap();
        assert_eq!(diag_outcome.handled_by, "diagnostic");
        assert_eq!(diag_outcome.snapshot.diagnostic_last_owner, "host");

        let _ = controller.sync_diagnostic_state(DiagnosticStateUpdate {
            open: true,
            focused: false,
            context: String::from("workbench"),
            last_chord: String::new(),
            last_owner: String::new(),
            last_action: String::new(),
            last_executable: false,
        });
        assert_eq!(controller.snapshot().diagnostic_last_chord, "");

        let _ = std::fs::remove_dir_all(&dir);
    }
    #[test]
    fn scratch_menu_item_tracks_open_state_availability_and_hidden_foreground_dot() {
        let dir = temp_dir("scratch-menu");
        let controller = ShortcutsController::new(dir.clone());
        let _ = controller
            .sync_runtime_bindings(RuntimeSyncPayload {
                menu_items: vec![NativeMenuItemVm {
                    id: "toggle-scratch".parse().unwrap(),
                    menu: String::from("view"),
                    title: String::from("Toggle Scratch"),
                    shortcut_label: String::from("⌘J"),
                    display_label: String::from("Toggle Scratch  ⌘J"),
                    accelerator: String::new(),
                    enabled: true,
                    status_dot: false,
                    generation: 0,
                    target_space_id: Default::default(),
                }],
                registered_bindings: Vec::new(),
                terminal_pass_chords: Vec::new(),
                target_space_id: Default::default(),
                target_pane_id: Default::default(),
            })
            .unwrap();
        let hidden = controller.set_scratch_menu_state(false, true, true);
        let item = hidden
            .menu_items
            .iter()
            .find(|i| i.id.as_str() == "toggle-scratch")
            .unwrap();
        assert_eq!(item.title, "Toggle Scratch");
        assert_eq!(item.display_label, "Toggle Scratch  ⌘J");
        assert!(item.enabled);
        assert!(item.status_dot);
        let open = controller.set_scratch_menu_state(true, true, false);
        let item = open
            .menu_items
            .iter()
            .find(|i| i.id.as_str() == "toggle-scratch")
            .unwrap();
        assert_eq!(item.title, "Hide Scratch");
        assert_eq!(item.display_label, "Hide Scratch  ⌘J");
        assert!(item.enabled);
        assert!(!item.status_dot);
        let offline = controller.set_scratch_menu_state(false, false, true);
        let item = offline
            .menu_items
            .iter()
            .find(|i| i.id.as_str() == "toggle-scratch")
            .unwrap();
        assert_eq!(item.title, "Toggle Scratch");
        assert!(!item.enabled);
        assert!(!item.status_dot);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
