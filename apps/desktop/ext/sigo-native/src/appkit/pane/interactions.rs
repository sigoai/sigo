use super::{clipboard, secure_input};
use crate::terminal_interactions::DesktopTerminalPort;
use sigo_terminal_client::{ClipboardPayload, SecureInputState, TerminalImageType};

impl DesktopTerminalPort {
    pub(crate) fn pasteboard() -> ClipboardPayload {
        match clipboard::read_general_pasteboard() {
            clipboard::NativePasteboardContent::Files(files) => ClipboardPayload::Files(files),
            clipboard::NativePasteboardContent::ImagePng(bytes) => ClipboardPayload::Image {
                image_type: sigo_terminal_client::detect_image_type(&bytes)
                    .unwrap_or(TerminalImageType::Png),
                bytes,
            },
            clipboard::NativePasteboardContent::Text(text) => ClipboardPayload::Text(text),
            clipboard::NativePasteboardContent::Empty => ClipboardPayload::Empty,
        }
    }

    pub(crate) fn write_pasteboard(text: &str) -> bool {
        clipboard::write_general_pasteboard_text(text)
    }

    pub(crate) fn set_secure_input(desired: bool) -> SecureInputState {
        let active = secure_input::set_secure_event_input(desired);
        SecureInputState::from_os(active, secure_input::os_is_enabled())
    }
}
