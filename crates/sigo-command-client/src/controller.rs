use crate::{
    CommandOutcome, DiagnosticStateUpdate, Favorites, KeyboardPreferences, NativeMenuItem,
    PaletteMemory, PaletteStateUpdate, QuickSwitchPhase, RuntimeSyncPayload, ShortcutError,
    ShortcutWhen, ShortcutsSnapshot, TerminalCommandQueue, TerminalCommandRequest,
    TerminalKeyRoute, is_editor_protected_keystroke, is_macos_reserved_keystroke,
    normalize_keystroke, resolve_terminal_key, storage,
};
use sigo_platform::worker::OwnedWorker;
use sigo_types::id::{PaletteItemId, PaneId, SpaceId};
use std::path::PathBuf;
use tokio::sync::{mpsc, oneshot, watch};

/// All writes, including persisted choices, pass through the same bounded queue.
#[derive(Clone)]
pub struct Controller {
    commands: mpsc::Sender<Request>,
    current: watch::Receiver<ShortcutsSnapshot>,
    terminal: watch::Receiver<TerminalCommandQueue>,
    visits: watch::Receiver<Vec<SpaceId>>,
}

struct Request {
    command: Command,
    reply: Option<oneshot::Sender<Result<ShortcutsSnapshot, ShortcutError>>>,
}

pub enum Command {
    SavePreferences(KeyboardPreferences),
    ExportPreferences(PathBuf),
    SaveMemory(PaletteMemory),
    SaveFavorites(Favorites),
    SyncBindings(RuntimeSyncPayload),
    SyncPalette(PaletteStateUpdate),
    SyncDiagnostic(DiagnosticStateUpdate),
    Settings {
        open: bool,
        section: String,
    },
    OpenPalette {
        scope: String,
        restore: Option<PaneId>,
    },
    /// Opens the palette on every Computer with `query` already typed.
    SearchEverywhere {
        query: String,
        restore: Option<PaneId>,
    },
    ClosePalette,
    SetNewTerminalDialog {
        open: bool,
        target: Option<SpaceId>,
    },
    Visit(SpaceId),
    ScratchMenu {
        open: bool,
        can_open: bool,
        foreground_busy: bool,
    },
    WindowBlur,
    TerminalCommand(String),
    AckTerminalCommands(u64),
    Palette(PaletteChange),
    DiagnosticPress {
        chord: String,
        owner: String,
        action: String,
        executable: bool,
    },
    CommandResult {
        action: String,
        outcome: CommandOutcome,
    },
}

pub enum PaletteChange {
    Select(Option<PaletteItemId>),
    QuickSwitch(QuickSwitchPhase),
    AdvanceSpace(Option<PaletteItemId>),
    ToggleActions,
    CloseActions,
    PushScope {
        scope: String,
        first: Option<PaletteItemId>,
    },
    PopScope,
    ClearQuery,
}

struct State {
    data_dir: PathBuf,
    storage: OwnedWorker,
    snapshot: ShortcutsSnapshot,
    published: watch::Sender<ShortcutsSnapshot>,
    visits: watch::Sender<Vec<SpaceId>>,
    terminal: watch::Sender<TerminalCommandQueue>,
    scratch_enabled: bool,
    terminal_command_sequence: u64,
}

impl Controller {
    pub fn new(data_dir: PathBuf) -> (Self, impl Future<Output = ()> + Send + 'static) {
        let snapshot = storage::load(&data_dir);
        let (published, current) = watch::channel(snapshot.clone());
        let (visit_tx, visits) = watch::channel(Vec::new());
        let (terminal_tx, terminal) = watch::channel(TerminalCommandQueue::default());
        let (commands, mut queue) = mpsc::channel::<Request>(64);
        let mut state = State {
            data_dir,
            snapshot,
            published,
            visits: visit_tx,
            terminal: terminal_tx,
            storage: OwnedWorker::new("desktop-commands", 1),
            scratch_enabled: true,
            terminal_command_sequence: 0,
        };
        let owner = async move {
            while let Some(Request { command, reply }) = queue.recv().await {
                let result = state.apply(command).await;
                if let Some(reply) = reply {
                    let _ = reply.send(result.map(|()| state.snapshot.clone()));
                } else if let Err(error) = result {
                    tracing::warn!(%error, "failed to apply Desktop command");
                }
            }
        };
        (
            Self {
                commands,
                current,
                terminal,
                visits,
            },
            owner,
        )
    }

