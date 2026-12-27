//! Carry out the shell intents that need this Mac, and publish the completed client operation.

use super::WorkbenchManager;
use crate::state::{ShellError, ShellIntent, ShellSnapshot};

impl WorkbenchManager {
    /// Dispatches any [`ShellIntent`] asynchronously (safe to call from Tokio worker tasks such
    /// as the automation server).
    pub async fn dispatch_intent_async(
        &self,
        intent: ShellIntent,
    ) -> Result<ShellSnapshot, ShellError> {
        let Some(intent) = self.inner.client.apply_intent(intent).await? else {
            return self.sync_store_snapshot();
        };
        match intent {
            ShellIntent::UnmountPane { pane_id } => {
                self.unmount_pane(&pane_id)?;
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
