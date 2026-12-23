//! Cross-platform terminal interaction services for `sigo-native` (zero `unsafe`, ADR-0087).
//!
//! Coordinates clipboard copy/paste (native `NSPasteboard` on macOS, isolated test clipboard in
//! automation runs), file drop & upload staging, link activation (validated `http`/`https` external
//! URL vs File Peek), live terminal font/Option settings persistence, and macOS Secure Keyboard Entry.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use sigo_terminal_client::{
    DEFAULT_FONT_FAMILY, DEFAULT_FONT_SIZE_PX, FileDropPlan, LinkTarget, OptionAsAlt,
    TerminalFontSettings, TerminalImageType, TerminalPane, is_allowed_external_url, plan_file_drop,
};

use crate::state::{ShellError, ShellIntent, ShellStore};

/// Clipboard payload read during paste (`Cmd+V` or Edit -> Paste).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClipboardPayload {
    Empty,
    Text(String),
    Image {
        image_type: TerminalImageType,
        bytes: Vec<u8>,
    },
    Files(Vec<PathBuf>),
    ReadError(String),
}

/// Outcome of a paste operation into a terminal pane.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PasteOutcome {
    pub kind: String,
    pub bytes_sent: usize,
    pub paste_id: Option<u32>,
    pub alert: Option<String>,
}

/// Outcome of dropping or pasting local files onto a terminal pane.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DropOutcome {
    pub mode: String,
    pub inserted_text: String,
    pub upload_ids: Vec<u32>,
}

/// Outcome of activating (`Cmd+click`) a detected terminal link.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkActivationOutcome {
    pub kind: String,
    pub target: String,
    pub is_local: bool,
}

/// Active File Peek state opened by `Cmd+clicking` a file path in terminal output (`DP-083..084`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilePeekState {
    pub open: bool,
    pub pane_id: String,
    /// Environment, core and terminal that printed the path.
    pub environment_id: String,
    pub core_id: String,
    pub terminal_id: String,
    pub raw_path: String,
    pub resolved_path: String,
    pub line: Option<u32>,
    pub column: Option<u32>,
    pub is_local: bool,
    pub can_open_externally: bool,
}

/// Persisted terminal text, color, and input settings (`DP-080`, `DP-102`, `NT-08`, `NT-10`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PersistedTerminalSettings {
    pub font_family: String,
    pub font_size_px: f32,
    /// `"false"` (native), `"left"`, `"right"`, `"true"` (both sides as Alt).
    pub option_as_alt: String,
    pub secure_keyboard_entry_manual: bool,
    /// `"sigo"`, `"contrast"`, `"paper"`, or `"theme"`.
    pub color_scheme: String,
    pub copy_on_select: bool,
}

/// Terminal color choices, matching `TERMINAL_SCHEME_NAMES` in `@sigo/design-tokens`.
const COLOR_SCHEMES: [&str; 4] = ["sigo", "contrast", "paper", "theme"];

impl Default for PersistedTerminalSettings {
    fn default() -> Self {
        Self {
            font_family: String::from(DEFAULT_FONT_FAMILY),
            font_size_px: DEFAULT_FONT_SIZE_PX,
            option_as_alt: String::from("true"),
            secure_keyboard_entry_manual: false,
            color_scheme: String::from("theme"),
            copy_on_select: false,
        }
    }
}

impl PersistedTerminalSettings {
    #[must_use]
    pub fn font_settings(&self) -> TerminalFontSettings {
        TerminalFontSettings::normalized(self.font_family.clone(), self.font_size_px)
    }

    #[must_use]
    pub fn option_as_alt_mode(&self) -> OptionAsAlt {
        parse_option_as_alt(&self.option_as_alt)
    }
}

