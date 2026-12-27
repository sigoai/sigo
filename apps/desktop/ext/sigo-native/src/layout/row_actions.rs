//! What the menus of the sidebar and the tab strip do to a whole Space, its worktree, or a
//! terminal that no visible tab shows.

pub use crate::bindings::layout::snapshot::WorktreeStateVm;
use sigo_environment_client::EnvironmentClient;
use sigo_layout_client::LayoutClient;
use sigo_shell_client::layout::row_actions::{RemovalError, refusal_text};
use sigo_types::id::{SpaceId, TerminalId};

use super::{LayoutController, LayoutShellSnapshot, LayoutTarget};
use crate::state::ShellError;

const SPACE_LEFT: &str = "The worktree is gone, but its Space did not close with all its programs. Delete what is left from the sidebar.";

impl LayoutController {
    pub(super) async fn close_space(
        &self,
        client: &LayoutClient,
        space_id: SpaceId,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        let is_agent = self
            .inner
            .sidebar
            .agents(self.environment_of_layout(), client.core_id());
        let closed = client.close_space(space_id, is_agent).await;
        // Also after a failure: some of its tabs may be closed.
        let snapshot = self.reconcile_and_publish().await;
        closed.map_err(|error| self.front_error(error))?;
        Ok(snapshot)
    }

    /// Ends a program that a tab of its target shows. `false` when none does.
    pub(crate) async fn end_placed_terminal(
        &self,
        target: LayoutTarget,
        terminal_id: &TerminalId,
    ) -> Result<bool, ShellError> {
        let edit = self.begin_edit(Some(&target)).await?;
        let ended = edit.client.end_terminal(terminal_id).await;
        let ended = edit
            .finish(ended)
            .await
            .map_err(|error| self.edit_error(error));
        self.reconcile_and_publish().await;
        ended
    }

    /// The target in front: its connection and its layout.
    pub(super) fn active_layout(&self) -> Option<(LayoutTarget, EnvironmentClient, LayoutClient)> {
        let active = self.inner.sessions.active()?;
        Some((
            LayoutTarget::from(&active.handle),
            active.handle.env,
            active.client,
        ))
    }

    /// Reads what removing the worktree of a Space would mean. Changes nothing.
    pub async fn worktree_state(
        &self,
        target: LayoutTarget,
        space_id: SpaceId,
    ) -> Result<WorktreeStateVm, ShellError> {
        let handle = self.target_core(&target).await?;
        let info = self
            .inner
            .worktree_removal
            .check(&handle, space_id)
            .await
            .map_err(|error| ShellError::from_environment(&handle.computer_name, error))?;
        Ok(WorktreeStateVm {
            path: info.path,
            branch: info.branch,
            changed_files: info.changed_files,
            removable: info.refusal.is_none(),
            reason: info
                .refusal
                .map(refusal_text)
                .unwrap_or_default()
                .to_owned(),
        })
    }

    /// Delete the confirmed checkout before ending its programs. Its branch stays.
    pub async fn remove_worktree(
        &self,
        target: LayoutTarget,
        space_id: SpaceId,
        discard_changes: bool,
    ) -> Result<(), ShellError> {
        let handle = self.target_core(&target).await?;
        self.inner
            .worktree_removal
            .remove(&handle, &space_id, discard_changes)
            .await
            .map_err(|error| match error {
                RemovalError::Environment(error) => {
                    ShellError::from_environment(&handle.computer_name, error)
                }
                RemovalError::Refused(reason) => ShellError::Notice(reason.to_owned()),
            })?;
        let Ok(edit) = self.begin_edit(Some(&target)).await else {
            return Err(ShellError::Notice(String::from(SPACE_LEFT)));
        };
        let ended = edit.client.end_space(&space_id).await;
        edit.finish(Ok(()))
            .await
            .map_err(|error| self.edit_error(error))?;
        self.reconcile_and_publish().await;
        if ended {
            Ok(())
        } else {
            Err(ShellError::Notice(String::from(SPACE_LEFT)))
        }
    }
}
