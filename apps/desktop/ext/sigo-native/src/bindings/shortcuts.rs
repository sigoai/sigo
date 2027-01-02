pub(crate) mod palette;
pub(crate) mod preferences;
pub(crate) mod snapshot;

use palette::{Favorites, PaletteMemory};
use preferences::KeyboardPreferences;

use super::signals::{latest, mapped_signal};
use crate::binding_id::{JsId, OptionalJsId};
use crate::composition::{CompositionRoot, root};
use crate::{
    DiagnosticStateUpdate, PaletteStateUpdate, RuntimeSyncPayload, ShortcutError,
    ShortcutsSnapshot, TerminalCommandQueue,
};
use nsh_core::prelude::{ModuleCx, Signal, module};
use sigo_command_client::Command;
use sigo_types::id::{PaneId, SpaceId};

/// Native keyboard shortcuts, Command palette, and `0600` keyboard preferences bridge exposed to
/// TSX via `import { SigoShortcuts } from "sigo-native"` (`SIGO-1057`).
#[module]
pub struct SigoShortcuts;

fn shortcuts_root() -> Result<std::sync::Arc<CompositionRoot>, ShortcutError> {
    root().map_err(|err| ShortcutError::Dispatch(err.to_string()))
}

async fn apply(command: Command) -> Result<ShortcutsSnapshot, ShortcutError> {
    shortcuts_root()?.shortcuts.apply(command).await
}

#[module]
#[expect(clippy::needless_pass_by_value, reason = "NSH by value")]
impl SigoShortcuts {
    /// Returns a read-only reactive signal of `ShortcutsSnapshot` (decoupled from `ShellSnapshot`).
    pub fn snapshot(_cx: &mut ModuleCx) -> Signal<ShortcutsSnapshot> {
        mapped_signal(|active| active.shortcuts.client().subscribe())
    }

    /// Returns workbench commands pressed while a native terminal owned the keyboard.
    pub fn terminal_commands(_cx: &mut ModuleCx) -> Signal<TerminalCommandQueue> {
        mapped_signal(|active| active.shortcuts.client().subscribe_terminal_commands())
    }

    /// 0 while Command is not held alone in the workbench window, else a number that changes with
    /// every key pressed during the hold.
    pub fn command_hold(_cx: &mut ModuleCx) -> Signal<u32> {
        latest(|active| active.command_hold.subscribe(), 0)
    }

    /// Grows by one each time Command is pressed twice, quickly and alone, in the workbench window.
    pub fn command_twice(_cx: &mut ModuleCx) -> Signal<u32> {
        latest(|active| active.command_hold.subscribe_double(), 0)
    }

    /// Drops terminal commands up to `sequence` once TSX has run them.
    pub async fn ack_terminal_commands(sequence: u64) -> Result<(), ShortcutError> {
        shortcuts_root()?
            .shortcuts
            .client()
            .ack_terminal_commands(sequence)
            .await
    }

    /// Validates and persists keyboard preferences (`0600`).
    pub async fn save_preferences(
        preferences: KeyboardPreferences,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        apply(Command::SavePreferences(preferences.into())).await
    }

    /// Writes the current keyboard preferences to a path from the system's save dialog.
    pub async fn export_preferences(path: String) -> Result<(), ShortcutError> {
        shortcuts_root()?
            .shortcuts
            .client()
            .apply(Command::ExportPreferences(path.into()))
            .await
            .map(|_| ())
    }

    /// Resets all keyboard preferences to macOS desktop defaults (`0600`).
    pub async fn reset_all() -> Result<ShortcutsSnapshot, ShortcutError> {
        apply(Command::SavePreferences(
            sigo_command_client::KeyboardPreferences::default(),
        ))
        .await
    }

    /// Persists `@sigo/commands` palette memory (`0600`).
    pub async fn save_palette_memory(
        memory: PaletteMemory,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        apply(Command::SaveMemory(memory.into())).await
    }

    /// Persists `@sigo/commands` palette favorites (`0600`).
    pub async fn save_palette_favorites(
        favorites: Favorites,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        apply(Command::SaveFavorites(favorites.into())).await
    }

    /// Synchronizes live NSH `keymap.bind(...)` registrations and native menu items from TSX.
    pub async fn sync_runtime_bindings(
        payload: RuntimeSyncPayload,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        apply(Command::SyncBindings(payload.into())).await
    }

    /// Mirrors TSX Command palette UI state into `ShortcutsSnapshot`.
    pub async fn sync_palette_state(
        update: PaletteStateUpdate,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        apply(Command::SyncPalette(update.into())).await
    }

    /// Opens or closes Keyboard Settings (`section`: `"keyboard"` or `"general"`).
    pub async fn set_settings_state(
        open: bool,
        section: String,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        apply(Command::Settings { open, section }).await
    }

    /// Syncs Shortcut Diagnostic capture field state (`DP-117`).
    pub async fn sync_diagnostic_state(
        update: DiagnosticStateUpdate,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        apply(Command::SyncDiagnostic(update.into())).await
    }

    /// Opens the native Command palette (`scope`: `""`, `"commands"`, `"spaces"`).
    pub async fn open_palette(
        scope: String,
        restore_pane_id: OptionalJsId<PaneId>,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        apply(Command::OpenPalette {
            scope,
            restore: restore_pane_id.into_inner(),
        })
        .await
    }

    /// Opens the Command palette on every computer with `query` already typed.
    pub async fn search_everywhere(
        query: String,
        restore_pane_id: OptionalJsId<PaneId>,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        apply(Command::SearchEverywhere {
            query,
            restore: restore_pane_id.into_inner(),
        })
        .await
    }

    /// Opens or closes the `DeskNewTerminal` dialog for `target_space_id` (sidebar `+`, native
    /// menu, and Command palette `New terminal`).
    pub async fn set_new_terminal_dialog_state(
        open: bool,
        target_space_id: OptionalJsId<SpaceId>,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        apply(Command::SetNewTerminalDialog {
            open,
            target: target_space_id.into_inner(),
        })
        .await
    }

    /// Closes the native Command palette.
    pub async fn close_palette() -> Result<ShortcutsSnapshot, ShortcutError> {
        apply(Command::ClosePalette).await
    }

    /// Toggles Scratch without disturbing active terminal pane PTY dimensions (`DP-107`, `DP-112`).
    pub async fn toggle_scratch() -> Result<ShortcutsSnapshot, ShortcutError> {
        let active = shortcuts_root()?;
        let _ = active.scratch.toggle().await;
        Ok(active.shortcuts.snapshot())
    }

    /// Records a Space visit in most-recently-used order for Spaces quick-switch (`DP-105`).
    pub async fn record_space_visit(space_id: JsId<SpaceId>) -> Result<(), ShortcutError> {
        shortcuts_root()?
            .shortcuts
            .client()
            .apply(Command::Visit(space_id.into_inner()))
            .await
            .map(|_| ())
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
