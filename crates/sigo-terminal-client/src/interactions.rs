//! The terminal interaction owner serializes edits to preferences, focus and File Peek.
//! Pasteboard access stays on the caller's thread. Only the owner's thread writes preferences.

mod input;
mod settings;
#[cfg(test)]
mod tests;

use crate::{OptionAsAlt, TerminalFontSettings};
pub use input::{
    ClipboardPayload, DropOutcome, FilePeekState, InteractionError, LinkActivationOutcome,
    PasteOutcome,
};
use settings::{COLOR_SCHEMES, load_settings_file, save_settings};
pub use settings::{PersistedTerminalSettings, format_option_as_alt, parse_option_as_alt};
use std::path::{Path, PathBuf};
use std::sync::{Arc, mpsc};
use std::thread::{self, JoinHandle};
use tokio::sync::watch;

pub trait TerminalInteractionPort: Send + Sync {
    fn read_clipboard(&self) -> ClipboardPayload;
    fn write_clipboard_text(&self, text: &str) -> bool;
    fn open_external(&self, url: &str) -> Result<(), InteractionError>;
    fn secure_input(&self, desired: bool) -> SecureInputState;
}

/// Process ownership and the OS-wide input flag can differ if another app holds a lease.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum SecureInputState {
    #[default]
    Disabled,
    Held,
    HeldByAnotherApp,
    AwaitingSystem,
}