/// Parses canonical string representation of macOS Option-as-Alt mode (`TerminalOptionSettings`).
#[must_use]
pub fn parse_option_as_alt(raw: &str) -> OptionAsAlt {
    match raw.trim().to_ascii_lowercase().as_str() {
        "false" | "native" | "none" => OptionAsAlt::False,
        "left" | "leftalt" | "left_alt" => OptionAsAlt::Left,
        "right" | "rightalt" | "right_alt" => OptionAsAlt::Right,
        _ => OptionAsAlt::True,
    }
}

/// Formats `OptionAsAlt` as canonical string.
#[must_use]
pub const fn format_option_as_alt(mode: OptionAsAlt) -> &'static str {
    match mode {
        OptionAsAlt::False => "false",
        OptionAsAlt::Left => "left",
        OptionAsAlt::Right => "right",
        OptionAsAlt::True => "true",
    }
}

/// Secure Keyboard Entry status snapshot (`NT-10`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "flat NSH TSX bridge snapshot: each flag is an independent display fact; reshaping it changes the TSX contract (SIGO-1176 follow-up)"
)]
pub struct SecureInputSnapshot {
    pub manual_enabled: bool,
    pub password_prompt_active: bool,
    pub os_active: bool,
    pub os_reported_enabled: bool,
    pub enable_count: u32,
    pub disable_count: u32,
}

struct InteractionInner {
    /// Optional isolated test clipboard override so automated tests never touch the host OS clipboard.
    test_clipboard: Option<ClipboardPayload>,
    /// Last clipboard text written (for inspection in test builds).
    last_copied_text: String,
    /// Persisted font, Option-as-Alt, and manual secure-entry preferences.
    settings: PersistedTerminalSettings,
    /// Optional path to `terminal-settings.json` inside `SIGO_STATE_DIR`.
    settings_path: Option<PathBuf>,
    /// Active File Peek surface (`DP-083`, `DP-084`).
    file_peek: FilePeekState,
    /// Recorded local file paths opened via File Peek's "Open externally" action (`DP-083`).
    opened_external_files: Vec<String>,
    /// Last non-fatal clipboard/interaction alert shown to the user (`DP-095`).
    last_alert: Option<String>,
    /// Tracks whether a terminal pane currently has focus and whether password prompt is active.
    pane_focused: bool,
    password_prompt_active: bool,
    /// Cross-platform counters when not running on macOS.
    #[cfg(not(target_os = "macos"))]
    secure_active: bool,
    #[cfg(not(target_os = "macos"))]
    secure_enables: u32,
    #[cfg(not(target_os = "macos"))]
    secure_disables: u32,
}

/// Thread-safe coordinator for native terminal interactions owned by [`crate::WorkbenchManager`].
#[derive(Clone)]
pub struct TerminalInteractionController {
    inner: Arc<Mutex<InteractionInner>>,
}

impl Default for TerminalInteractionController {
    fn default() -> Self {
        Self::new(None)
    }
}

impl TerminalInteractionController {
    /// Creates a new interaction controller, loading persisted settings from `state_dir` if present.
    #[must_use]
    pub fn new(state_dir: Option<&Path>) -> Self {
        let settings_path = state_dir.map(|dir| dir.join("terminal-settings.json"));
        let settings = settings_path
            .as_deref()
            .and_then(load_settings_file)
            .unwrap_or_default();
        // In automation builds, default to an isolated in-memory clipboard when the automation
        // socket is configured so tests never pollute or race with the host macOS pasteboard.
        #[cfg(feature = "automation")]
        let use_isolated_clipboard =
            std::env::var_os(crate::automation::AUTOMATION_SOCKET_ENV).is_some();
        #[cfg(not(feature = "automation"))]
        let use_isolated_clipboard = false;
        Self {
            inner: Arc::new(Mutex::new(InteractionInner {
                test_clipboard: use_isolated_clipboard.then_some(ClipboardPayload::Empty),
                last_copied_text: String::new(),
                settings,
                settings_path,
                file_peek: FilePeekState::default(),
                opened_external_files: Vec::new(),
                last_alert: None,
                pane_focused: false,
                password_prompt_active: false,
                #[cfg(not(target_os = "macos"))]
                secure_active: false,
                #[cfg(not(target_os = "macos"))]
                secure_enables: 0,
                #[cfg(not(target_os = "macos"))]
                secure_disables: 0,
            })),
        }
    }

