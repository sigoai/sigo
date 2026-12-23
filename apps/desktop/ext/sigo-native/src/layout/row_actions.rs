//! What the menus of the sidebar and the tab strip do to a whole Space, its worktree, or a
//! terminal that no visible tab shows.

use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_environment_client::WorktreeRemovalRefusalInfo;
use sigo_layout_client::{CloseDisposition, LayoutClient, LayoutEditResult};
use sigo_shell_client::{SidebarSpacesSlice, SliceReceiver};

use super::{LayoutController, LayoutShellSnapshot, LayoutTarget};
use crate::state::ShellError;

/// What removing the worktree of a Space would mean, read before the question is asked.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeStateVm {
    pub path: String,
    /// Empty when no branch is checked out.
    pub branch: String,
    pub changed_files: u32,
    pub removable: bool,
    /// Why it cannot be removed, as a sentence. Empty when it can.
    pub reason: String,
}

const SPACE_LEFT: &str = "The worktree is gone, but its Space did not close with all its programs. End what is left from the sidebar.";

const fn refusal_text(refusal: WorktreeRemovalRefusalInfo) -> &'static str {
    match refusal {
        WorktreeRemovalRefusalInfo::RemoteMachine => {
            "This Space runs on another machine. Remove the worktree there."
        }
        WorktreeRemovalRefusalInfo::NoFolder => "Its folder is not on this disk.",
        WorktreeRemovalRefusalInfo::NotWorktree => "Its folder is not a Git worktree.",
        WorktreeRemovalRefusalInfo::MainCheckout => "This is the main checkout of its repository.",
        WorktreeRemovalRefusalInfo::Locked => {
            "Git keeps this worktree locked. Run `git worktree unlock` first."
        }
        WorktreeRemovalRefusalInfo::Shared => "Another Space works in this folder too.",
        WorktreeRemovalRefusalInfo::ChangedFiles => "It has files that are not committed.",
    }
}

impl LayoutController {
    /// Tells `Close Space` which terminals are agents.
    pub(crate) fn attach_sidebar(&self, sidebar: SliceReceiver<SidebarSpacesSlice>) {
        let _ = self.inner.sidebar.set(sidebar);
    }

    pub(super) async fn close_space(
        &self,
        client: &LayoutClient,
        space_id: String,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        let sidebar = self
            .inner
            .sidebar
            .get()
            .map(SliceReceiver::borrow_clone)
            .unwrap_or_default();
        let environment_id = self.environment_of_layout();
        let is_agent = |terminal_id: &str| {
            sidebar
                .computers
                .iter()
                .filter(|computer| computer.environment_id == environment_id)
                .flat_map(|computer| &computer.spaces)
                .flat_map(|space| &space.terminals)
                .any(|terminal| {
                    terminal.is_agent
                        && terminal.terminal_id == terminal_id
                        && terminal.core_id == client.core_id()
                })
        };
        let closed = client.close_space(space_id, is_agent).await;
        // Also after a failure: some of its tabs may be closed.
        let snapshot = self.reconcile_and_publish().await;
        closed.map_err(|error| self.front_error(&error))?;
        Ok(snapshot)
    }

    /// Ends a program that a tab of its target shows. `false` when none does.
    pub(crate) async fn end_placed_terminal(
        &self,
        target: LayoutTarget,
        terminal_id: &str,
    ) -> Result<bool, ShellError> {
        let edit = self.begin_edit(Some(&target)).await?;
        let ended = edit.client.end_terminal(terminal_id).await;
        let ended = self.finish_edit(edit, ended).await;
        self.reconcile_and_publish().await;
        ended
    }

    /// Reads what removing the worktree of a Space would mean. Changes nothing.
    pub async fn worktree_state(
        &self,
        target: LayoutTarget,
        space_id: String,
    ) -> Result<WorktreeStateVm, ShellError> {
        let handle = self.target_core(&target).await?;
        let info = handle
            .env
            .check_worktree_removal(&handle.core_id, &space_id)
            .await
            .map_err(|error| ShellError::from_environment(&handle.computer_name, error))?;
        self.worktree_paths()
            .insert((target, space_id), info.path.clone());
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

    /// Deletes the folder of the worktree that `worktree_state` showed, then ends the programs of
    /// the Space and closes it. Its branch stays.
    pub async fn remove_worktree(
        &self,
        target: LayoutTarget,
        space_id: String,
        discard_changes: bool,
    ) -> Result<(), ShellError> {
        let handle = self.target_core(&target).await?;
        let question = (target, space_id);
        let shown = self.worktree_paths().remove(&question);
        let (target, space_id) = question;
        let path = match shown {
            Some(path) => path,
            None => {
                self.worktree_state(target.clone(), space_id.clone())
                    .await?
                    .path
            }
        };
        let info = handle
            .env
            .remove_worktree(&handle.core_id, &space_id, &path, discard_changes)
            .await
            .map_err(|error| ShellError::from_environment(&handle.computer_name, error))?;
        if !info.removed {
            let reason = info.refusal.map_or("Git did not remove it.", refusal_text);
            return Err(ShellError::Notice(reason.to_owned()));
        }
        let Ok(edit) = self.begin_edit(Some(&target)).await else {
            return Err(ShellError::Notice(String::from(SPACE_LEFT)));
        };
        let ended = end_space(&edit.client, &space_id).await;
        self.finish_edit(edit, Ok(())).await?;
        self.reconcile_and_publish().await;
        if ended {
            Ok(())
        } else {
            Err(ShellError::Notice(String::from(SPACE_LEFT)))
        }
    }

    /// The folder each question showed, so an answer never removes another one.
    fn worktree_paths(
        &self,
    ) -> std::sync::MutexGuard<'_, std::collections::BTreeMap<(LayoutTarget, String), String>> {
        self.inner
            .worktree_paths
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

/// Closes a Space with its programs. `false` when something of it is left.
async fn end_space(client: &LayoutClient, space_id: &str) -> bool {
    let tabs: Vec<String> = client.with_current_view(|view| {
        let space = view.model.space(space_id);
        space.map_or_else(Vec::new, |space| {
            space.tabs.iter().map(|tab| tab.id.clone()).collect()
        })
    });
    let mut all_ended = true;
    for tab in tabs {
        let outcome = client
            .close_tab(space_id.to_owned(), tab, CloseDisposition::End)
            .await;
        all_ended &= matches!(
            outcome,
            Ok(LayoutEditResult::Settled { release_failures, .. }) if release_failures.is_empty()
        );
    }
    all_ended
}
