//! Native keyboard shortcuts, Command palette state, macOS menu accelerator sync, and
//! `0600` persisted keyboard preferences for Sigo Desktop (`SIGO-1057`, ADR-0087).
//!
//! Kept completely separate from `ShellSnapshot` so palette/shortcut updates never trigger
//! terminal pane re-renders. Contains zero `unsafe` code and zero `sigo-protocol` types.

#[cfg(test)]
use crate::bindings::shortcuts::palette::PaletteVisit;
pub use crate::bindings::shortcuts::snapshot::*;
use crate::bindings::shortcuts::{
    palette::{Favorites, PaletteMemory},
    preferences::KeyboardPreferences,
};
use std::path::{Path, PathBuf};

use crate::ShellRuntime;
use serde::{Deserialize, Serialize};
pub use sigo_command_client::ShortcutError;
use sigo_command_client::{Command, Controller, KeyOwner, PaletteChange};
use sigo_layout_client::{CloseDisposition, SplitDirection};
use sigo_terminal_client::KeyMods;
use sigo_types::id::{PaneId, SpaceId};
use tokio::sync::watch;

use crate::binding_id::{JsId, OptionalJsId};
use crate::layout::{LayoutController, LayoutShellIntent};
use crate::menu_probe::MenuItemId;
use crate::scratch::ScratchController;
use crate::sidebar_chrome::SidebarChromeController;
use crate::terminal_keys::TerminalKeyRoute;
use crate::workbench::WorkbenchManager;
pub use sigo_command_client::normalize_keystroke;
#[cfg(test)]
use sigo_command_client::{EDITOR_PROTECTED_KEYSTROKES, MACOS_RESERVED_KEYSTROKES};
use sigo_web_surface_client::PageZoom;

mod palette;
use palette::palette_key;
use sigo_command_client::step_selection;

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

pub use sigo_command_client::ShortcutKeyEvent;
use sigo_command_client::{encode_and_send_terminal_key, event_to_canonical_keystroke};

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

impl KeyDispatchOutcome {
    fn consumed(
        handled_by: &str,
        action: impl Into<String>,
        keystroke: impl Into<String>,
        snapshot: ShortcutsSnapshot,
    ) -> Self {
        Self {
            handled_by: handled_by.to_owned(),
            action: action.into(),
            keystroke: keystroke.into(),
            consumed: true,
            sent_to_pty: false,
            snapshot,
        }
    }

    fn pass_through(
        handled_by: &str,
        keystroke: impl Into<String>,
        snapshot: ShortcutsSnapshot,
    ) -> Self {
        Self {
            handled_by: handled_by.to_owned(),
            action: String::new(),
            keystroke: keystroke.into(),
            consumed: false,
            sent_to_pty: false,
            snapshot,
        }
    }
}

/// Native composition adapter for the single command owner and its effect ports.
#[derive(Clone)]
pub struct ShortcutsController {
    client: Controller,
    scratch: Option<ScratchController>,
    sidebar_chrome: Option<SidebarChromeController>,
}

impl ShortcutsController {
    pub(crate) fn start_client(runtime: &ShellRuntime, dir: PathBuf) -> Controller {
        let (client, owner) = Controller::new(dir);
        let shutdown = runtime.shutdown_token();
        runtime.spawn_tracked(async move {
            shutdown.run_until_cancelled(owner).await;
        });
        client
    }

    pub(crate) fn new(
        client: Controller,
        scratch: ScratchController,
        sidebar_chrome: SidebarChromeController,
    ) -> Self {
        Self {
            client,
            scratch: Some(scratch),
            sidebar_chrome: Some(sidebar_chrome),
        }
    }

    #[cfg(test)]
    pub(crate) fn from_env(runtime: &ShellRuntime) -> Self {
        Self::with_runtime(runtime, resolve_data_dir())
    }

    #[cfg(test)]
    pub(crate) fn with_runtime(runtime: &ShellRuntime, dir: PathBuf) -> Self {
        Self::with_client(Self::start_client(runtime, dir))
    }

    #[cfg(test)]
    fn with_client(client: Controller) -> Self {
        Self {
            client,
            scratch: None,
            sidebar_chrome: None,
        }
    }

    #[cfg(test)]
    pub(crate) fn client(&self) -> &Controller {
        &self.client
    }

    fn scratch_owns_focus(&self) -> Option<&ScratchController> {
        let scratch = self.scratch.as_ref()?;
        let snap = scratch.snapshot();
        (snap.open && crate::scratch::owns_scratch_focus(&snap.focus_target)).then_some(scratch)
    }