    /// Rebinds settings persistence to `state_dir` and loads any saved settings.
    pub fn bind_state_dir(&self, state_dir: &Path) -> PersistedTerminalSettings {
        let path = state_dir.join("terminal-settings.json");
        let loaded = load_settings_file(&path);
        let mut guard = self.lock();
        guard.settings_path = Some(path);
        if let Some(settings) = loaded {
            guard.settings = settings;
        }
        guard.settings.clone()
    }

    /// Returns current persisted terminal settings.
    #[must_use]
    pub fn settings(&self) -> PersistedTerminalSettings {
        self.lock().settings.clone()
    }

    /// Updates font family and/or size and persists cleanly with `0600` permissions (`DP-080`, `NT-08`).
    pub fn set_font(&self, family: Option<String>, size_px: Option<f32>) -> TerminalFontSettings {
        let mut guard = self.lock();
        let next_family = family.unwrap_or_else(|| guard.settings.font_family.clone());
        let next_size = size_px.unwrap_or(guard.settings.font_size_px);
        let normalized = TerminalFontSettings::normalized(next_family, next_size);
        guard.settings.font_family.clone_from(&normalized.family);
        guard.settings.font_size_px = normalized.size_px;
        persist_settings_locked(&guard);
        normalized
    }

    /// Steps terminal font size (`delta`: `+1` zoom in, `-1` zoom out, `0` reset to 14 px).
    pub fn step_font_size(&self, direction: i8) -> TerminalFontSettings {
        let mut guard = self.lock();
        let current = guard.settings.font_settings();
        let next = match direction {
            d if d > 0 => current.zoom_in(),
            d if d < 0 => current.zoom_out(),
            _ => current.reset_size(),
        };
        guard.settings.font_family.clone_from(&next.family);
        guard.settings.font_size_px = next.size_px;
        persist_settings_locked(&guard);
        next
    }

    /// Updates Option-as-Alt mode and persists (`DP-102`).
    pub fn set_option_as_alt(&self, raw: &str) -> OptionAsAlt {
        let mode = parse_option_as_alt(raw);
        let mut guard = self.lock();
        format_option_as_alt(mode).clone_into(&mut guard.settings.option_as_alt);
        persist_settings_locked(&guard);
        mode
    }

    /// Persists the terminal colors. An unknown name follows the app theme.
    pub fn set_color_scheme(&self, scheme: &str) {
        let known = COLOR_SCHEMES.contains(&scheme);
        let mut guard = self.lock();
        guard.settings.color_scheme = String::from(if known { scheme } else { "theme" });
        persist_settings_locked(&guard);
    }

    /// Persists copy on select.
    pub fn set_copy_on_select(&self, enabled: bool) {
        let mut guard = self.lock();
        guard.settings.copy_on_select = enabled;
        persist_settings_locked(&guard);
    }

    /// Updates manual Secure Keyboard Entry toggle (`NT-10`) and synchronizes Carbon OS state.
    pub fn set_secure_keyboard_entry_manual(&self, enabled: bool) -> SecureInputSnapshot {
        let mut guard = self.lock();
        guard.settings.secure_keyboard_entry_manual = enabled;
        persist_settings_locked(&guard);
        sync_secure_input_locked(&mut guard)
    }

    /// Updates terminal focus & password-prompt flags for Secure Keyboard Entry (`NT-10`).
    pub fn sync_pane_security(
        &self,
        pane_focused: bool,
        password_prompt_active: bool,
    ) -> SecureInputSnapshot {
        let mut guard = self.lock();
        guard.pane_focused = pane_focused;
        guard.password_prompt_active = password_prompt_active;
        sync_secure_input_locked(&mut guard)
    }

