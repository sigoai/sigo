//! Desktop effects for the terminal client. NSH does not own interaction state.

use crate::state::{ShellIntent, ShellStore};
use sigo_terminal_client::{InteractionError, SecureInputState, TerminalInteractionPort};
use std::path::Path;
use std::sync::Arc;

pub use sigo_terminal_client::{
    ClipboardPayload, DropOutcome, FilePeekState, LinkActivationOutcome, PasteOutcome,
    TerminalInteractionController,
};

pub(crate) struct DesktopTerminalPort {
    store: ShellStore,
}

pub(crate) fn controller(dir: &Path, store: ShellStore) -> TerminalInteractionController {
    #[cfg(feature = "automation")]
    let isolated = std::env::var_os(crate::automation::AUTOMATION_SOCKET_ENV).is_some();
    #[cfg(not(feature = "automation"))]
    let isolated = false;
    TerminalInteractionController::new(Some(dir), Arc::new(DesktopTerminalPort { store }), isolated)
}

impl TerminalInteractionPort for DesktopTerminalPort {
    fn read_clipboard(&self) -> ClipboardPayload {
        #[cfg(target_os = "macos")]
        return crate::appkit::pane::interactions::pasteboard();
        #[cfg(not(target_os = "macos"))]
        ClipboardPayload::Empty
    }

    fn write_clipboard_text(&self, text: &str) -> bool {
        #[cfg(target_os = "macos")]
        return crate::appkit::pane::interactions::write_pasteboard(text);
        #[cfg(not(target_os = "macos"))]
        {
            let _ = text;
            true
        }
    }

    fn open_external(&self, url: &str) -> Result<(), InteractionError> {
        self.store
            .dispatch(ShellIntent::OpenLink {
                url: url.to_owned(),
            })
            .map_err(|_| InteractionError::ExternalLink)?;
        #[cfg(all(target_os = "macos", not(feature = "automation")))]
        let _ = std::process::Command::new("open").arg(url).spawn();
        Ok(())
    }

    fn secure_input(&self, desired: bool) -> SecureInputState {
        #[cfg(target_os = "macos")]
        return crate::appkit::pane::interactions::set_secure_input(desired);
        #[cfg(not(target_os = "macos"))]
        SecureInputState::from_os(desired, desired)
    }
}