    #[must_use]
    pub fn snapshot(&self) -> ShortcutsSnapshot {
        self.client.snapshot().into()
    }

    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<sigo_command_client::ShortcutsSnapshot> {
        self.client.subscribe()
    }

    #[must_use]
    pub fn terminal_key_route(&self, keystroke: &str, search_open: bool) -> TerminalKeyRoute {
        self.client.terminal_key_route(keystroke, search_open)
    }

    pub fn request_terminal_command(&self, action: String) {
        if let Err(error) = self.client.enqueue_terminal_command(action) {
            tracing::warn!(%error, "failed to queue terminal shortcut");
        }
    }

    #[must_use]
    pub fn subscribe_terminal_commands(
        &self,
    ) -> watch::Receiver<sigo_command_client::TerminalCommandQueue> {
        self.client.subscribe_terminal_commands()
    }

    pub async fn ack_terminal_commands(&self, sequence: u64) -> Result<(), ShortcutError> {
        self.client.ack_terminal_commands(sequence).await
    }

    async fn apply(&self, command: Command) -> Result<ShortcutsSnapshot, ShortcutError> {
        self.client.apply(command).await.map(Into::into)
    }

    pub async fn save_preferences(
        &self,
        preferences: KeyboardPreferences,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        self.apply(Command::SavePreferences(preferences.into()))
            .await
    }

    pub async fn export_preferences(&self, path: &Path) -> Result<(), ShortcutError> {
        self.apply(Command::ExportPreferences(path.to_path_buf()))
            .await
            .map(|_| ())
    }

    pub async fn reset_all_preferences(&self) -> Result<ShortcutsSnapshot, ShortcutError> {
        self.save_preferences(KeyboardPreferences::default()).await
    }

    pub async fn save_palette_memory(
        &self,
        memory: PaletteMemory,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        self.apply(Command::SaveMemory(memory.into())).await
    }

    pub async fn save_palette_favorites(
        &self,
        favorites: Favorites,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        self.apply(Command::SaveFavorites(favorites.into())).await
    }

    pub async fn sync_runtime_bindings(
        &self,
        payload: RuntimeSyncPayload,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        self.apply(Command::SyncBindings(payload.into())).await
    }

    pub async fn sync_palette_state(
        &self,
        update: PaletteStateUpdate,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        self.apply(Command::SyncPalette(update.into())).await
    }

    pub async fn sync_diagnostic_state(
        &self,
        update: DiagnosticStateUpdate,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        self.apply(Command::SyncDiagnostic(update.into())).await
    }

    pub async fn set_settings_state(
        &self,
        open: bool,
        section: String,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        self.apply(Command::Settings { open, section }).await
    }

    pub fn try_set_settings_state(&self, open: bool, section: String) {
        if let Err(error) = self.client.try_send(Command::Settings { open, section }) {
            tracing::warn!(%error, "failed to queue settings request");
        }
    }

    pub async fn open_palette(
        &self,
        scope: &str,
        restore: OptionalJsId<PaneId>,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        self.apply(Command::OpenPalette {
            scope: scope.to_owned(),
            restore: restore.into_inner(),
        })
        .await
    }

    pub async fn close_palette(&self) -> Result<ShortcutsSnapshot, ShortcutError> {
        self.apply(Command::ClosePalette).await
    }

    pub async fn record_space_visit(&self, id: &SpaceId) -> Result<(), ShortcutError> {
        self.apply(Command::Visit(id.clone())).await.map(|_| ())
    }

    pub async fn set_scratch_menu_state(&self, open: bool, can_open: bool, foreground_busy: bool) {
        if let Err(error) = self
            .apply(Command::ScratchMenu {
                open,
                can_open,
                foreground_busy,
            })
            .await
        {
            tracing::warn!(%error, "failed to sync the Scratch menu");
        }
    }

    pub async fn close_new_terminal_dialog(&self) -> Result<ShortcutsSnapshot, ShortcutError> {
        self.apply(Command::NewTerminal(None)).await
    }

    pub async fn set_new_terminal_dialog_state(
        &self,
        open: bool,
        target: Option<&SpaceId>,
    ) -> Result<ShortcutsSnapshot, ShortcutError> {
        if open && target.is_none() {
            return Ok(self.snapshot());
        }
        self.apply(Command::NewTerminal(if open {
            target.cloned()
        } else {
            None
        }))
        .await
    }