    /// Returns current Secure Keyboard Entry telemetry snapshot (`NT-10`).
    #[must_use]
    pub fn secure_input_snapshot(&self) -> SecureInputSnapshot {
        let guard = self.lock();
        build_secure_snapshot(&guard)
    }

    /// Guarantees Secure Keyboard Entry is disabled on shutdown (`NT-10`).
    pub fn shutdown(&self) {
        let mut guard = self.lock();
        guard.pane_focused = false;
        guard.password_prompt_active = false;
        let _ = sync_secure_input_locked(&mut guard);
        #[cfg(target_os = "macos")]
        crate::appkit::pane::secure_input::disable_if_active();
    }

    /// Sets isolated test clipboard payload (used by test automation seam).
    pub fn set_test_clipboard(&self, payload: ClipboardPayload) {
        let mut guard = self.lock();
        guard.test_clipboard = Some(payload);
    }

    /// Reads the current clipboard text (from test clipboard if active, else macOS `NSPasteboard`).
    #[must_use]
    pub fn read_clipboard(&self) -> ClipboardPayload {
        let test_override = self.lock().test_clipboard.clone();
        if let Some(payload) = test_override {
            return payload;
        }
        #[cfg(target_os = "macos")]
        {
            match crate::appkit::pane::clipboard::read_general_pasteboard() {
                crate::appkit::pane::clipboard::NativePasteboardContent::Files(files) => {
                    ClipboardPayload::Files(files)
                }
                crate::appkit::pane::clipboard::NativePasteboardContent::ImagePng(bytes) => {
                    ClipboardPayload::Image {
                        image_type: sigo_terminal_client::detect_image_type(&bytes)
                            .unwrap_or(TerminalImageType::Png),
                        bytes,
                    }
                }
                crate::appkit::pane::clipboard::NativePasteboardContent::Text(text) => {
                    ClipboardPayload::Text(text)
                }
                crate::appkit::pane::clipboard::NativePasteboardContent::Empty => {
                    ClipboardPayload::Empty
                }
            }
        }
        #[cfg(not(target_os = "macos"))]
        {
            ClipboardPayload::Empty
        }
    }

    /// Writes UTF-8 text to the active clipboard (`NSPasteboard` on macOS, or isolated test clipboard).
    pub fn write_clipboard_text(&self, text: &str) -> bool {
        let mut guard = self.lock();
        text.clone_into(&mut guard.last_copied_text);
        if guard.test_clipboard.is_some() {
            guard.test_clipboard = Some(ClipboardPayload::Text(text.to_owned()));
            return true;
        }
        drop(guard);
        #[cfg(target_os = "macos")]
        {
            crate::appkit::pane::clipboard::write_general_pasteboard_text(text)
        }
        #[cfg(not(target_os = "macos"))]
        {
            true
        }
    }

    /// Returns the most recent text copied by `Cmd+C`.
    #[must_use]
    pub fn last_copied_text(&self) -> String {
        self.lock().last_copied_text.clone()
    }

    /// Copies the pane's active selection to clipboard if non-empty (`NT-02`, `DP-092`, `DP-093`).
    pub fn copy_selection(&self, pane: &TerminalPane) -> Option<String> {
        let text = pane.selected_text()?;
        if text.is_empty() {
            return None;
        }
        let _ = self.write_clipboard_text(&text);
        Some(text)
    }

