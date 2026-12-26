//! What the menus of the sidebar and the tab strip do to a whole Space, its worktree, or a
//! terminal that no visible tab shows.

use nsh_core::prelude::JsObject;
use serde::{Deserialize, Serialize};
use sigo_environment_client::{EnvironmentClient, WorktreeRemovalRefusalInfo};
use sigo_layout_client::{CloseDisposition, LayoutClient, LayoutEditResult};
use sigo_shell_client::{InboxEntrySlice, SidebarInboxSlice, SidebarSpacesSlice, SliceReceiver};
use sigo_types::id::{SpaceId, TabId, TerminalId};

use super::{ActiveLayout, LayoutController, LayoutShellSnapshot, LayoutTarget};
use crate::state::ShellError;
use crate::workbench::ConnectedCoreHandle;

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

const SPACE_LEFT: &str = "The worktree is gone, but its Space did not close with all its programs. Delete what is left from the sidebar.";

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
    /// Tells the closes which terminals are agents, and which of those are busy.
    pub(crate) fn attach_sidebar(
        &self,
        sidebar: SliceReceiver<SidebarSpacesSlice>,
        inbox: SliceReceiver<SidebarInboxSlice>,
    ) {
        let _ = self.inner.sidebar.set(sidebar);
        let _ = self.inner.sidebar_inbox.set(inbox);
    }

    /// What the sidebar calls a terminal: the name it was given, else the title of its agent, else
    /// its own title.
    pub(super) fn title_on_screen(
        &self,
        at: &LayoutTarget,
        terminal_id: &TerminalId,
    ) -> Option<String> {
        let sidebar = self.inner.sidebar.get()?.borrow_clone();
        let row = sidebar
            .computers
            .iter()
            .filter(|computer| computer.environment_id == at.environment_id)
            .flat_map(|computer| &computer.spaces)
            .flat_map(|space| &space.terminals)
            .find(|row| &row.terminal_id == terminal_id && row.core_id == at.core_id)?;
        if let Some(name) = &row.given_name {
            return Some(name.clone());
        }
        let agents = self.inner.sidebar_inbox.get()?.borrow_clone().entries;
        agents
            .into_iter()
            .find(|agent| terminal_at(at, agent) == Some(terminal_id))
            .map(|agent| agent.title)
            .filter(|title| !title.is_empty())
            .or_else(|| (row.title != terminal_id.as_str()).then(|| row.title.clone()))
    }

    pub(super) async fn close_space(
        &self,
        client: &LayoutClient,
        space_id: SpaceId,
    ) -> Result<LayoutShellSnapshot, ShellError> {
        let sidebar = self
            .inner
            .sidebar
            .get()
            .map(SliceReceiver::borrow_clone)
            .unwrap_or_default();
        let environment_id = self.environment_of_layout();
        let is_agent = |terminal_id: &TerminalId| {
            sidebar
                .computers
                .iter()
                .filter(|computer| Some(&computer.environment_id) == environment_id.as_ref())
                .flat_map(|computer| &computer.spaces)
                .flat_map(|space| &space.terminals)
                .any(|terminal| {
                    terminal.is_agent
                        && &terminal.terminal_id == terminal_id
                        && &terminal.core_id == client.core_id()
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
        terminal_id: &TerminalId,
    ) -> Result<bool, ShellError> {
        let edit = self.begin_edit(Some(&target)).await?;
        let ended = edit.client.end_terminal(terminal_id).await;
        let ended = self.finish_edit(edit, ended).await;
        self.reconcile_and_publish().await;
        ended
    }

    /// The target in front: its connection and its layout.
    pub(super) fn active_layout(&self) -> Option<(LayoutTarget, EnvironmentClient, LayoutClient)> {
        let active = self
            .inner
            .client
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let ActiveLayout { handle, client, .. } = active.as_ref()?;
        Some((target_of(handle), handle.env.clone(), client.clone()))
    }

    /// Reads what removing the worktree of a Space would mean. Changes nothing.
    pub async fn worktree_state(
        &self,
        target: LayoutTarget,
        space_id: SpaceId,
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
        space_id: SpaceId,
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
    ) -> std::sync::MutexGuard<'_, std::collections::BTreeMap<(LayoutTarget, SpaceId), String>>
    {
        self.inner
            .worktree_paths
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

pub(super) fn target_of(handle: &ConnectedCoreHandle) -> LayoutTarget {
    LayoutTarget {
        environment_id: handle.environment_id.clone(),
        core_id: handle.core_id.clone(),
    }
}

/// The terminal of `agent` when it runs at `at`. Ids of terminals and cores repeat across
/// computers.
pub(super) fn terminal_at<'a>(
    at: &LayoutTarget,
    agent: &'a InboxEntrySlice,
) -> Option<&'a TerminalId> {
    let terminal = agent.target.as_terminal()?;
    (terminal.environment_id == at.environment_id && terminal.core_id == at.core_id)
        .then_some(&terminal.terminal_id)
}

/// Closes a Space with its programs. `false` when something of it is left.
async fn end_space(client: &LayoutClient, space_id: &SpaceId) -> bool {
    let tabs: Vec<TabId> = client.with_current_view(|view| {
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