    pub async fn handle_window_blur(&self) -> Result<ShortcutsSnapshot, ShortcutError> {
        self.apply(Command::WindowBlur).await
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
        let current = self.client.snapshot();
        let live_layout = layout.snapshot();
        let current_space_id = if live_layout.active_space_id.is_empty() {
            current.menu_target_space_id.clone().into()
        } else {
            live_layout.active_space_id.clone()
        };

        let availability = sigo_command_client::menu_availability(
            &current,
            item_id,
            expected_generation,
            expected_space_id,
            current_space_id.as_ref(),
        );
        let outcome = match availability {
            sigo_command_client::MenuAvailability::Stale => "stale",
            sigo_command_client::MenuAvailability::Unavailable => "unavailable",
            sigo_command_client::MenuAvailability::Enabled => {
                if self
                    .execute_command_action(item_id.as_ref(), layout, workbench)
                    .await?
                {
                    "executed"
                } else {
                    "unavailable"
                }
            }
        };
        let updated = self
            .apply(Command::CommandResult {
                action: item_id.as_ref().to_owned(),
                outcome,
            })
            .await?;
        Ok(MenuInvokeResult {
            item_id: item_id.clone().into(),
            outcome: outcome.to_owned(),
            executed: outcome == "executed",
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
        let current = self.client.snapshot();
        let mut owner = sigo_command_client::key_owner(&current, &event, &keystroke);
        if matches!(owner, KeyOwner::Palette) {
            if let Some(outcome) = self
                .handle_palette_key(&event, &keystroke, layout, workbench)
                .await?
            {
                return Ok(outcome);
            }
            if event.focus == "paletteSearch" {
                return Ok(KeyDispatchOutcome::pass_through(
                    "palette-input",
                    keystroke,
                    self.snapshot(),
                ));
            }
            owner = sigo_command_client::route_binding(&current, &event, &keystroke);
        }
        match owner {
            KeyOwner::Ime => {
                let updated = if matches!(
                    current.palette_quick_switch_phase,
                    sigo_command_client::QuickSwitchPhase::Held
                        | sigo_command_client::QuickSwitchPhase::Switching
                ) {
                    self.apply(Command::Palette(PaletteChange::QuickSwitch(
                        sigo_command_client::QuickSwitchPhase::Open,
                    )))
                    .await?
                } else {
                    current.into()
                };
                return Ok(KeyDispatchOutcome::pass_through("ime", keystroke, updated));
            }
            KeyOwner::QuickSwitchRelease => return self.handle_quick_switch_release(layout).await,
            KeyOwner::Release | KeyOwner::None | KeyOwner::Palette => {
                return Ok(KeyDispatchOutcome::pass_through(
                    "none",
                    keystroke,
                    current.into(),
                ));
            }
            KeyOwner::Diagnostic => {
                return self
                    .record_diagnostic_press(&event, &keystroke, &current)
                    .await;
            }
            KeyOwner::Editor => {
                return Ok(KeyDispatchOutcome::pass_through(
                    "editor",
                    keystroke,
                    current.into(),
                ));
            }
            KeyOwner::Binding(binding) => {
                // Respect NSH `repeat: false` (`DP-108` held New Space creates only one Space;
                // `DP-110` held `Cmd+B` toggles sidebar once).
                if event.repeat && !binding.repeat {
                    return Ok(KeyDispatchOutcome::consumed(
                        "keymap-repeat-ignored",
                        binding.action.clone(),
                        keystroke,
                        current.into(),
                    ));
                }
                let executed = self
                    .execute_command_action(&binding.action, layout, workbench)
                    .await?;
                let updated = self
                    .apply(Command::CommandResult {
                        action: binding.action.clone(),
                        outcome: if executed { "executed" } else { "unavailable" },
                    })
                    .await?;
                return Ok(KeyDispatchOutcome::consumed(
                    "keymap",
                    binding.action,
                    keystroke,
                    updated,
                ));
            }

            KeyOwner::Terminal => {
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
        }
        Ok(KeyDispatchOutcome::pass_through(
            "none",
            keystroke,
            self.snapshot(),
        ))
    }

    async fn handle_quick_switch_release(
        &self,
        layout: &LayoutController,
    ) -> Result<KeyDispatchOutcome, ShortcutError> {
        let snap = self.snapshot();
        match snap.palette_quick_switch_phase {
            QuickSwitchPhase::Held => {
                // Releasing Cmd after a single Cmd+P keeps the Spaces scope open for typing/Enter (`DP-105`).
                let updated = self
                    .apply(Command::Palette(PaletteChange::QuickSwitch(
                        QuickSwitchPhase::Open.into(),
                    )))
                    .await?;
                Ok(KeyDispatchOutcome::consumed(
                    "palette-quick-switch",
                    "keep-open",
                    "meta",
                    updated,
                ))
            }
            QuickSwitchPhase::Switching => {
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
                    self.record_space_visit(&target_space).await?;
                }
                let updated = self.close_palette().await?;
                Ok(KeyDispatchOutcome::consumed(
                    "palette-quick-switch",
                    "commit-space",
                    "meta",
                    updated,
                ))
            }
            _ => Ok(KeyDispatchOutcome::pass_through("none", "meta", snap)),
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

        let handled = |handler: &str, action: &str, snapshot| {
            Ok(Some(KeyDispatchOutcome::consumed(
                handler, action, keystroke, snapshot,
            )))
        };

        // DP-116: Inside palette search input, `Ctrl+J` / `Ctrl+K` / `Ctrl+N` / `Ctrl+P` always
        // navigate results and MUST NOT re-trigger `command-palette` or close the palette.
        if event.modifiers == KeyMods::CTRL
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
            let updated = self
                .apply(Command::Palette(PaletteChange::Select(
                    next.or_else(|| snap.palette_selected_id.into_inner()),
                )))
                .await?;
            return handled(
                "palette-navigation",
                if delta > 0 {
                    "palette-next-item"
                } else {
                    "palette-prev-item"
                },
                updated,
            );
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
                return handled("palette-quick-switch", "repeat-ignored", snap);
            }
            let ordered = self.ordered_spaces(layout);
            let next = step_selection(&ordered, snap.palette_selected_id.as_str(), 1);
            let updated = self
                .apply(Command::Palette(PaletteChange::AdvanceSpace(
                    next.and_then(|id| palette_key(&id).into_inner()),
                )))
                .await?;
            return handled("palette-quick-switch", "advance-space", updated);
        }

        // DP-106 / SIGO-741: `Cmd+K` inside the palette toggles the selected item's Actions panel
        // instead of closing the palette.
        if keystroke == "cmd+k" && !event.repeat {
            let updated = self
                .apply(Command::Palette(PaletteChange::ToggleActions))
                .await?;
            return handled("palette-actions", "toggle-actions", updated);
        }

        // DP-104: `Tab` drills into the selected Space (`inside:<spaceId>`).
        if event.key == "Tab" && event.modifiers == KeyMods::NONE {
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
                let updated = self
                    .apply(Command::Palette(PaletteChange::PushScope {
                        scope: format!("inside:{space_id}"),
                        first: first_tab.into_inner(),
                    }))
                    .await?;
                return handled("palette-grammar", "push-scope", updated);
            }
        }

        // DP-104 / DP-105 / DP-106: `Escape` cancels armed quick-switch (closing palette),
        // closes Actions panel, clears query, pops scope, or closes palette restoring terminal focus.
        if event.key == "Escape" && matches!(event.modifiers, KeyMods::NONE | KeyMods::SUPER) {
            if snap.palette_quick_switch_phase == QuickSwitchPhase::Switching {
                let restore = snap.palette_restore_pane_id;
                let updated = self.close_palette().await?;
                if let Some(pane) = restore.as_ref() {
                    workbench.focus_pane_if_present(pane);
                }
                return handled("palette-quick-switch", "cancel-quick-switch", updated);
            }
            if snap.palette.actions_open {
                let updated = self
                    .apply(Command::Palette(PaletteChange::CloseActions))
                    .await?;
                return handled("palette-grammar", "close-actions", updated);
            }
            if !snap.palette_query.is_empty() {
                let updated = self
                    .apply(Command::Palette(PaletteChange::ClearQuery))
                    .await?;
                return handled("palette-grammar", "clear-query", updated);
            }
            if !snap.palette_scope_stack.is_empty() {
                let updated = self
                    .apply(Command::Palette(PaletteChange::PopScope))
                    .await?;
                return handled("palette-grammar", "pop-scope", updated);
            }
            let restore = snap.palette_restore_pane_id;
            let updated = self.close_palette().await?;
            if let Some(pane) = restore.as_ref() {
                workbench.focus_pane_if_present(pane);
            }
            return handled("palette-grammar", "close-palette", updated);
        }

        // `Enter`: commit currently selected Space or Tab and close palette.
        if event.key == "Enter" && event.modifiers == KeyMods::NONE {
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
                self.record_space_visit(selected).await?;
                return handled(
                    "palette-commit",
                    "select-space",
                    self.close_palette().await?,
                );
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
                return handled("palette-commit", "select-tab", self.close_palette().await?);
            }
        }