impl SecureInputState {
    pub const fn from_os(active: bool, reported: bool) -> Self {
        match (active, reported) {
            (false, false) => Self::Disabled,
            (true, true) => Self::Held,
            (false, true) => Self::HeldByAnotherApp,
            (true, false) => Self::AwaitingSystem,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SecureInputSnapshot {
    pub manual_enabled: bool,
    pub password_prompt_active: bool,
    pub state: SecureInputState,
    pub enable_count: u32,
    pub disable_count: u32,
}

impl SecureInputSnapshot {
    pub const fn os_active(&self) -> bool {
        matches!(
            self.state,
            SecureInputState::Held | SecureInputState::AwaitingSystem
        )
    }

    pub const fn os_reported_enabled(&self) -> bool {
        matches!(
            self.state,
            SecureInputState::Held | SecureInputState::HeldByAnotherApp
        )
    }

    /// Whether what is typed in Sigo now may be a secret, so it must not wait in memory.
    ///
    /// `os_reported_enabled` does not count: macOS reports it for the whole login session, so any
    /// other program that holds Secure Keyboard Entry would make Sigo drop ordinary typing.
    #[must_use]
    pub const fn protects_typing(&self) -> bool {
        self.manual_enabled || self.password_prompt_active || self.os_active()
    }
}

#[derive(Clone, Default, PartialEq)]
struct Snapshot {
    settings: PersistedTerminalSettings,
    security: SecureInputSnapshot,
    pane_focused: bool,
    file_peek: FilePeekState,
}

struct State {
    settings_path: Option<PathBuf>,
    settings: PersistedTerminalSettings,
    security: SecureInputSnapshot,
    pane_focused: bool,
    file_peek: FilePeekState,
    test_clipboard: Option<ClipboardPayload>,
    last_copied_text: String,
    last_alert: Option<String>,
    port: Arc<dyn TerminalInteractionPort>,
}

impl State {
    fn snapshot(&self) -> Snapshot {
        Snapshot {
            settings: self.settings.clone(),
            security: self.security,
            pane_focused: self.pane_focused,
            file_peek: self.file_peek.clone(),
        }
    }

    fn refresh_security(&mut self) {
        self.security.manual_enabled = self.settings.secure_keyboard_entry_manual;
        let desired = self.pane_focused
            && (self.security.manual_enabled || self.security.password_prompt_active);
        let was_active = self.security.os_active();
        self.security.state = self.port.secure_input(desired);
        match (was_active, self.security.os_active()) {
            (false, true) => {
                self.security.enable_count = self.security.enable_count.saturating_add(1);
            }
            (true, false) => {
                self.security.disable_count = self.security.disable_count.saturating_add(1);
            }
            _ => {}
        }
    }
}

type Reply = Box<dyn FnOnce() + Send>;
type Command = Box<dyn FnOnce(&mut State) -> Reply + Send>;

struct Owner {
    commands: Option<mpsc::SyncSender<Command>>,
    thread: Option<JoinHandle<()>>,
}

impl Drop for Owner {
    fn drop(&mut self) {
        drop(self.commands.take());
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

#[derive(Clone)]
pub struct TerminalInteractionController {
    owner: Arc<Owner>,
    port: Arc<dyn TerminalInteractionPort>,
    snapshots: watch::Receiver<Snapshot>,
    preferences: watch::Receiver<PersistedTerminalSettings>,
}

impl TerminalInteractionController {
    /// The joined thread keeps synchronous terminal callbacks usable without a Tokio context.
    /// Backpressure is limited to 32 pending commands. Reads use immutable watch snapshots.
    #[must_use]
    pub fn new(
        state_dir: Option<&Path>,
        port: Arc<dyn TerminalInteractionPort>,
        isolated: bool,
    ) -> Self {
        let settings_path = state_dir.map(|dir| dir.join("terminal-settings.json"));
        let settings = settings_path
            .as_deref()
            .and_then(load_settings_file)
            .unwrap_or_default();
        let mut state = State {
            settings_path,
            security: SecureInputSnapshot {
                manual_enabled: settings.secure_keyboard_entry_manual,
                ..SecureInputSnapshot::default()
            },
            settings,
            pane_focused: false,
            file_peek: FilePeekState::default(),
            test_clipboard: isolated.then_some(ClipboardPayload::Empty),
            last_copied_text: String::new(),
            last_alert: None,
            port: Arc::clone(&port),
        };
        let (commands, queue) = mpsc::sync_channel::<Command>(32);
        let (publisher, snapshots) = watch::channel(state.snapshot());
        let (settings_tx, preferences) = watch::channel(state.settings.clone());
        #[expect(
            clippy::disallowed_methods,
            reason = "Owner closes the bounded queue and joins the preferences thread on drop"
        )]
        let thread = thread::Builder::new()
            .name("sigo-terminal-interactions".into())
            .spawn(move || {
                while let Ok(command) = queue.recv() {
                    let reply = command(&mut state);
                    let snapshot = state.snapshot();
                    publisher.send_if_modified(|current| {
                        if *current == snapshot {
                            return false;
                        }
                        *current = snapshot;
                        true
                    });
                    if settings_tx.borrow().ne(&state.settings) {
                        settings_tx.send_replace(state.settings.clone());
                    }
                    reply();
                }
                if state.security.os_active() {
                    state.port.secure_input(false);
                }
            });
        Self {
            owner: Arc::new(Owner {
                commands: Some(commands),
                thread: thread.ok(),
            }),
            port,
            snapshots,
            preferences,
        }
    }

    // Return to the caller only after the snapshot has been published. A disconnected
    // owner rejects the request and the caller keeps the last published value.
    fn request<T: Send + 'static>(
        &self,
        command: impl FnOnce(&mut State) -> T + Send + 'static,
    ) -> Option<T> {
        let (reply, result) = mpsc::sync_channel(1);
        self.owner
            .commands
            .as_ref()?
            .send(Box::new(move |state| {
                let value = command(state);
                Box::new(move || {
                    let _ = reply.send(value);
                })
            }))
            .ok()?;
        result.recv().ok()
    }

    fn apply(&self, command: impl FnOnce(&mut State) + Send + 'static) {
        let _ = self.request(command);
    }

    fn edit_settings<T: Send + 'static>(
        &self,
        edit: impl FnOnce(&mut PersistedTerminalSettings) -> T + Send + 'static,
    ) -> Option<T> {
        self.request(move |state| {
            let before = state.settings.clone();
            let value = edit(&mut state.settings);
            if before != state.settings {
                if let Some(path) = &state.settings_path {
                    save_settings(path, &state.settings);
                }
                if before.secure_keyboard_entry_manual
                    != state.settings.secure_keyboard_entry_manual
                {
                    state.refresh_security();
                }
            }
            value
        })
    }

    pub fn bind_state_dir(&self, state_dir: &Path) -> PersistedTerminalSettings {
        let path = state_dir.join("terminal-settings.json");
        self.apply(move |state| {
            if let Some(settings) = load_settings_file(&path) {
                state.settings = settings;
                state.refresh_security();
            }
            state.settings_path = Some(path);
        });
        self.settings()
    }

    pub fn set_font(&self, family: Option<String>, size_px: Option<f32>) -> TerminalFontSettings {
        self.edit_settings(move |settings| {
            let normalized = TerminalFontSettings::normalized(
                family.unwrap_or_else(|| settings.font_family.clone()),
                size_px.unwrap_or(settings.font_size_px),
            );
            settings.font_family.clone_from(&normalized.family);
            settings.font_size_px = normalized.size_px;
            normalized
        })
        .unwrap_or_else(|| self.settings().font_settings())
    }

    pub fn step_font_size(&self, direction: i8) -> TerminalFontSettings {
        self.edit_settings(move |settings| {
            let current = settings.font_settings();
            let next = match direction {
                d if d > 0 => current.zoom_in(),
                d if d < 0 => current.zoom_out(),
                _ => current.reset_size(),
            };
            settings.font_size_px = next.size_px;
            next
        })
        .unwrap_or_else(|| self.settings().font_settings())
    }

    pub fn set_option_as_alt(&self, raw: &str) -> OptionAsAlt {
        let mode = parse_option_as_alt(raw);
        self.edit_settings(move |settings| {
            format_option_as_alt(mode).clone_into(&mut settings.option_as_alt);
            mode
        })
        .unwrap_or_else(|| self.settings().option_as_alt_mode())
    }

    pub fn set_color_scheme(&self, scheme: &str) {
        let value = String::from(if COLOR_SCHEMES.contains(&scheme) {
            scheme
        } else {
            "theme"
        });
        let _ = self.edit_settings(move |settings| settings.color_scheme = value);
    }

    pub fn set_copy_on_select(&self, enabled: bool) {
        let _ = self.edit_settings(move |settings| settings.copy_on_select = enabled);
    }

    pub fn set_secure_keyboard_entry_manual(&self, enabled: bool) -> SecureInputSnapshot {
        let _ = self.edit_settings(move |settings| settings.secure_keyboard_entry_manual = enabled);
        self.secure_input_snapshot()
    }

    pub fn sync_pane_security(&self, focused: bool, password: bool) -> SecureInputSnapshot {
        // Render frames repeat the same input facts. Do not enqueue a command for each frame.
        {
            let current = self.snapshots.borrow();
            if current.pane_focused == focused
                && current.security.password_prompt_active == password
            {
                return current.security;
            }
        }
        self.apply(move |state| {
            state.pane_focused = focused;
            state.security.password_prompt_active = password;
            state.refresh_security();
        });
        self.secure_input_snapshot()
    }

    #[must_use]
    pub fn secure_input_snapshot(&self) -> SecureInputSnapshot {
        self.snapshots.borrow().security
    }

    pub fn shutdown(&self) {
        self.apply(|state| {
            state.pane_focused = false;
            state.security.password_prompt_active = false;
            state.refresh_security();
        });
    }

    pub fn set_test_clipboard(&self, payload: ClipboardPayload) {
        self.apply(move |state| state.test_clipboard = Some(payload));
    }

    #[must_use]
    pub fn read_clipboard(&self) -> ClipboardPayload {
        match self.request(|state| state.test_clipboard.clone()) {
            Some(Some(payload)) => payload,
            Some(None) => self.port.read_clipboard(),
            None => ClipboardPayload::ReadError(String::from("Restart Sigo and try again.")),
        }
    }

    pub fn write_clipboard_text(&self, text: &str) -> bool {
        let owned = text.to_owned();
        match self.request(move |state| {
            state.last_copied_text.clone_from(&owned);
            if let Some(clipboard) = &mut state.test_clipboard {
                *clipboard = ClipboardPayload::Text(owned);
                true
            } else {
                false
            }
        }) {
            Some(true) => true,
            Some(false) => self.port.write_clipboard_text(text),
            None => false,
        }
    }

    #[must_use]
    pub fn last_copied_text(&self) -> String {
        self.request(|state| state.last_copied_text.clone())
            .unwrap_or_default()
    }

    #[must_use]
    pub fn subscribe_settings(&self) -> watch::Receiver<PersistedTerminalSettings> {
        self.preferences.clone()
    }

    #[must_use]
    pub fn settings(&self) -> PersistedTerminalSettings {
        self.preferences.borrow().clone()
    }
}