    /// Pastes clipboard contents into `pane` (`NT-03`, `DP-089`, `DP-094..097`, `DP-100`).
    ///
    /// - Empty clipboard: silent no-op (`0` bytes sent).
    /// - Read failure: records user-visible alert without leaking any bytes to the PTY (`DP-095`).
    /// - Copied Finder files: local non-temp files insert original POSIX path (`DP-097`); remote
    ///   machine or macOS temp screenshots upload via `UpstreamRecord::FileUpload` (`DP-100`).
    /// - Bitmap image: uploads via `UpstreamRecord::Image` (`DP-089`, `DP-097`).
    /// - Text: wraps in DEC 2004 bracketed paste when active and takes control on `Observing`.
    pub fn paste_into_pane(&self, pane: &TerminalPane) -> Result<PasteOutcome, ShellError> {
        let payload = self.read_clipboard();
        match payload {
            ClipboardPayload::Empty => Ok(PasteOutcome {
                kind: String::from("empty"),
                bytes_sent: 0,
                paste_id: None,
                alert: None,
            }),
            ClipboardPayload::ReadError(reason) => {
                let alert = format!("Could not read clipboard: {reason}");
                self.lock().last_alert = Some(alert.clone());
                Ok(PasteOutcome {
                    kind: String::from("error"),
                    bytes_sent: 0,
                    paste_id: None,
                    alert: Some(alert),
                })
            }
            ClipboardPayload::Text(text) => {
                let bytes_sent = pane.paste_text(&text);
                Ok(PasteOutcome {
                    kind: String::from("text"),
                    bytes_sent,
                    paste_id: None,
                    alert: None,
                })
            }
            ClipboardPayload::Image { image_type, bytes } => {
                let paste_id = pane
                    .paste_image_now(image_type, &bytes)
                    .map_err(|err| ShellError::Workbench(err.to_string()))?;
                Ok(PasteOutcome {
                    kind: String::from("image"),
                    bytes_sent: bytes.len(),
                    paste_id: Some(paste_id),
                    alert: None,
                })
            }
            ClipboardPayload::Files(paths) => {
                let drop_outcome = self.handle_file_drop(pane, &paths)?;
                Ok(PasteOutcome {
                    kind: if drop_outcome.upload_ids.is_empty() {
                        String::from("filePath")
                    } else {
                        String::from("fileUpload")
                    },
                    bytes_sent: drop_outcome.inserted_text.len(),
                    paste_id: drop_outcome.upload_ids.first().copied(),
                    alert: None,
                })
            }
        }
    }

    /// Handles dropped or pasted local files (`NT-09`, `DP-098`, `DP-099`, `DP-100`).
    pub fn handle_file_drop(
        &self,
        pane: &TerminalPane,
        paths: &[PathBuf],
    ) -> Result<DropOutcome, ShellError> {
        if paths.is_empty() {
            return Ok(DropOutcome {
                mode: String::from("empty"),
                inserted_text: String::new(),
                upload_ids: Vec::new(),
            });
        }
        match plan_file_drop(paths, pane.is_remote_machine()) {
            FileDropPlan::InsertLocalPaths { text, .. } => {
                let _ = pane.send_text(&text);
                Ok(DropOutcome {
                    mode: String::from("localPath"),
                    inserted_text: text,
                    upload_ids: Vec::new(),
                })
            }
            FileDropPlan::UploadFiles { files } => {
                let mut upload_ids = Vec::with_capacity(files.len());
                for file_path in &files {
                    let bytes = fs::read(file_path).map_err(|err| {
                        ShellError::Workbench(format!(
                            "failed to read dropped file {}: {err}",
                            file_path.display()
                        ))
                    })?;
                    let name = file_path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("upload.bin");
                    let id = pane
                        .upload_file(name, &bytes, true)
                        .map_err(|err| ShellError::Workbench(err.to_string()))?;
                    upload_ids.push(id);
                }
                Ok(DropOutcome {
                    mode: String::from("upload"),
                    inserted_text: String::new(),
                    upload_ids,
                })
            }
        }
    }

