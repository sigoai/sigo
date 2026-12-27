//! Apply focused pane actions without importing native bindings.

use super::{MountPane, Workbench, WorkbenchError};
use crate::ShellIntent;
use sigo_terminal_client::{GridSize, KeyAction, KeyInput, KeyMods, KeyboardAccessMode, keys};
use sigo_types::id::PaneId;
use std::path::PathBuf;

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
    /// Carries out an intent about terminals. Gives back one that somebody else has to carry out.
    pub async fn apply_intent(
        &self,
        intent: ShellIntent,
    ) -> Result<Option<ShellIntent>, WorkbenchError> {
        match intent {
            ShellIntent::ConnectLocal { state_dir } => {
                let target = state_dir.map(PathBuf::from);
                self.connect_local(target).await?;
            }
            ShellIntent::MountPane {
                pane_id,
                terminal_id,
                cols,
                rows,
                visible,
                focused,
            } => {
                self.mount(MountPane {
                    pane_id,
                    requested_terminal: terminal_id,
                    grid: cols.zip(rows).map(|(cols, rows)| GridSize::new(cols, rows)),
                    visible: visible.unwrap_or(true),
                    focused: focused.unwrap_or(true),
                })
                .await?;
            }
            ShellIntent::FocusPane { pane_id } => {
                self.focus_pane(&pane_id)?;
            }
            ShellIntent::SetPaneVisibility { pane_id, visible } => {
                self.apply_pane_action(&pane_id, PaneAction::Draw(visible))?;
            }
            ShellIntent::SendPaneInput { pane_id, text } => {
                self.apply_pane_action(&pane_id, PaneAction::Input(text))?;
            }
            ShellIntent::SendPaneKey {
                pane_id,
                code,
                text,
                mods,
            } => {
                self.apply_pane_action(
                    &pane_id,
                    PaneAction::Key {
                        code,
                        text: text.unwrap_or_default(),
                        modifiers: KeyMods::from_bits(mods.unwrap_or(0)),
                    },
                )?;
            }
            ShellIntent::ResizePane {
                pane_id,
                cols,
                rows,
            } => {
                self.apply_pane_action(&pane_id, PaneAction::Resize { cols, rows })?;
            }
            ShellIntent::CreateLocalTerminal { command, name } => {
                self.create_local_terminal(command, name).await?;
            }
            ShellIntent::SetPaneSearchOpen { pane_id, open } => {
                self.apply_pane_action(&pane_id, PaneAction::Search(open))?;
            }
            ShellIntent::UpdatePaneSearch {
                pane_id,
                query,
                case_sensitive,
            } => {
                self.apply_pane_action(
                    &pane_id,
                    PaneAction::Query {
                        text: query,
                        case_sensitive,
                    },
                )?;
            }
            ShellIntent::NavigatePaneSearch { pane_id, direction } => {
                let action = if direction < 0 {
                    PaneAction::PreviousMatch
                } else {
                    PaneAction::NextMatch
                };
                self.apply_pane_action(&pane_id, action)?;
            }
            ShellIntent::ScrollPaneToBottom { pane_id } => {
                self.apply_pane_action(&pane_id, PaneAction::ScrollToBottom)?;
            }
            ShellIntent::ScrollPane { pane_id, target } => {
                let pane = self.require_pane(&pane_id)?;
                target.apply(&pane);
            }
            ShellIntent::RedrawPane { pane_id } => {
                self.apply_pane_action(&pane_id, PaneAction::Redraw)?;
            }
            ShellIntent::SetPaneKeyboardAccess { pane_id, mode } => {
                let parsed = if mode.eq_ignore_ascii_case("output") {
                    KeyboardAccessMode::Output
                } else {
                    KeyboardAccessMode::Input
                };
                self.apply_pane_action(&pane_id, PaneAction::KeyboardAccess(parsed))?;
            }
            other => return Ok(Some(other)),
        }
        Ok(None)
    }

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
