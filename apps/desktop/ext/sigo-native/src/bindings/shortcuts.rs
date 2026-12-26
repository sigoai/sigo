pub(crate) mod snapshot;

use super::signals::{root_signal, watch_signal};
use crate::binding_id::{JsId, OptionalJsId};
use crate::composition::{CompositionRoot, root};
use crate::{
    DiagnosticStateUpdate, PaletteStateUpdate, RuntimeSyncPayload, ShortcutError,
    ShortcutsSnapshot, TerminalCommandQueue,
};
use nsh_core::prelude::{ModuleCx, Signal, module, signal};
use sigo_types::id::{PaneId, SpaceId};

/// Native keyboard shortcuts, Command palette, and `0600` keyboard preferences bridge exposed to
/// TSX via `import { SigoShortcuts } from "sigo-native"` (`SIGO-1057`).
#[module]
pub struct SigoShortcuts;

fn shortcuts_root() -> Result<&'static CompositionRoot, ShortcutError> {
    root().map_err(|err| ShortcutError::Dispatch(err.to_string()))
}

#[module]
#[expect(clippy::needless_pass_by_value, reason = "NSH by value")]
impl SigoShortcuts {
    /// Returns a read-only reactive signal of `ShortcutsSnapshot` (decoupled from `ShellSnapshot`).
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<ShortcutsSnapshot> {
        root_signal(|active| (active.shortcuts.snapshot(), active.shortcuts.subscribe()))
    }

    /// Returns workbench commands pressed while a native terminal owned the keyboard.
    pub fn terminal_commands(_cx: &mut ModuleCx) -> Signal<TerminalCommandQueue> {
        match root() {
            Ok(active) => watch_signal(
                active.shortcuts.terminal_commands(),
                active.shortcuts.subscribe_terminal_commands(),
            ),
            Err(_) => signal(TerminalCommandQueue::default()),
        }
    }

    /// Drops terminal commands up to `sequence` once TSX has run them.
    pub fn ack_terminal_commands(sequence: u64) -> Result<(), ShortcutError> {
        shortcuts_root()?.shortcuts.ack_terminal_commands(sequence);
        Ok(())
    }

    /// Validates and persists keyboard preferences JSON (`0600`).
    pub fn save_preferences(
        preferences_json: String,
        _cx: &mut ModuleCx,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        shortcuts_root()?
            .shortcuts
            .save_preferences(&preferences_json)
    }

    /// Writes the current keyboard preferences to a path from the system's save dialog.
    pub fn export_preferences(path: String, _cx: &mut ModuleCx) -> Result<(), ShortcutError> {
        shortcuts_root()?
            .shortcuts
            .export_preferences(std::path::Path::new(&path))
    }

    /// Resets all keyboard preferences to macOS desktop defaults (`0600`).
    pub fn reset_all(_cx: &mut ModuleCx) -> Result<ShortcutsSnapshot, ShortcutError> {
        shortcuts_root()?.shortcuts.reset_all_preferences()
    }

    /// Persists `@sigo/commands` palette memory JSON (`0600`).
    pub fn save_palette_memory(
        memory_json: String,
        _cx: &mut ModuleCx,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        shortcuts_root()?
            .shortcuts
            .save_palette_memory(&memory_json)
    }

    /// Persists `@sigo/commands` palette favorites JSON (`0600`).
    pub fn save_palette_favorites(
        favorites_json: String,
        _cx: &mut ModuleCx,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        shortcuts_root()?
            .shortcuts
            .save_palette_favorites(&favorites_json)
    }

    /// Synchronizes live NSH `keymap.bind(...)` registrations and native menu items from TSX.
    pub fn sync_runtime_bindings(
        payload_json: String,
        _cx: &mut ModuleCx,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        let payload: RuntimeSyncPayload = serde_json::from_str(&payload_json)
            .map_err(|err| ShortcutError::InvalidPreferences(err.to_string()))?;
        shortcuts_root()?.shortcuts.sync_runtime_bindings(payload)
    }

    /// Mirrors TSX Command palette UI state into `ShortcutsSnapshot`.
    pub fn sync_palette_state(
        update_json: String,
        _cx: &mut ModuleCx,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        let update: PaletteStateUpdate = serde_json::from_str(&update_json)
            .map_err(|err| ShortcutError::InvalidPaletteData(err.to_string()))?;
        Ok(shortcuts_root()?.shortcuts.sync_palette_state(update))
    }

    /// Opens or closes Keyboard Settings (`section`: `"keyboard"` or `"general"`).
    pub fn set_settings_state(
        open: bool,
        section: String,
        _cx: &mut ModuleCx,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        Ok(shortcuts_root()?
            .shortcuts
            .set_settings_state(open, section))
    }

    /// Syncs Shortcut Diagnostic capture field state (`DP-117`).
    pub fn sync_diagnostic_state(
        update_json: String,
        _cx: &mut ModuleCx,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        let update: DiagnosticStateUpdate = serde_json::from_str(&update_json)
            .map_err(|err| ShortcutError::InvalidPreferences(err.to_string()))?;
        Ok(shortcuts_root()?.shortcuts.sync_diagnostic_state(update))
    }

    /// Opens the native Command palette (`scope`: `""`, `"commands"`, `"spaces"`).
    pub fn open_palette(
        scope: String,
        restore_pane_id: OptionalJsId<PaneId>,
        _cx: &mut ModuleCx,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        Ok(shortcuts_root()?
            .shortcuts
            .open_palette(&scope, restore_pane_id))
    }

    /// Opens or closes the `DeskNewTerminal` dialog for `target_space_id` (sidebar `+`, native
    /// menu, and Command palette `New terminal`).
    pub fn set_new_terminal_dialog_state(
        open: bool,
        target_space_id: OptionalJsId<SpaceId>,
        _cx: &mut ModuleCx,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        Ok(shortcuts_root()?
            .shortcuts
            .set_new_terminal_dialog_state(open, target_space_id.as_ref()))
    }

    /// Closes the native Command palette.
    pub fn close_palette(_cx: &mut ModuleCx) -> Result<ShortcutsSnapshot, ShortcutError> {
        Ok(shortcuts_root()?.shortcuts.close_palette())
    }

    /// Toggles Scratch without disturbing active terminal pane PTY dimensions (`DP-107`, `DP-112`).
    #[expect(
        clippy::unused_async,
        clippy::unused_async_trait_impl,
        reason = "NSH exposes an `async` module function to TSX as a Promise; that is the binding's contract"
    )]
    pub async fn toggle_scratch() -> Result<ShortcutsSnapshot, ShortcutError> {
        let active = shortcuts_root()?;
        let _ = active.scratch.toggle();
        Ok(active.shortcuts.snapshot())
    }

    /// Records a Space visit in most-recently-used order for Spaces quick-switch (`DP-105`).
    pub fn record_space_visit(
        space_id: JsId<SpaceId>,
        _cx: &mut ModuleCx,
    ) -> Result<(), ShortcutError> {
        shortcuts_root()?
            .shortcuts
            .record_space_visit(space_id.as_ref());
        Ok(())
    }

    /// Restores keyboard focus to a mounted terminal pane after dismissing palette (`DP-106`).
    pub fn focus_terminal_pane(
        pane_id: OptionalJsId<PaneId>,
        _cx: &mut ModuleCx,
    ) -> Result<(), ShortcutError> {
        shortcuts_root()?.focus_terminal_pane(pane_id.as_ref());
        Ok(())
    }
}
