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
use sigo_command_client::{Action, Command, Controller, Direction, DispatchPort, Layout};
use sigo_layout_client::{CloseDisposition, SplitDirection};
#[cfg(test)]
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
use sigo_command_client::encode_and_send_terminal_key;
use sigo_types::BoxFuture;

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
        let port = DesktopPort {
            shortcuts: self,
            layout,
            workbench,
        };
        let result = self
            .client
            .invoke_menu_item(item_id, expected_generation, expected_space_id, &port)
            .await?;
        Ok(MenuInvokeResult {
            item_id: item_id.clone().into(),
            outcome: result.outcome.to_owned(),
            executed: result.outcome == "executed",
            menu_generation: result.menu_generation,
            target_space_id: result.target_space_id.into(),
        })
    }

    pub async fn dispatch_key_event(
        &self,
        event: ShortcutKeyEvent,
        layout: &LayoutController,
        workbench: &WorkbenchManager,
    ) -> Result<KeyDispatchOutcome, ShortcutError> {
        let port = DesktopPort {
            shortcuts: self,
            layout,
            workbench,
        };
        let outcome = self.client.dispatch_key_event(&event, &port).await?;
        Ok(KeyDispatchOutcome {
            handled_by: outcome.handled_by.to_owned(),
            action: outcome.action,
            keystroke: outcome.keystroke,
            consumed: outcome.consumed,
            sent_to_pty: outcome.sent_to_pty,
            snapshot: outcome.snapshot.into(),
        })
    }
}

struct DesktopPort<'a> {
    shortcuts: &'a ShortcutsController,
    layout: &'a LayoutController,
    workbench: &'a WorkbenchManager,
}

impl DesktopPort<'_> {
    fn targets(&self, snapshot: crate::layout::LayoutShellSnapshot) -> Layout {
        Layout {
            active: snapshot.active_space_id.into_inner(),
            focused: snapshot.focused_pane_id.into_inner(),
            spaces: snapshot
                .spaces
                .into_iter()
                .map(|space| space.id.into_inner())
                .collect(),
            tabs: snapshot
                .tabs
                .into_iter()
                .map(|tab| tab.id.into_inner())
                .collect(),
            terminals: snapshot
                .panes
                .into_iter()
                .filter_map(|pane| pane.terminal_id.into_inner())
                .collect(),
            can_split: self.layout.can_split_focused_terminal(),
            scratch_focused: self.shortcuts.scratch_owns_focus().is_some(),
        }
    }
}

impl DispatchPort for DesktopPort<'_> {
    fn layout(&self) -> Layout {
        self.targets(self.layout.snapshot())
    }

    fn dispatch(&self, action: Action) -> BoxFuture<'_, Result<Layout, ShortcutError>> {
        Box::pin(async move {
            let intent = match action {
                Action::ToggleSidebar => {
                    if let Some(sidebar) = &self.shortcuts.sidebar_chrome {
                        sidebar.toggle_sidebar().await;
                    }
                    return Ok(self.layout());
                }
                Action::ToggleScratch => {
                    if let Some(scratch) = &self.shortcuts.scratch {
                        let _ = scratch.toggle_and_wait().await;
                    }
                    return Ok(self.layout());
                }
                Action::ToggleScratchZoom => {
                    if let Some(scratch) = &self.shortcuts.scratch {
                        let _ = scratch.toggle_zoom().await;
                    }
                    return Ok(self.layout());
                }
                Action::Font(delta) => {
                    self.workbench
                        .step_terminal_font_size(delta)
                        .map_err(|error| ShortcutError::Dispatch(error.to_string()))?;
                    return Ok(self.layout());
                }
                Action::NewSpace => LayoutShellIntent::CreateSpace {
                    name: None,
                    folder: None,
                    command: None,
                    environment_id: None,
                    machine_id: None,
                },
                Action::NewTab => LayoutShellIntent::CreateTab {
                    target: None,
                    space_id: None,
                    command: None,
                    name: None,
                },
                Action::ClosePane => LayoutShellIntent::ClosePane {
                    space_id: None,
                    tab_id: None,
                    pane_id: None,
                    disposition: Some(CloseDisposition::Keep),
                },
                Action::CloseTab => LayoutShellIntent::CloseTab {
                    space_id: None,
                    tab_id: None,
                    disposition: Some(CloseDisposition::Keep),
                },
                Action::ReopenClosed => LayoutShellIntent::ReopenClosed,
                Action::StepTab(delta) => LayoutShellIntent::StepTab { delta },
                Action::StepPane(delta) => LayoutShellIntent::StepPaneFocus { delta },
                Action::InsertFile => LayoutShellIntent::InsertFile { pane_id: None },
                Action::CopyTerminalId => LayoutShellIntent::CopyTerminalId { terminal_id: None },
                Action::SelectSpace(space_id) => LayoutShellIntent::SelectSpace {
                    target: None,
                    space_id,
                },
                Action::SelectTab(tab_id) => LayoutShellIntent::SelectTab {
                    space_id: None,
                    tab_id,
                    restored: false,
                },
                Action::Split(direction) => LayoutShellIntent::CreateSplit {
                    pane_id: None,
                    direction: match direction {
                        Direction::Right => SplitDirection::Right,
                        Direction::Left => SplitDirection::Left,
                        Direction::Up => SplitDirection::Up,
                        Direction::Down => SplitDirection::Down,
                    },
                    command: None,
                    name: None,
                },
                Action::ToggleZoom => LayoutShellIntent::ToggleZoomPane,
            };
            let snapshot = self
                .layout
                .dispatch_intent_async(intent)
                .await
                .map_err(|error| ShortcutError::Dispatch(error.to_string()))?;
            Ok(self.targets(snapshot))
        })
    }

    fn focus(&self, pane: &PaneId) {
        self.workbench.focus_pane_if_present(pane);
    }

    fn send_key(&self, pane: &PaneId, event: &ShortcutKeyEvent) -> Option<bool> {
        self.workbench
            .terminal_pane(pane)
            .map(|pane| encode_and_send_terminal_key(&pane, event))
    }

    fn page_zoom(&self, keystroke: &str) -> bool {
        PageZoom::from_keystroke(keystroke).is_some()
    }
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