        Ok(None)
    }

    async fn record_diagnostic_press(
        &self,
        event: &ShortcutKeyEvent,
        keystroke: &str,
        snap: &sigo_command_client::ShortcutsSnapshot,
    ) -> Result<KeyDispatchOutcome, ShortcutError> {
        let (owner, action, executable) = sigo_command_client::diagnostic_press(
            snap,
            event,
            keystroke,
            PageZoom::from_keystroke(keystroke).is_some(),
        );
        let updated = self
            .apply(Command::DiagnosticPress {
                chord: keystroke.to_owned(),
                owner,
                action: action.clone(),
                executable,
            })
            .await?;
        Ok(KeyDispatchOutcome::consumed(
            "diagnostic",
            action,
            keystroke,
            updated,
        ))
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
                let _ = self.open_palette("", layout_snap.focused_pane_id).await?;
                Ok(true)
            }
            "search-commands" => {
                let _ = self
                    .open_palette("commands", layout_snap.focused_pane_id)
                    .await?;
                Ok(true)
            }
            "search-spaces" => {
                let ordered = self.ordered_spaces(layout);
                let first = ordered.first().map(palette_key).unwrap_or_default();
                let _ = self
                    .open_palette("spaces", layout_snap.focused_pane_id)
                    .await?;
                let _ = self
                    .apply(Command::Palette(PaletteChange::Select(first.into_inner())))
                    .await?;
                Ok(true)
            }
            "keyboard-settings" => {
                let _ = self
                    .set_settings_state(true, String::from("keyboard"))
                    .await?;
                Ok(true)
            }
            "settings" => {
                let _ = self.set_settings_state(true, String::new()).await?;
                Ok(true)
            }
            "toggle-sidebar" => {
                if let Some(sidebar_chrome) = self.sidebar_chrome.as_ref() {
                    sidebar_chrome.toggle_sidebar().await;
                }
                Ok(true)
            }
            "toggle-scratch" => {
                if let Some(scratch) = self.scratch.as_ref() {
                    let _ = scratch.toggle_and_wait().await;
                }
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
                    self.record_space_visit(space).await?;
                }
                Ok(true)
            }
            "new-terminal" => {
                let target_space = layout_snap.active_space_id;
                if target_space.is_empty() {
                    return Ok(false);
                }
                let _ = self
                    .set_new_terminal_dialog_state(true, target_space.as_ref())
                    .await?;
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
                    let _ = scratch.toggle_zoom().await;
                    return Ok(true);
                }
                let _ = layout
                    .dispatch_intent_async(LayoutShellIntent::ToggleZoomPane)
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
            _ => {
                let Some(intent) = layout_intent(action) else {
                    return Ok(false);
                };
                layout
                    .dispatch_intent_async(intent)
                    .await
                    .map_err(|err| ShortcutError::Dispatch(err.to_string()))?;
                Ok(true)
            }
        }
    }
}

