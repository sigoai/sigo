//! Decode shell commands and publish the completed client operation.

use super::WorkbenchManager;
use crate::state::{ShellError, ShellIntent, ShellSnapshot};
use sigo_shell_client::workbench::{MountPane, PaneAction};
use sigo_terminal_client::{GridSize, KeyMods, KeyboardAccessMode};
use std::path::PathBuf;

impl WorkbenchManager {
    /// Dispatches any [`ShellIntent`] asynchronously (safe to call from Tokio worker tasks such
    /// as the automation server).
    pub async fn dispatch_intent_async(
        &self,
        intent: ShellIntent,
    ) -> Result<ShellSnapshot, ShellError> {
        match intent {
            ShellIntent::ConnectLocal { state_dir } => {
                let target = state_dir.map(PathBuf::from);
                self.inner.client.connect_local(target).await?;
            }
            ShellIntent::MountPane {
                pane_id,
                terminal_id,
                cols,
                rows,
                visible,
                focused,
            } => {
                self.inner
                    .client
                    .mount(MountPane {
                        pane_id,
                        requested_terminal: terminal_id,
                        grid: cols.zip(rows).map(|(cols, rows)| GridSize::new(cols, rows)),
                        visible: visible.unwrap_or(true),
                        focused: focused.unwrap_or(true),
                    })
                    .await?;
            }
            ShellIntent::UnmountPane { pane_id } => {
                self.unmount_pane(&pane_id)?;
            }
            ShellIntent::FocusPane { pane_id } => {
                self.inner.client.focus_pane(&pane_id)?;
            }
            ShellIntent::SetPaneVisibility { pane_id, visible } => {
                self.inner
                    .client
                    .apply_pane_action(&pane_id, PaneAction::Draw(visible))?;
            }
            ShellIntent::SendPaneInput { pane_id, text } => {
                self.inner
                    .client
                    .apply_pane_action(&pane_id, PaneAction::Input(text))?;
            }
            ShellIntent::SendPaneKey {
                pane_id,
                code,
                text,
                mods,
            } => {
                self.inner.client.apply_pane_action(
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
                self.inner
                    .client
                    .apply_pane_action(&pane_id, PaneAction::Resize { cols, rows })?;
            }
            ShellIntent::CreateLocalTerminal { command, name } => {
                self.inner
                    .client
                    .create_local_terminal(command, name)
                    .await?;
            }
            ShellIntent::SetPaneSearchOpen { pane_id, open } => {
                self.inner
                    .client
                    .apply_pane_action(&pane_id, PaneAction::Search(open))?;
            }
            ShellIntent::UpdatePaneSearch {
                pane_id,
                query,
                case_sensitive,
            } => {
                self.inner.client.apply_pane_action(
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
                self.inner.client.apply_pane_action(&pane_id, action)?;
            }
            ShellIntent::ScrollPaneToBottom { pane_id } => {
                self.inner
                    .client
                    .apply_pane_action(&pane_id, PaneAction::ScrollToBottom)?;
            }
            ShellIntent::ScrollPane { pane_id, target } => {
                let pane = self.inner.client.require_pane(&pane_id)?;
                target.apply(&pane);
            }
            ShellIntent::SetTerminalFont { family, size_px } => {
                return self.set_terminal_font(family, size_px.map(f32::from));
            }
            ShellIntent::StepTerminalFontSize { direction } => {
                return self.step_terminal_font_size(direction);
            }
            ShellIntent::SetTerminalOptionAsAlt { mode } => {
                return self.set_terminal_option_as_alt(&mode);
            }
            ShellIntent::SetTerminalColorScheme { scheme } => {
                self.interactions().set_color_scheme(&scheme);
            }
            ShellIntent::SetTerminalCopyOnSelect { enabled } => {
                self.interactions().set_copy_on_select(enabled);
            }
            ShellIntent::SetSecureKeyboardEntry { enabled } => {
                let _ = self
                    .interactions()
                    .set_secure_keyboard_entry_manual(enabled);
            }
            ShellIntent::RedrawPane { pane_id } => {
                self.inner
                    .client
                    .apply_pane_action(&pane_id, PaneAction::Redraw)?;
            }
            ShellIntent::SetPaneKeyboardAccess { pane_id, mode } => {
                let parsed = if mode.eq_ignore_ascii_case("output") {
                    KeyboardAccessMode::Output
                } else {
                    KeyboardAccessMode::Input
                };
                self.inner
                    .client
                    .apply_pane_action(&pane_id, PaneAction::KeyboardAccess(parsed))?;
            }
            ShellIntent::CloseFilePeek => {
                self.interactions().close_file_peek();
                self.notify_file_peek_listener();
            }
            ShellIntent::TakeControl { pane_id } => return self.take_control_pane(&pane_id),
            ShellIntent::LeaveTerminalView => return self.leave_terminal_view(),
            other => return self.inner.store.dispatch(other),
        }
        self.sync_store_snapshot()
    }
}