    /// Activates a detected link (`Cmd+click`, `NT-05`, `DP-083`, `DP-084`).
    pub fn activate_link(
        &self,
        pane: &TerminalPane,
        target: LinkTarget,
        store: &ShellStore,
    ) -> Result<LinkActivationOutcome, ShellError> {
        match target {
            LinkTarget::ExternalUrl(url) => {
                if !is_allowed_external_url(&url) {
                    return Err(ShellError::InvalidExternalUrl(url));
                }
                let _ = store.dispatch(ShellIntent::OpenExternal { url: url.clone() })?;
                // In non-automation builds, also launch the system browser on macOS.
                #[cfg(all(target_os = "macos", not(feature = "automation")))]
                {
                    let _ = std::process::Command::new("open").arg(&url).spawn();
                }
                Ok(LinkActivationOutcome {
                    kind: String::from("externalUrl"),
                    target: url,
                    is_local: false,
                })
            }
            LinkTarget::FilePath {
                raw,
                resolved_path,
                line,
                column,
            } => {
                let is_local = !pane.is_remote_machine();
                let address = pane.address();
                let peek = FilePeekState {
                    open: true,
                    pane_id: pane.pane_id().to_owned(),
                    environment_id: address.environment_id.clone(),
                    core_id: address.core_id.clone(),
                    terminal_id: address.terminal_id.clone(),
                    raw_path: raw,
                    resolved_path: resolved_path.clone(),
                    line,
                    column,
                    is_local,
                    can_open_externally: is_local,
                };
                self.lock().file_peek = peek;
                Ok(LinkActivationOutcome {
                    kind: String::from("filePeek"),
                    target: resolved_path,
                    is_local,
                })
            }
        }
    }

    /// Invokes File Peek's "Open externally" action (`DP-083`): strictly allowed ONLY on local files.
    pub fn open_file_peek_externally(&self) -> Result<String, ShellError> {
        let (path, is_local) = {
            let guard = self.lock();
            if !guard.file_peek.open {
                return Err(ShellError::InvalidIntent(String::from(
                    "file peek is not open",
                )));
            }
            (
                guard.file_peek.resolved_path.clone(),
                guard.file_peek.is_local,
            )
        };
        if !is_local {
            return Err(ShellError::InvalidIntent(String::from(
                "open externally is only available for local files",
            )));
        }
        self.lock().opened_external_files.push(path.clone());
        #[cfg(all(target_os = "macos", not(feature = "automation")))]
        {
            let _ = std::process::Command::new("open").arg(&path).spawn();
        }
        Ok(path)
    }

    /// Closes the active File Peek surface.
    pub fn close_file_peek(&self) {
        self.lock().file_peek = FilePeekState::default();
    }

    /// Returns the current File Peek snapshot.
    #[must_use]
    pub fn file_peek(&self) -> FilePeekState {
        self.lock().file_peek.clone()
    }

    /// Returns recorded paths opened via File Peek's Open externally action (`DP-083`).
    #[must_use]
    pub fn opened_external_files(&self) -> Vec<String> {
        self.lock().opened_external_files.clone()
    }