fn layout_intent(action: &str) -> Option<LayoutShellIntent> {
    Some(match action {
        "new-tab" => LayoutShellIntent::CreateTab {
            target: None,
            space_id: None,
            command: None,
            name: None,
        },
        "close-pane" => LayoutShellIntent::ClosePane {
            space_id: None,
            tab_id: None,
            pane_id: None,
            disposition: Some(CloseDisposition::Keep),
        },
        "close-tab" => LayoutShellIntent::CloseTab {
            space_id: None,
            tab_id: None,
            disposition: Some(CloseDisposition::Keep),
        },
        "reopen-closed" => LayoutShellIntent::ReopenClosed,
        "previous-tab" => LayoutShellIntent::StepTab { delta: -1 },
        "next-tab" => LayoutShellIntent::StepTab { delta: 1 },
        "previous-pane" => LayoutShellIntent::StepPaneFocus { delta: -1 },
        "next-pane" => LayoutShellIntent::StepPaneFocus { delta: 1 },
        "insert-file" => LayoutShellIntent::InsertFile { pane_id: None },
        "copy-terminal-id" => LayoutShellIntent::CopyTerminalId { terminal_id: None },
        _ => return None,
    })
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

pub(crate) fn serialize_preferences(
    preferences: &KeyboardPreferences,
) -> Result<String, ShortcutError> {
    sigo_command_client::serialize_preferences(&preferences.clone().into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::ShellStore;

    struct TestController {
        controller: ShortcutsController,
        _tasks: tokio::task::JoinSet<()>,
    }

    impl TestController {
        fn new(data_dir: PathBuf) -> Self {
            let (client, owner) = Controller::new(data_dir);
            let mut tasks = tokio::task::JoinSet::new();
            tasks.spawn(owner);
            Self {
                controller: ShortcutsController::with_client(client),
                _tasks: tasks,
            }
        }
    }

    impl std::ops::Deref for TestController {
        type Target = ShortcutsController;

        fn deref(&self) -> &Self::Target {
            &self.controller
        }
    }

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "sigo-shortcuts-test-{label}-{}",
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn palette_consumes_action_keys_and_leaves_composition_to_the_ime() {
        let dir = temp_dir("palette-dispatch");
        let controller = TestController::new(dir.clone());
        let workbench = WorkbenchManager::new(ShellStore::new());
        let layout = LayoutController::new(workbench.clone());
        controller
            .open_palette("spaces", OptionalJsId::default())
            .await
            .unwrap();
        let mut event: ShortcutKeyEvent = serde_json::from_value(serde_json::json!({
            "key": "k", "meta": true, "focus": "paletteSearch", "composing": true
        }))
        .unwrap();
        let ime = controller
            .dispatch_key_event(event.clone(), &layout, &workbench)
            .await
            .unwrap();
        assert_eq!(ime.handled_by, "ime");
        assert_eq!(ime.action, "");
        assert_eq!(
            ime.snapshot.palette_quick_switch_phase,
            QuickSwitchPhase::Open
        );
        assert!(!ime.consumed && !ime.sent_to_pty);

        event.composing = false;
        let palette = controller
            .dispatch_key_event(event, &layout, &workbench)
            .await
            .unwrap();
        assert_eq!(palette.handled_by, "palette-actions");
        assert_eq!(palette.action, "toggle-actions");
        assert_eq!(palette.keystroke, "cmd+k");
        assert!(palette.snapshot.palette.actions_open);
        assert!(palette.consumed && !palette.sent_to_pty);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn palette_selection_and_restore_target_round_trip_as_desktop_strings() {
        let dir = temp_dir("palette-target");
        let controller = TestController::new(dir.clone());
        let update = serde_json::from_value(serde_json::json!({
            "open": true,
            "selectedId": "terminal:t-1",
            "restorePaneId": "pane-1"
        }))
        .unwrap();
        let selected =
            serde_json::to_value(controller.sync_palette_state(update).await.unwrap()).unwrap();
        assert_eq!(selected["paletteSelectedId"], "terminal:t-1");
        assert_eq!(selected["paletteRestorePaneId"], "pane-1");

        let update = serde_json::from_value(serde_json::json!({
            "open": false,
            "selectedId": "",
            "restorePaneId": ""
        }))
        .unwrap();
        let cleared =
            serde_json::to_value(controller.sync_palette_state(update).await.unwrap()).unwrap();
        assert_eq!(cleared["paletteSelectedId"], "");
        assert_eq!(cleared["paletteRestorePaneId"], "");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn settings_reopen_remembers_section_and_directed_entry_takes_precedence() {
        let dir = temp_dir("settings-window");
        let controller = TestController::new(dir.clone());
        let first = controller
            .set_settings_state(true, String::new())
            .await
            .unwrap();
        assert_eq!(first.settings_section, "general");

        let selected = controller
            .set_settings_state(true, String::from("terminal"))
            .await
            .unwrap();
        assert_eq!(selected.settings_section, "terminal");
        controller
            .set_settings_state(false, String::new())
            .await
            .unwrap();
        let reopened = controller
            .set_settings_state(true, String::new())
            .await
            .unwrap();
        assert_eq!(reopened.settings_section, "terminal");
        let directed = controller
            .set_settings_state(true, String::from("computer"))
            .await
            .unwrap();
        assert_eq!(directed.settings_section, "computer");
        let repeated = controller
            .set_settings_state(true, String::new())
            .await
            .unwrap();
        assert!(repeated.settings_request > directed.settings_request);
        assert_eq!(repeated.settings_section, "computer");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn new_terminal_dialog_state_opens_for_target_space_and_ignores_missing_space() {
        let dir = temp_dir("new-terminal-dialog");
        let controller = TestController::new(dir.clone());

        let ignored = controller
            .set_new_terminal_dialog_state(true, None)
            .await
            .unwrap();
        assert!(!ignored.dialogs.new_terminal_dialog_open);
        assert_eq!(ignored.new_terminal_target_space_id.as_str(), "");

        let opened = controller
            .set_new_terminal_dialog_state(true, Some(&SpaceId::from_static("sp-1")))
            .await
            .unwrap();
        assert!(opened.dialogs.new_terminal_dialog_open);
        assert_eq!(opened.new_terminal_target_space_id.as_str(), "sp-1");

        let closed = controller.close_new_terminal_dialog().await.unwrap();
        assert!(!closed.dialogs.new_terminal_dialog_open);
        assert_eq!(closed.new_terminal_target_space_id.as_str(), "");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn typed_shortcuts_preserve_saved_discriminants_and_reject_invalid_values() {
        let backup = serde_json::json!({
            "version": 3, "host": "desktop", "platform": "macos", "autoCopy": true,
            "optionMode": "leftAlt", "terminalExit": "F12",
            "bindings": [
                {"action":"toggle-sidebar","scope":"workbench","kind":"bind",
                    "trigger":{"kind":"physical","code":"KeyY","modifiers":["Control","Shift"]}},
                {"action":"paste","scope":"terminal","kind":"terminal",
                    "triggers":[{"kind":"named","key":"Escape","modifiers":[]}]}
            ]
        });
        let parsed: KeyboardPreferences = serde_json::from_value(backup.clone()).unwrap();
        assert_eq!(serde_json::to_value(parsed).unwrap(), backup);
        let mut invalid = backup;
        invalid["bindings"][0]["trigger"]["kind"] = serde_json::json!("other");
        assert!(serde_json::from_value::<KeyboardPreferences>(invalid).is_err());
    }

    #[tokio::test]
    async fn typed_palette_data_round_trips_without_rounding_visit_scores() {
        let dir = temp_dir("palette");
        let controller = TestController::new(dir.clone());
        let memory = PaletteMemory {
            visits: vec![PaletteVisit {
                item_id: sigo_types::id::PaletteItemId::from_static("command").into(),
                owner: "local".into(),
                score: 0.125,
                visited_at: 1_700_000_000_000.0,
            }],
            ..PaletteMemory::default()
        };
        controller
            .save_palette_memory(memory.clone())
            .await
            .unwrap();
        assert_eq!(
            TestController::new(dir.clone()).snapshot().palette_memory,
            memory
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn persists_preferences_with_0600_permissions_and_reloads_across_restart() {
        let dir = temp_dir("persist");
        let controller = TestController::new(dir.clone());
        let custom = r#"{"version":3,"host":"desktop","platform":"macos","autoCopy":true,"bindings":[{"action":"toggle-sidebar","scope":"terminal","kind":"bind","trigger":{"kind":"physical","code":"KeyY","modifiers":["Control","Shift"]}}]}"#;
        #[cfg(unix)]
        let unrelated = {
            let unrelated = dir.join("unrelated");
            std::fs::write(&unrelated, "untouched").unwrap();
            std::os::unix::fs::symlink(
                &unrelated,
                dir.join("keyboard-preferences.json")
                    .with_extension("json.tmp"),
            )
            .unwrap();
            unrelated
        };
        let saved = controller
            .save_preferences(serde_json::from_str(custom).unwrap())
            .await
            .unwrap();
        #[cfg(unix)]
        assert_eq!(std::fs::read_to_string(unrelated).unwrap(), "untouched");
        assert!(saved.preferences.auto_copy);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(dir.join("keyboard-preferences.json"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }

        let reloaded = TestController::new(dir.clone());
        assert_eq!(reloaded.snapshot().preferences, saved.preferences);

        let backup = dir.join("backup.json");
        reloaded.export_preferences(&backup).await.unwrap();
        assert_eq!(
            std::fs::read_to_string(&backup).unwrap(),
            serialize_preferences(&saved.preferences).unwrap()
        );

        let reset = reloaded.reset_all_preferences().await.unwrap();
        assert!(!reset.preferences.auto_copy);
        assert!(reset.preferences.bindings.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn rejects_editor_keys_with_always_and_macos_reserved_keystrokes() {
        let dir = temp_dir("guardrails");
        let controller = TestController::new(dir.clone());

        for editor_key in EDITOR_PROTECTED_KEYSTROKES {
            let err = controller
                .sync_runtime_bindings(RuntimeSyncPayload {
                    menu_items: Vec::new(),
                    registered_bindings: vec![RegisteredKeyBindingVm {
                        action: String::from("toggle-sidebar"),
                        keystroke: (*editor_key).to_owned(),
                        when: ShortcutWhen::Always,
                        repeat: false,
                        scope: ShortcutScope::Application,
                        label: String::from("⌘B"),
                    }],
                    terminal_pass_chords: Vec::new(),
                    target_space_id: OptionalJsId::default(),
                    target_pane_id: OptionalJsId::default(),
                })
                .await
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
                    when: ShortcutWhen::NotEditing,
                    repeat: false,
                    scope: ShortcutScope::Application,
                    label: String::from("⌘B"),
                }],
                terminal_pass_chords: Vec::new(),
                target_space_id: OptionalJsId::default(),
                target_pane_id: OptionalJsId::default(),
            })
            .await
            .unwrap();
        assert_eq!(ok.keymap_revision, 1);

        for reserved in MACOS_RESERVED_KEYSTROKES {
            let err = controller
                .sync_runtime_bindings(RuntimeSyncPayload {
                    menu_items: Vec::new(),
                    registered_bindings: vec![RegisteredKeyBindingVm {
                        action: String::from("toggle-sidebar"),
                        keystroke: (*reserved).to_owned(),
                        when: ShortcutWhen::NotEditing,
                        repeat: false,
                        scope: ShortcutScope::Workbench,
                        label: String::new(),
                    }],
                    terminal_pass_chords: Vec::new(),
                    target_space_id: OptionalJsId::default(),
                    target_pane_id: OptionalJsId::default(),
                })
                .await
                .unwrap_err();
            assert!(matches!(err, ShortcutError::ForbiddenBinding(_)));
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn stale_menu_handle_rejected_and_diagnostic_suppresses_zoom() {
        let dir = temp_dir("menu-diag");
        let controller = TestController::new(dir.clone());
        let store = ShellStore::new();
        let workbench = WorkbenchManager::new(store);
        let layout = LayoutController::new(workbench.clone());

        let synced = controller
            .sync_runtime_bindings(RuntimeSyncPayload {
                menu_items: vec![NativeMenuItemVm {
                    id: "new-terminal".parse().unwrap(),
                    menu: ShortcutMenu::Terminal,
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
            .await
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
            .await
            .unwrap();

        let stale = controller
            .invoke_menu_item(
                &"new-terminal".parse().unwrap(),
                Some(old_gen),
                Some(&SpaceId::from_static("sp-old")),
                &layout,
                &workbench,
            )
            .await
            .unwrap();
        assert_eq!(stale.outcome, "stale");
        assert!(!stale.executed);
        assert!(!controller.snapshot().dialogs.new_terminal_dialog_open);

        // Diagnostic focus records `Cmd+=` and clears the record on blur.
        let _ = controller
            .sync_diagnostic_state(DiagnosticStateUpdate {
                open: true,
                focused: true,
                context: DiagnosticContext::Workbench,
                last_chord: String::new(),
                last_owner: String::new(),
                last_action: String::new(),
                last_executable: false,
            })
            .await
            .unwrap();
        let diag_outcome = controller
            .dispatch_key_event(
                ShortcutKeyEvent {
                    phase: String::from("keyDown"),
                    key: String::from("="),
                    code: String::from("Equal"),
                    modifiers: KeyMods::SUPER,
                    repeat: false,
                    composing: false,
                    focus: String::from("diagnostic"),
                    pane_id: None,
                },
                &layout,
                &workbench,
            )
            .await
            .unwrap();
        assert_eq!(diag_outcome.handled_by, "diagnostic");
        assert_eq!(diag_outcome.snapshot.diagnostic_last_owner, "host");

        let _ = controller
            .sync_diagnostic_state(DiagnosticStateUpdate {
                open: true,
                focused: false,
                context: DiagnosticContext::Workbench,
                last_chord: String::new(),
                last_owner: String::new(),
                last_action: String::new(),
                last_executable: false,
            })
            .await
            .unwrap();
        assert_eq!(controller.snapshot().diagnostic_last_chord, "");

        let _ = std::fs::remove_dir_all(&dir);
    }
    #[tokio::test]
    async fn scratch_menu_item_tracks_open_state_availability_and_hidden_foreground_dot() {
        let dir = temp_dir("scratch-menu");
        let controller = TestController::new(dir.clone());
        let _ = controller
            .sync_runtime_bindings(RuntimeSyncPayload {
                menu_items: vec![NativeMenuItemVm {
                    id: "toggle-scratch".parse().unwrap(),
                    menu: ShortcutMenu::View,
                    title: String::from("Toggle Scratch"),
                    shortcut_label: String::from("⌘J"),
                    display_label: String::from("Toggle Scratch  ⌘J"),
                    accelerator: String::new(),
                    enabled: true,
                    status_dot: false,
                    generation: 0,
                    target_space_id: OptionalJsId::default(),
                }],
                registered_bindings: Vec::new(),
                terminal_pass_chords: Vec::new(),
                target_space_id: OptionalJsId::default(),
                target_pane_id: OptionalJsId::default(),
            })
            .await
            .unwrap();
        controller.set_scratch_menu_state(false, true, true).await;
        let hidden = controller.snapshot();
        let item = hidden
            .menu_items
            .iter()
            .find(|i| i.id.as_str() == "toggle-scratch")
            .unwrap();
        assert_eq!(item.title, "Toggle Scratch");
        assert_eq!(item.display_label, "Toggle Scratch  ⌘J");
        assert!(item.enabled);
        assert!(item.status_dot);
        controller.set_scratch_menu_state(true, true, false).await;
        let open = controller.snapshot();
        let item = open
            .menu_items
            .iter()
            .find(|i| i.id.as_str() == "toggle-scratch")
            .unwrap();
        assert_eq!(item.title, "Hide Scratch");
        assert_eq!(item.display_label, "Hide Scratch  ⌘J");
        assert!(item.enabled);
        assert!(!item.status_dot);
        controller.set_scratch_menu_state(false, false, true).await;
        let offline = controller.snapshot();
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