    #[must_use]
    pub fn snapshot(&self) -> ShortcutsSnapshot {
        self.current.borrow().clone()
    }

    #[must_use]
    pub fn subscribe(&self) -> watch::Receiver<ShortcutsSnapshot> {
        self.current.clone()
    }

    #[must_use]
    pub fn terminal_commands(&self) -> TerminalCommandQueue {
        self.terminal.borrow().clone()
    }

    #[must_use]
    pub fn subscribe_terminal_commands(&self) -> watch::Receiver<TerminalCommandQueue> {
        self.terminal.clone()
    }

    #[must_use]
    pub fn terminal_key_route(&self, keystroke: &str, search_open: bool) -> TerminalKeyRoute {
        let current = self.current.borrow();
        resolve_terminal_key(
            keystroke,
            search_open,
            &current.registered_bindings,
            &current.terminal_pass_chords,
        )
    }

    #[must_use]
    pub fn visit_order(&self) -> Vec<SpaceId> {
        self.visits.borrow().clone()
    }

    pub async fn apply(&self, command: Command) -> Result<ShortcutsSnapshot, ShortcutError> {
        let (reply, done) = oneshot::channel();
        self.commands
            .send(Request {
                command,
                reply: Some(reply),
            })
            .await
            .map_err(|_| stopped())?;
        done.await.map_err(|_| stopped())?
    }

    /// Native key callbacks cannot wait on the runtime. Report saturation to the caller.
    pub fn enqueue_terminal_command(&self, action: String) -> Result<(), ShortcutError> {
        self.try_send(Command::TerminalCommand(action))
    }

    pub fn try_send(&self, command: Command) -> Result<(), ShortcutError> {
        self.commands
            .try_send(Request {
                command,
                reply: None,
            })
            .map_err(|error| {
                ShortcutError::Dispatch(format!("Could not queue the command. Try again. {error}"))
            })
    }

    pub async fn ack_terminal_commands(&self, sequence: u64) -> Result<(), ShortcutError> {
        self.apply(Command::AckTerminalCommands(sequence))
            .await
            .map(|_| ())
    }
}

fn stopped() -> ShortcutError {
    ShortcutError::Dispatch("The command owner stopped. Reopen the workbench and try again.".into())
}

impl State {
    async fn apply(&mut self, command: Command) -> Result<(), ShortcutError> {
        match command {
            Command::SavePreferences(preferences) => {
                let dir = self.data_dir.clone();
                self.snapshot.preferences = self
                    .storage
                    .run(move || {
                        storage::save_preferences(&dir, &preferences)?;
                        Ok::<_, ShortcutError>(preferences)
                    })
                    .await??;
            }
            Command::ExportPreferences(path) => {
                let preferences = self.snapshot.preferences.clone();
                self.storage
                    .run(move || storage::export_preferences(&path, &preferences))
                    .await??;
                return Ok(());
            }
            Command::SaveMemory(memory) => {
                let dir = self.data_dir.clone();
                self.snapshot.palette_memory = self
                    .storage
                    .run(move || {
                        storage::save_memory(&dir, &memory)?;
                        Ok::<_, ShortcutError>(memory)
                    })
                    .await??;
            }
            Command::SaveFavorites(favorites) => {
                let dir = self.data_dir.clone();
                self.snapshot.palette_favorites = self
                    .storage
                    .run(move || {
                        storage::save_favorites(&dir, &favorites)?;
                        Ok::<_, ShortcutError>(favorites)
                    })
                    .await??;
            }
            Command::SyncBindings(payload) => self.sync_runtime_bindings(payload)?,
            Command::SyncPalette(update) => self.sync_palette_state(update),
            Command::SyncDiagnostic(update) => self.sync_diagnostic_state(update),
            Command::Settings { open, section } => self.set_settings_state(open, section),
            Command::OpenPalette { scope, restore } => self.open_palette(&scope, restore),
            Command::SearchEverywhere { query, restore } => {
                self.open_palette("all", restore);
                self.snapshot.palette_query = query;
            }
            Command::ClosePalette => self.close_palette(),
            Command::SetNewTerminalDialog { open, target } => {
                if open && target.is_none() {
                    return Ok(());
                }
                self.snapshot.dialogs.new_terminal_dialog_open = open;
                self.snapshot.new_terminal_target_space_id = target.filter(|_| open);
            }
            Command::Visit(id) => {
                self.visits.send_modify(|visited| {
                    visited.retain(|other| other != &id);
                    visited.insert(0, id);
                });
                return Ok(());
            }
            Command::ScratchMenu {
                open,
                can_open,
                foreground_busy,
            } => self.set_scratch_menu_state(open, can_open, foreground_busy),
            Command::WindowBlur => self.handle_window_blur(),
            Command::TerminalCommand(action) => {
                self.terminal_command_sequence = self.terminal_command_sequence.saturating_add(1);
                let sequence = self.terminal_command_sequence;
                self.terminal.send_modify(|queue| {
                    queue
                        .requests
                        .push(TerminalCommandRequest { sequence, action });
                });
                return Ok(());
            }
            Command::AckTerminalCommands(sequence) => {
                self.terminal.send_if_modified(|queue| {
                    let before = queue.requests.len();
                    queue.requests.retain(|request| request.sequence > sequence);
                    queue.requests.len() != before
                });
                return Ok(());
            }
            Command::Palette(change) => self.palette_change(change),
            Command::DiagnosticPress {
                chord,
                owner,
                action,
                executable,
            } => {
                self.snapshot.diagnostic_last_chord = chord;
                self.snapshot.diagnostic_last_owner = owner;
                self.snapshot.diagnostic_last_action = action;
                self.snapshot.diagnostic.last_executable = executable;
            }
            Command::CommandResult { action, outcome } => {
                self.snapshot.last_command_action = action;
                self.snapshot.last_command_outcome = Some(outcome);
                if outcome.executed() {
                    self.snapshot.command_dispatch_count =
                        self.snapshot.command_dispatch_count.saturating_add(1);
                }
            }
        }
        self.published.send_if_modified(|current| {
            if *current == self.snapshot {
                return false;
            }
            current.clone_from(&self.snapshot);
            true
        });
        Ok(())
    }