    /// Returns and clears the most recent user-visible interaction alert (`DP-095`).
    #[must_use]
    pub fn take_last_alert(&self) -> Option<String> {
        self.lock().last_alert.take()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, InteractionInner> {
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

fn sync_secure_input_locked(guard: &mut InteractionInner) -> SecureInputSnapshot {
    let desired = guard.pane_focused
        && (guard.settings.secure_keyboard_entry_manual || guard.password_prompt_active);
    #[cfg(target_os = "macos")]
    {
        let _ = crate::appkit::pane::secure_input::set_secure_event_input(desired);
    }
    #[cfg(not(target_os = "macos"))]
    {
        if guard.secure_active != desired {
            guard.secure_active = desired;
            if desired {
                guard.secure_enables = guard.secure_enables.saturating_add(1);
            } else {
                guard.secure_disables = guard.secure_disables.saturating_add(1);
            }
        }
    }
    build_secure_snapshot(guard)
}

fn build_secure_snapshot(guard: &InteractionInner) -> SecureInputSnapshot {
    #[cfg(target_os = "macos")]
    let (os_active, os_reported_enabled, (enable_count, disable_count)) = (
        crate::appkit::pane::secure_input::is_active(),
        crate::appkit::pane::secure_input::os_is_enabled(),
        crate::appkit::pane::secure_input::transition_counts(),
    );
    #[cfg(not(target_os = "macos"))]
    let (os_active, os_reported_enabled, enable_count, disable_count) = (
        guard.secure_active,
        guard.secure_active,
        guard.secure_enables,
        guard.secure_disables,
    );
    SecureInputSnapshot {
        manual_enabled: guard.settings.secure_keyboard_entry_manual,
        password_prompt_active: guard.password_prompt_active,
        os_active,
        os_reported_enabled,
        enable_count,
        disable_count,
    }
}

fn load_settings_file(path: &Path) -> Option<PersistedTerminalSettings> {
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

fn persist_settings_locked(guard: &InteractionInner) {
    let Some(path) = &guard.settings_path else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string_pretty(&guard.settings)
        && fs::write(path, json).is_ok()
    {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn persists_font_and_option_settings_and_enforces_clamping() {
        let dir = std::env::temp_dir().join(format!("sigo-term-settings-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let ctrl = TerminalInteractionController::new(Some(&dir));

        let big = ctrl.set_font(Some(String::from("Menlo")), Some(28.0));
        assert_eq!(big.family, "Menlo");
        assert_eq!(big.size_px, 20.0);

        let zoomed_out = ctrl.step_font_size(-1);
        assert_eq!(zoomed_out.size_px, 18.0);

        let opt = ctrl.set_option_as_alt("left");
        assert_eq!(opt, OptionAsAlt::Left);

        ctrl.set_color_scheme("contrast");
        ctrl.set_copy_on_select(true);

        // Reload from disk and verify persistence across restarts.
        let reloaded = TerminalInteractionController::new(Some(&dir));
        let settings = reloaded.settings();
        assert_eq!(settings.font_family, "Menlo");
        assert_eq!(settings.font_size_px, 18.0);
        assert_eq!(settings.option_as_alt_mode(), OptionAsAlt::Left);
        assert_eq!(settings.color_scheme, "contrast");
        assert!(settings.copy_on_select);

        reloaded.set_color_scheme("unknown");
        assert_eq!(reloaded.settings().color_scheme, "theme");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn settings_saved_before_colors_and_copy_on_select_keep_their_values() {
        let old = r#"{"fontFamily":"Menlo","fontSizePx":16.0,"optionAsAlt":"left","secureKeyboardEntryManual":true}"#;
        let settings: PersistedTerminalSettings = serde_json::from_str(old).unwrap();
        assert_eq!(settings.font_family, "Menlo");
        assert!(settings.secure_keyboard_entry_manual);
        assert_eq!(settings.color_scheme, "theme");
        assert!(!settings.copy_on_select);
    }

    #[test]
    fn secure_keyboard_entry_balances_enable_and_disable_on_focus_loss_and_shutdown() {
        let ctrl = TerminalInteractionController::new(None);
        let before = ctrl.secure_input_snapshot();
        assert!(!before.os_active);

        let active = ctrl.sync_pane_security(true, true);
        assert!(active.os_active);
        assert!(active.enable_count > before.enable_count);

        let unfocused = ctrl.sync_pane_security(false, true);
        assert!(!unfocused.os_active);
        assert!(unfocused.disable_count > before.disable_count);

        let _ = ctrl.set_secure_keyboard_entry_manual(true);
        let manual_active = ctrl.sync_pane_security(true, false);
        assert!(manual_active.os_active);

        ctrl.shutdown();
        assert!(!ctrl.secure_input_snapshot().os_active);
    }
}
