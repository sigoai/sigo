//! Apply focused pane actions without importing native bindings.

use super::{Workbench, WorkbenchError};
use sigo_terminal_client::{KeyAction, KeyInput, KeyMods, KeyboardAccessMode, keys};
use sigo_types::id::PaneId;

pub enum PaneAction {
    Draw(bool),
    Input(String),
    Key {
        code: String,
        text: String,
        modifiers: KeyMods,
    },
    Resize {
        cols: u16,
        rows: u16,
    },
    Search(bool),
    Query {
        text: String,
        case_sensitive: bool,
    },
    NextMatch,
    PreviousMatch,
    ScrollToBottom,
    Redraw,
    KeyboardAccess(KeyboardAccessMode),
}

impl Workbench {
    pub fn apply_pane_action(
        &self,
        pane_id: &PaneId,
        action: PaneAction,
    ) -> Result<(), WorkbenchError> {
        let pane = self.require_pane(pane_id)?;
        match action {
            PaneAction::Draw(visible) => pane.set_drawn(visible),
            PaneAction::Input(text) => {
                let _ = pane.send_text(&text);
            }
            PaneAction::Key {
                code,
                text,
                modifiers,
            } => {
                let (key, unshifted) = keys::from_w3c_code(&code);
                let _ = pane.send_key_with_pane_option(&KeyInput {
                    action: KeyAction::Press,
                    key,
                    mods: modifiers,
                    consumed_mods: KeyMods::NONE,
                    composing: false,
                    text: &text,
                    unshifted_codepoint: unshifted,
                });
            }
            PaneAction::Resize { cols, rows } => pane.resize(cols, rows, 0, 0),
            PaneAction::Search(true) => {
                let _ = pane.open_search();
            }
            PaneAction::Search(false) => {
                let _ = pane.close_search()?;
            }
            PaneAction::Query {
                text,
                case_sensitive,
            } => {
                let _ = pane.set_search_query(&text, case_sensitive)?;
            }
            PaneAction::NextMatch => {
                let _ = pane.search_next();
            }
            PaneAction::PreviousMatch => {
                let _ = pane.search_prev();
            }
            PaneAction::ScrollToBottom => {
                let _ = pane.scroll_to_bottom();
            }
            PaneAction::Redraw => {
                let _ = pane.trigger_redraw();
            }
            PaneAction::KeyboardAccess(mode) => pane.set_keyboard_access(mode),
        }
        Ok(())
    }
}