    fn palette_change(&mut self, change: PaletteChange) {
        let snap = &mut self.snapshot;
        match change {
            PaletteChange::Select(selected) => snap.palette_selected_id = selected,
            PaletteChange::QuickSwitch(phase) => snap.palette_quick_switch_phase = phase,
            PaletteChange::AdvanceSpace(selected) => {
                snap.palette_quick_switch_phase = QuickSwitchPhase::Switching;
                if let Some(selected) = selected {
                    snap.palette_selected_id = Some(selected);
                }
            }
            PaletteChange::ToggleActions => snap.palette.actions_open = !snap.palette.actions_open,
            PaletteChange::CloseActions => snap.palette.actions_open = false,
            PaletteChange::PushScope { scope, first } => {
                snap.palette_query.clear();
                snap.palette_scope_stack.push(scope);
                snap.palette_selected_id = first;
                snap.palette_quick_switch_phase = QuickSwitchPhase::Idle;
            }
            PaletteChange::PopScope => {
                snap.palette_scope_stack.pop();
                snap.palette_quick_switch_phase = QuickSwitchPhase::Idle;
            }
            PaletteChange::ClearQuery => snap.palette_query.clear(),
        }
    }

    /// Synchronizes live NSH `keymap.bind(...)` registrations and native macOS menu items from TSX.
    ///
    /// Enforces both the editor-key exclusion guardrail (ADR-0087 Gate 4) and the macOS reserved
    /// keystroke guardrail before accepting the synced table.
    fn sync_runtime_bindings(&mut self, payload: RuntimeSyncPayload) -> Result<(), ShortcutError> {
        for binding in &payload.registered_bindings {
            let canonical = normalize_keystroke(&binding.keystroke);
            if is_macos_reserved_keystroke(&canonical) {
                return Err(ShortcutError::ForbiddenBinding(format!(
                    "{canonical} is reserved by macOS and NSH"
                )));
            }
            if is_editor_protected_keystroke(&canonical) && binding.when == ShortcutWhen::Always {
                return Err(ShortcutError::ForbiddenBinding(format!(
                    "editor key {canonical} must never be bound with when=\"always\""
                )));
            }
        }

        {
            let bindings_changed = self.snapshot.registered_bindings != payload.registered_bindings
                || self.snapshot.terminal_pass_chords != payload.terminal_pass_chords;
            let menu_changed = self.snapshot.menu_items.len() != payload.menu_items.len()
                || self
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
                self.snapshot.keymap_revision = self.snapshot.keymap_revision.saturating_add(1);
                self.snapshot.registered_bindings = payload.registered_bindings;
                self.snapshot.terminal_pass_chords = payload.terminal_pass_chords;
            }
            if menu_changed || self.snapshot.menu_generation == 0 {
                self.snapshot.menu_generation = self.snapshot.menu_generation.saturating_add(1);
                let next_gen = self.snapshot.menu_generation;
                let scratch_available = self.scratch_enabled || self.snapshot.dialogs.scratch_open;
                let scratch_open = self.snapshot.dialogs.scratch_open;
                self.snapshot.menu_items = payload
                    .menu_items
                    .into_iter()
                    .map(|mut item| {
                        item.generation = next_gen;
                        if item.id.as_ref() == "toggle-scratch" {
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
        }
        Ok(())
    }

    /// Mirrors TSX Command palette UI state into `ShortcutsSnapshot`.
    fn sync_palette_state(&mut self, update: PaletteStateUpdate) {
        self.snapshot.palette.open = update.open;
        self.snapshot.palette_initial_scope = update.initial_scope;
        self.snapshot.palette_query = update.query;
        self.snapshot.palette_scope_stack = update.scope_stack;
        self.snapshot.palette_selected_id = update.selected_id;
        self.snapshot.palette.actions_open = update.actions_open;
        self.snapshot.palette_quick_switch_phase = update.quick_switch_phase;
        self.snapshot.palette_restore_pane_id = update.restore_pane_id;
    }

    /// Opens or closes the Settings window. An empty section retains the last selection.
    fn set_settings_state(&mut self, open: bool, section: String) {
        self.snapshot.dialogs.settings_open = open;
        if open {
            if !section.is_empty() {
                self.snapshot.settings_section = section;
            }
            self.snapshot.settings_request = self.snapshot.settings_request.saturating_add(1);
        }
        if !open {
            self.snapshot.diagnostic.open = false;
            self.snapshot.diagnostic.focused = false;
            clear_diagnostic_result(&mut self.snapshot);
        }
    }

    /// Updates Shortcut Diagnostic capture field state (`DP-117`).
    /// Blurring or closing immediately clears the last diagnostic result.
    fn sync_diagnostic_state(&mut self, update: DiagnosticStateUpdate) {
        self.snapshot.diagnostic.open = update.open;
        self.snapshot.diagnostic.focused = update.open && update.focused;
        self.snapshot.diagnostic_context = update.context;
        if !update.open || !update.focused {
            clear_diagnostic_result(&mut self.snapshot);
        } else {
            self.snapshot.diagnostic_last_chord = update.last_chord;
            self.snapshot.diagnostic_last_owner = update.last_owner;
            self.snapshot.diagnostic_last_action = update.last_action;
            self.snapshot.diagnostic.last_executable = update.last_executable;
        }
    }

    /// Opens the native Command palette with an optional initial scope (`""`, `"commands"`, `"spaces"`).
    fn open_palette(&mut self, scope: &str, restore_pane_id: Option<PaneId>) {
        self.snapshot.palette.open = true;
        scope.clone_into(&mut self.snapshot.palette_initial_scope);
        self.snapshot.palette_query.clear();
        self.snapshot.palette.actions_open = false;
        self.snapshot.palette_scope_stack = if scope.is_empty() {
            Vec::new()
        } else {
            vec![scope.to_owned()]
        };
        self.snapshot.palette_quick_switch_phase = if scope == "spaces" {
            QuickSwitchPhase::Held
        } else {
            QuickSwitchPhase::Idle
        };
        if restore_pane_id.is_some() {
            self.snapshot.palette_restore_pane_id = restore_pane_id;
        }
    }

    /// Closes the native Command palette and returns the pane ID that should reclaim focus.
    fn close_palette(&mut self) {
        self.snapshot.palette.open = false;
        self.snapshot.palette_initial_scope.clear();
        self.snapshot.palette_query.clear();
        self.snapshot.palette_scope_stack.clear();
        self.snapshot.palette_selected_id = None;
        self.snapshot.palette.actions_open = false;
        self.snapshot.palette_quick_switch_phase = QuickSwitchPhase::Idle;
    }

    /// Synchronizes Scratch sheet visibility, runtime availability, and hidden foreground activity
    /// (offline/core-lost/no root disable the native `"toggle-scratch"` item) for the macOS menu
    /// (`Decision 0113`).
    fn set_scratch_menu_state(&mut self, open: bool, can_open: bool, foreground_busy: bool) {
        self.snapshot.dialogs.scratch_open = open;
        self.scratch_enabled = can_open;
        self.snapshot.menu_generation = self.snapshot.menu_generation.saturating_add(1);
        let generation = self.snapshot.menu_generation;
        let status_dot = !open && can_open && foreground_busy;
        for item in &mut self.snapshot.menu_items {
            if item.id.as_ref() == "toggle-scratch" {
                apply_scratch_item_state(item, open, can_open || open, status_dot, generation);
            }
        }
    }

    /// Handles window blur: cancels armed Spaces quick-switch without committing (`DP-105`) and
    /// clears diagnostic trial state (`DP-117`).
    fn handle_window_blur(&mut self) {
        if matches!(
            self.snapshot.palette_quick_switch_phase,
            QuickSwitchPhase::Held | QuickSwitchPhase::Switching
        ) {
            self.snapshot.palette_quick_switch_phase = QuickSwitchPhase::Open;
        }
        if self.snapshot.diagnostic.focused {
            self.snapshot.diagnostic.focused = false;
            clear_diagnostic_result(&mut self.snapshot);
        }
    }
}

fn clear_diagnostic_result(snapshot: &mut ShortcutsSnapshot) {
    snapshot.diagnostic_last_chord.clear();
    snapshot.diagnostic_last_owner.clear();
    snapshot.diagnostic_last_action.clear();
    snapshot.diagnostic.last_executable = false;
}

fn apply_scratch_item_state(
    item: &mut NativeMenuItem,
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

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn missing_dialog_target_preserves_the_existing_dialog() {
        let (controller, owner) =
            Controller::new(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        let mut tasks = tokio::task::JoinSet::new();
        tasks.spawn(owner);
        let space = SpaceId::from_static("sp-1");
        let opened = controller
            .apply(Command::SetNewTerminalDialog {
                open: true,
                target: Some(space.clone()),
            })
            .await
            .unwrap();
        assert!(opened.dialogs.new_terminal_dialog_open);
        assert_eq!(opened.new_terminal_target_space_id, Some(space.clone()));
        let unchanged = controller
            .apply(Command::SetNewTerminalDialog {
                open: true,
                target: None,
            })
            .await
            .unwrap();
        assert_eq!(unchanged, opened);
        let closed = controller
            .apply(Command::SetNewTerminalDialog {
                open: false,
                target: Some(space),
            })
            .await
            .unwrap();
        assert!(!closed.dialogs.new_terminal_dialog_open);
        assert_eq!(closed.new_terminal_target_space_id, None);
        drop(controller);
        tasks.join_next().await.unwrap().unwrap();
    }

    #[tokio::test]
    async fn a_search_for_everything_opens_with_its_words_and_the_next_palette_is_empty() {
        let (controller, owner) =
            Controller::new(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        let mut tasks = tokio::task::JoinSet::new();
        tasks.spawn(owner);
        let searching = controller
            .apply(Command::SearchEverywhere {
                query: "payout".into(),
                restore: None,
            })
            .await
            .unwrap();
        assert!(searching.palette.open);
        assert_eq!(searching.palette_query, "payout");
        assert_eq!(searching.palette_initial_scope, "all");
        let plain = controller
            .apply(Command::OpenPalette {
                scope: String::new(),
                restore: None,
            })
            .await
            .unwrap();
        assert_eq!(plain.palette_query, "");
        drop(controller);
        tasks.join_next().await.unwrap().unwrap();
    }

    #[tokio::test]
    async fn acknowledging_one_command_keeps_later_requests() {
        let (controller, owner) =
            Controller::new(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        let mut tasks = tokio::task::JoinSet::new();
        tasks.spawn(owner);
        controller
            .enqueue_terminal_command("first".to_owned())
            .unwrap();
        controller
            .enqueue_terminal_command("second".to_owned())
            .unwrap();
        controller.ack_terminal_commands(1).await.unwrap();
        let queue = controller.terminal_commands();
        assert_eq!(queue.requests.len(), 1);
        let request = queue.requests.first().unwrap();
        assert_eq!(request.action, "second");
        assert_eq!(request.sequence, 2);
        drop(controller);
        tasks.join_next().await.unwrap().unwrap();
    }
}
